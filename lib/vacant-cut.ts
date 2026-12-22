/**
 * 300 L coupé quand la maison est vide (lot 1.6 du délestage à 12 kVA). Fonctions pures
 * (`tests/water-heater/vacant-cut.test.ts`).
 *
 * Règle (fiche du 13/12) : le ballon de 300 L n'est coupé que pour un **trou d'au moins 3 nuits**
 * entre deux séjours, et il est **rallumé 24 h avant l'arrivée** suivante (≈ 5 h de chauffe à
 * 3 kW suffisent ; la marge couvre une panne). La coupure commence le jour du départ à 14 h,
 * après le ménage (ou une heure après un départ tardif convenu).
 *
 * Le site ne commande pas le relais : il calcule la décision (`water-heater-automation`,
 * toutes les 15 min), et la rend au Shelly dans la réponse à sa mesure de chaque minute. Le
 * script du Shelly ne garde la coupure que 2 h sans confirmation : un site muet rallume le 300 L.
 *
 * Toute réservation non annulée compte, options et demandes comprises : dans le doute, l'eau
 * chaude.
 */
import { parisInstant } from "@sejour/socle/lib/time";
import { STANDARD_HOURS } from "./stay-hours-rules";

export const VACANT_RULES = {
  /** Nuits vides au moins entre le dernier départ et l'arrivée suivante. */
  minNights: 3,
  /** Heure de la coupure le jour du départ (après le ménage). */
  cutHour: 14,
  /** Rallumage, en heures avant l'arrivée. */
  reheatHours: 24,
} as const;

export interface VacantStay {
  arrival: string;
  departure: string;
  status?: string;
  /** Heures convenues (`withStayHours`), sinon 17 h / 11 h. */
  arrivalHour?: number;
  departureHour?: number;
}

export interface VacantDecision {
  /** Couper le 300 L maintenant. */
  cut: boolean;
  /** Début et fin de la fenêtre de coupure (ISO), si un trou assez long est en cours ou à venir. */
  from: string | null;
  until: string | null;
  /** Prochaine arrivée connue (`YYYY-MM-DD`), et nuits vides du trou en cours. */
  nextArrival: string | null;
  gapNights: number | null;
  at: string;
}

const DAY_MS = 86_400_000;
const nightsBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

/**
 * La décision à l'instant `now`, pour le jour de Paris `today`. `stays` doit couvrir les départs
 * des derniers jours et les arrivées à venir (`horizonDays`) : au-delà, faute d'arrivée connue,
 * le trou est jugé assez long et la coupure n'a pas de fin (recalculée toutes les 15 min).
 */
export function vacantCutDecision(stays: readonly VacantStay[], today: string, now: Date): VacantDecision {
  const base = { at: now.toISOString() };
  const live = stays.filter((s) => s.status !== "cancelled" && s.departure > s.arrival);

  // Un séjour en cours (de l'arrivée au jour du départ exclu) : jamais de coupure.
  if (live.some((s) => s.arrival <= today && s.departure > today)) {
    return { ...base, cut: false, from: null, until: null, nextArrival: null, gapNights: null };
  }

  const next = live.filter((s) => s.arrival >= today).sort((a, b) => a.arrival.localeCompare(b.arrival))[0] ?? null;
  const last = live.filter((s) => s.departure <= today).sort((a, b) => b.departure.localeCompare(a.departure))[0] ?? null;

  const gapNights = last && next ? nightsBetween(last.departure, next.arrival) : null;
  if (gapNights !== null && gapNights < VACANT_RULES.minNights) {
    return { ...base, cut: false, from: null, until: null, nextArrival: next!.arrival, gapNights };
  }

  // Début : le jour du dernier départ à 14 h (une heure après un départ tardif) ; sans départ
  // connu dans la fenêtre lue, la maison est vide depuis longtemps.
  const from = last
    ? parisInstant(last.departure, Math.max(VACANT_RULES.cutHour, (last.departureHour ?? STANDARD_HOURS.departure) + 1))
    : null;
  const until = next
    ? new Date(parisInstant(next.arrival, next.arrivalHour ?? STANDARD_HOURS.arrival).getTime() - VACANT_RULES.reheatHours * 3600_000)
    : null;
  const t = now.getTime();
  const cut = (from === null || t >= from.getTime()) && (until === null || t < until.getTime());
  return {
    ...base,
    cut,
    from: from?.toISOString() ?? null,
    until: until?.toISOString() ?? null,
    nextArrival: next?.arrival ?? null,
    gapNights,
  };
}

/** Mode de la coupure : `off` (rien), `observe` (calculée, journalisée, jamais envoyée), `live`. */
export type VacantCutMode = "off" | "observe" | "live";

export function vacantCutMode(raw: string | undefined): VacantCutMode {
  const v = raw?.trim().toLowerCase();
  return v === "live" || v === "off" ? v : "observe";
}

/** Une décision plus vieille (cron arrêté) ne coupe plus : 45 min, trois passages manqués. */
export const VACANT_DECISION_STALE_MS = 45 * 60 * 1000;

/** Ce que la route rend au Shelly : couper seulement en `live`, sur une décision récente. */
export function vacantCutForShelly(decision: VacantDecision | null, mode: VacantCutMode, now: Date): boolean {
  if (mode !== "live" || !decision?.cut) return false;
  return now.getTime() - Date.parse(decision.at) < VACANT_DECISION_STALE_MS;
}

/**
 * Suivi de la chauffe après un rallumage (la pince C) : `heatedAt` dès que le 300 L tire du
 * courant, `hotAt` quand il retombe ensuite (thermostat satisfait).
 */
export interface ReheatState {
  since: string;
  heatedAt?: string;
  hotAt?: string;
  alerted?: boolean;
}

/** Courant du 300 L en chauffe (≈ 12 A) et au repos (≈ 0,03 A). */
export const REHEAT_RULES = { heatingA: 5, idleA: 1, alertAfterHours: 3 } as const;

/** La chauffe après une mesure de la voie C ; `event` = ce qui vient de changer. */
export function nextReheat(
  state: ReheatState,
  c: number,
  at: string,
): { state: ReheatState; event: "heating" | "hot" | null } {
  if (!state.heatedAt && c >= REHEAT_RULES.heatingA) return { state: { ...state, heatedAt: at }, event: "heating" };
  if (state.heatedAt && !state.hotAt && c < REHEAT_RULES.idleA) return { state: { ...state, hotAt: at }, event: "hot" };
  return { state, event: null };
}

/** Rallumé depuis plus de 3 h sans aucune chauffe mesurée : contacteur, disjoncteur ou pince ? */
export function reheatMissing(state: ReheatState | null, now: Date): boolean {
  if (!state || state.heatedAt || state.alerted) return false;
  return now.getTime() - Date.parse(state.since) >= REHEAT_RULES.alertAfterHours * 3600_000;
}
