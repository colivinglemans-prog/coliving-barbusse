import type { HeatzyMode, HeatzyZone } from "./types";

/**
 * **Le** mode attendu des radiateurs à un instant donné — une seule source.
 *
 * Jusqu'au 2026-11-07, la même règle vivait en trois copies qui avaient fini par diverger :
 * `heating-automation` (ce qui est réellement appliqué), le champ `expectedMode` de
 * `/api/dashboard/heating` et le texte de `getHeatingRules`. Le dashboard annonçait par
 * exemple « confort » à 15 h un jour de rotation (départ et arrivée le même jour), alors que
 * l'automatisation y applique l'éco jusqu'à 17 h. **La référence est l'automatisation** :
 * c'est ce que reçoivent les radiateurs. Le test `tests/heating/expected-mode.test.ts` garde
 * les trois anciennes copies comme oracles sur une semaine simulée.
 *
 * Fonctions **pures** : jour (« YYYY-MM-DD », Paris) et heure (0-23, Paris) sont passés, rien
 * n'est lu. Les réservations passées doivent déjà être filtrées des statuts exclus.
 */

export interface StayDates {
  arrival: string;
  departure: string;
  /**
   * Arrivée anticipée **convenue** (heure entière, Paris), jointe par `withAgreedHours`
   * (`lib/stay-hours.ts`). Absente : `HEATING_HOURS.checkIn`, et tout est comme avant.
   */
  arrivalHour?: number;
  /**
   * Départ tardif **convenu**. Absent : la maison est libérée à `HEATING_HOURS.checkOut` (10 h,
   * une heure avant le départ annoncé de 11 h). Présent : occupée **jusqu'à cette heure**.
   */
  departureHour?: number;
}

/** Heure à laquelle les voyageurs de ce séjour sont là le jour d'arrivée. */
const checkInHourOf = (b: StayDates): number => b.arrivalHour ?? HEATING_HOURS.checkIn;
/** Heure à laquelle la maison redevient libre le jour du départ de ce séjour. */
const releaseHourOf = (b: StayDates): number => b.departureHour ?? HEATING_HOURS.checkOut;

/**
 * Préchauffage du jour : mêmes écarts qu'à l'heure standard (éco 5 h avant l'arrivée, confort
 * 2 h avant), calés sur l'arrivée **la plus tôt** du jour, bornés à la journée. Sans arrivée
 * convenue : 12 h et 15 h, comme avant.
 */
export function preheatHours(bookings: readonly StayDates[], today: string): { eco: number; cft: number; checkIn: number } {
  const arrivals = bookings.filter((b) => b.arrival === today);
  const checkIn = arrivals.length > 0 ? Math.min(...arrivals.map(checkInHourOf)) : HEATING_HOURS.checkIn;
  return {
    checkIn,
    eco: Math.max(0, checkIn - (HEATING_HOURS.checkIn - HEATING_HOURS.preheatEco)),
    cft: Math.max(0, checkIn - (HEATING_HOURS.checkIn - HEATING_HOURS.preheatCft)),
  };
}

/** Les horaires convenus qui concernent **aujourd'hui** (arrivée ou départ du jour), pour l'affichage. */
export function todayAgreedHours(bookings: readonly StayDates[], today: string): { arrivalHour?: number; departureHour?: number } {
  const arrivals = bookings.filter((b) => b.arrival === today && b.arrivalHour !== undefined).map((b) => b.arrivalHour!);
  const departures = bookings.filter((b) => b.departure === today && b.departureHour !== undefined).map((b) => b.departureHour!);
  return {
    ...(arrivals.length > 0 ? { arrivalHour: Math.min(...arrivals) } : {}),
    ...(departures.length > 0 ? { departureHour: Math.max(...departures) } : {}),
  };
}

/**
 * - `occupied` : voyageurs sur place (J 17 h → départ 10 h) ;
 * - `arrival-morning` : arrivée aujourd'hui, avant le préchauffage (0 h-12 h) ;
 * - `preheat-eco` : arrivée aujourd'hui, 12 h-15 h ;
 * - `preheat-cft` : arrivée aujourd'hui, 15 h-17 h ;
 * - `turnaround` : départ et arrivée le même jour, entre 10 h et 17 h ;
 * - `checkout` : départ aujourd'hui, sans arrivée, après 10 h ;
 * - `vacant` : rien — l'automatisation ne touche à rien.
 */
export type HeatingSituation =
  | "occupied"
  | "arrival-morning"
  | "preheat-eco"
  | "preheat-cft"
  | "turnaround"
  | "checkout"
  | "vacant";

/** Heure d'arrivée (préchauffage terminé), de libération le jour du départ, et paliers. */
export const HEATING_HOURS = {
  checkIn: 17,
  checkOut: 10,
  preheatEco: 12,
  preheatCft: 15,
  turnaroundEcoFrom: 9,
} as const;

/** Ce qu'une zone doit connaître de sa configuration pour calculer son mode. */
export type ZoneSchedule = Pick<HeatzyZone, "nightMode" | "staggerMinutes">;

/**
 * L'heure à laquelle une zone **lit** la règle, décalage compris (2026-11-09, coupures à 9 kVA).
 *
 * Les bascules qui font monter la consommation (préchauffage 12 h et 15 h, confort à 20 h)
 * passaient à la même minute dans toute la maison. Chaque zone a désormais un décalage signé
 * `staggerMinutes` : le dernier étage (−15) bascule un quart d'heure plus tôt, le RDC à l'heure,
 * le 1er étage (+15) un quart d'heure plus tard. La zone évalue la règle à
 * `heure·60 + minute − staggerMinutes`, borné à la journée (pas de passage au jour voisin).
 * Seules les montées en chauffe utilisent ce décalage (`staggered`).
 */
export function zoneHour(hour: number, minute: number, staggerMinutes = 0): number {
  const t = Math.min(23 * 60 + 59, Math.max(0, hour * 60 + minute - staggerMinutes));
  return Math.floor(t / 60);
}

/**
 * La condition historique `isCurrentlyOccupied` ; seules les heures d'arrivée et de libération
 * deviennent celles du séjour quand un horaire a été convenu (2026-11-16).
 */
export function isOccupiedAt(bookings: readonly StayDates[], today: string, hour: number): boolean {
  return bookings.some(
    (b) =>
      (b.arrival < today && b.departure > today) ||
      (b.arrival === today && b.departure > today && hour >= checkInHourOf(b)) ||
      (b.departure === today && hour < releaseHourOf(b)),
  );
}

export function heatingSituation(bookings: readonly StayDates[], today: string, hour: number): HeatingSituation {
  const occupied = isOccupiedAt(bookings, today, hour);
  if (occupied) return "occupied";
  const checkIn = bookings.some((b) => b.arrival === today);
  const checkOut = bookings.some((b) => b.departure === today);
  if (checkIn && checkOut) return "turnaround";
  if (checkIn) {
    const preheat = preheatHours(bookings, today);
    if (hour >= preheat.cft) return "preheat-cft";
    if (hour >= preheat.eco) return "preheat-eco";
    return "arrival-morning";
  }
  if (checkOut) return "checkout";
  return "vacant";
}

/**
 * Chambres : présence 7 h-20 h, confort sinon. Zones à `nightMode` (RDC) : ce mode 0 h-5 h.
 */
export function getOccupiedMode(zone: ZoneSchedule, hour: number): HeatzyMode {
  if (zone.nightMode && hour >= 0 && hour < 5) return zone.nightMode;
  if (hour >= 7 && hour < 20) return "presence";
  return "cft";
}

/** Rotation (départ et arrivée le même jour) : éco de 9 h à 17 h, hors-gel sinon. */
export function getBetweenReservationsMode(hour: number): HeatzyMode {
  if (hour >= HEATING_HOURS.turnaroundEcoFrom && hour < HEATING_HOURS.checkIn) return "eco";
  return "fro";
}

/** Le mode d'une zone pour une situation. `null` : l'automatisation ne touche à rien. */
export function modeForSituation(
  situation: HeatingSituation,
  zone: ZoneSchedule,
  hour: number,
): HeatzyMode | null {
  switch (situation) {
    case "occupied":
      return getOccupiedMode(zone, hour);
    case "preheat-cft":
      return "cft";
    case "preheat-eco":
      return "eco";
    case "arrival-morning":
      return "fro";
    case "turnaround":
      return getBetweenReservationsMode(hour);
    case "checkout":
      return "fro";
    case "vacant":
      return null;
  }
}

export interface ExpectedHeating {
  situation: HeatingSituation;
  /** `null` : rien d'imposé (aucune réservation autour) — le radiateur garde son mode, hors-gel par défaut. */
  mode: HeatzyMode | null;
}

/** Du moins chauffant au plus chauffant : sert à ne décaler que les montées en chauffe. */
const WARMTH: Record<string, number> = { stop: 0, fro: 1, eco: 2, presence: 3, cft: 4 };

/**
 * Mode d'une zone, décalage compris, **seulement pour les montées en chauffe** (décision de
 * l'hôte, 2026-11-09) : la zone en avance (dernier étage, −15) prend le mode de l'heure décalée
 * s'il chauffe **plus** ; la zone en retard (1er, +15) garde l'ancien s'il chauffe **moins**. Les
 * descentes (7 h présence, 10 h départ, 17 h arrivée, minuit au RDC) restent à l'heure pour
 * toutes les zones : pas de hors-gel à 9 h 45 au dernier étage le jour du départ.
 */
function staggered(
  bookings: readonly StayDates[],
  today: string,
  hour: number,
  zone: ZoneSchedule,
  minute: number,
  earlyComfort = false,
): ExpectedHeating & { hour: number } {
  const evaluate = (h: number) => {
    const situation = heatingSituation(bookings, today, h);
    return { situation, mode: modeForSituation(situation, zone, h), hour: h };
  };
  const result = pickStaggered(evaluate, hour, zone, minute);
  // Zone partie en confort par la préchauffe selon l'écart (`lib/heating-preheat.ts`) : confort
  // jusqu'à l'arrivée, à la place de l'hors-gel ou de l'éco du matin. Jamais un jour de rotation.
  // Appliqué au résultat **décalé** : sinon le 1er (+15) retombait en éco de 15 h 00 à 15 h 14,
  // la maison étant déjà en `preheat-cft` et la zone encore en `preheat-eco` (relecture Fable).
  if (earlyComfort && (result.situation === "arrival-morning" || result.situation === "preheat-eco")) {
    return { ...result, mode: "cft" };
  }
  return result;
}

function pickStaggered(
  evaluate: (h: number) => ExpectedHeating & { hour: number },
  hour: number,
  zone: ZoneSchedule,
  minute: number,
): ExpectedHeating & { hour: number } {
  const now = evaluate(hour);
  const stagger = zone.staggerMinutes ?? 0;
  if (stagger === 0) return now;
  const shifted = evaluate(zoneHour(hour, minute, stagger));
  if (now.mode === null || shifted.mode === null) return now;
  const warmer = WARMTH[shifted.mode] > WARMTH[now.mode];
  const cooler = WARMTH[shifted.mode] < WARMTH[now.mode];
  if ((stagger < 0 && warmer) || (stagger > 0 && cooler)) return shifted;
  return now;
}

/**
 * **La** fonction : mode attendu d'une zone, à `hour`:`minute` du jour `today`, décalage des
 * montées en chauffe compris (`staggered`). `minute` vaut 0 par défaut : à décalage nul, la règle
 * est celle d'avant le 2026-11-09. `earlyComfort` : la zone est partie en confort par la
 * préchauffe selon l'écart (`earlyComfortZones`, mode `active` seulement).
 */
export function expectedHeatingMode(
  bookings: readonly StayDates[],
  today: string,
  hour: number,
  zone: ZoneSchedule,
  minute = 0,
  earlyComfort = false,
): ExpectedHeating {
  const { situation, mode } = staggered(bookings, today, hour, zone, minute, earlyComfort);
  return { situation, mode };
}

/**
 * Ce que le reset périodique (`heating-reset`, toutes les 4 h) impose à un radiateur.
 *
 * - **Occupé** : le mode occupé, et les consignes ne sont remises que si le voyageur les a
 *   montées.
 * - **Jour d'arrivée à partir de 12 h** (préchauffage, ou rotation) : compte comme occupé — à
 *   partir de l'heure du préchauffage éco, donc plus tôt pour une arrivée anticipée. Le
 *   reset impose le mode du préchauffage et ne touche les consignes que si elles ont été
 *   montées. Avant le 2026-11-07, il remettait le mode par défaut (hors-gel) aux passages de
 *   12 h et 16 h : le préchauffage, posé par l'automatisation à 12 h et 15 h, était coupé
 *   jusqu'au quart d'heure suivant — et à 16 h, à une heure de l'arrivée.
 * - **Sinon** : le mode par défaut du radiateur, consignes toujours remises.
 */
export function resetTarget(
  bookings: readonly StayDates[],
  today: string,
  hour: number,
  zone: ZoneSchedule,
  device: { defaultMode: HeatzyMode },
  minute = 0,
  earlyComfort = false,
): { mode: HeatzyMode; occupied: boolean } {
  const { situation, mode, hour: h } = staggered(bookings, today, hour, zone, minute, earlyComfort);
  if (situation === "occupied") return { mode: mode!, occupied: true };
  // Partie en confort par la préchauffe selon l'écart : tenue comme une zone occupée.
  if (earlyComfort && mode === "cft" && (situation === "arrival-morning" || situation === "preheat-eco")) {
    return { mode, occupied: true };
  }
  const arrivalDayAfternoon =
    h >= preheatHours(bookings, today).eco &&
    (situation === "preheat-eco" || situation === "preheat-cft" || situation === "turnaround");
  if (arrivalDayAfternoon && mode) return { mode, occupied: true };
  return { mode: device.defaultMode, occupied: false };
}

/** « Arrivée anticipée à 14 h · Départ tardif convenu à 16 h », ou `undefined` sans accord du jour. */
export function agreedHoursLine(agreed: { arrivalHour?: number; departureHour?: number } = {}): string | undefined {
  const parts = [
    agreed.arrivalHour !== undefined ? `Arrivée anticipée à ${agreed.arrivalHour} h` : null,
    agreed.departureHour !== undefined ? `Départ tardif convenu à ${agreed.departureHour} h` : null,
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

/**
 * Règle en cours et règle suivante, en clair, pour le bandeau du dashboard.
 *
 * `agreed` : les horaires convenus **du jour** (`todayAgreedHours`). Absent ou vide, les textes
 * sont ceux d'avant au caractère près (`tests/heating/expected-mode.test.ts`). Présent, les heures
 * de préchauffage suivent l'arrivée convenue, et `agreedRule` porte la ligne « Départ tardif
 * convenu à 16 h » / « Arrivée anticipée à 14 h ».
 */
export function getHeatingRules(
  situation: HeatingSituation,
  hour: number,
  nextCheckIn?: string,
  agreed: { arrivalHour?: number; departureHour?: number } = {},
): { currentRule: string; nextRule: string; agreedRule?: string } {
  const rules = baseRules(situation, hour, nextCheckIn, agreed);
  const agreedRule = agreedHoursLine(agreed);
  return agreedRule ? { ...rules, agreedRule } : rules;
}

function baseRules(
  situation: HeatingSituation,
  hour: number,
  nextCheckIn: string | undefined,
  agreed: { arrivalHour?: number; departureHour?: number },
): { currentRule: string; nextRule: string } {
  const A = agreed.arrivalHour;
  const D = agreed.departureHour;
  const preheat = preheatHours(A === undefined ? [] : [{ arrival: "", departure: "", arrivalHour: A }], "");
  switch (situation) {
    case "arrival-morning":
      return {
        currentRule: "Arrivée aujourd'hui — Hors-gel",
        nextRule:
          A === undefined
            ? "À 12h → Pré-chauffage éco, à 15h → confort"
            : `À ${preheat.eco}h → Pré-chauffage éco, à ${preheat.cft}h → confort (arrivée anticipée à ${A} h)`,
      };
    case "preheat-eco":
      return {
        currentRule: "Arrivée aujourd'hui — Pré-chauffage éco",
        nextRule: A === undefined ? "À 15h → Confort (arrivée à 17h)" : `À ${preheat.cft}h → Confort (arrivée anticipée à ${A} h)`,
      };
    case "preheat-cft":
      return {
        currentRule: "Arrivée aujourd'hui — Pré-chauffage confort",
        nextRule: A === undefined ? "Arrivée prévue à 17h" : `Arrivée anticipée à ${A} h`,
      };
    case "checkout":
    case "vacant":
      return {
        currentRule: "Pas de réservation — Hors-gel",
        nextRule: nextCheckIn ? `Prochain check-in : ${nextCheckIn}` : "Aucune réservation prochaine",
      };
    case "turnaround": {
      const mode = hour >= 9 && hour < 17 ? "Éco (entre deux réservations)" : "Hors-gel";
      const checkIn = A ?? HEATING_HOURS.checkIn;
      return {
        currentRule: `Entre deux réservations — ${mode}`,
        nextRule:
          hour < checkIn
            ? A === undefined
              ? "À 17h → Pré-chauffage confort"
              : `Arrivée anticipée à ${A} h`
            : "Check-in imminent",
      };
    }
    case "occupied":
      // Jour d'un départ tardif : c'est l'échéance qui compte, avant la prochaine bascule.
      if (D !== undefined && hour < D) {
        const current =
          hour >= 7 && hour < 20
            ? "Réservation active — Présence (7h-20h)"
            : hour < 5
              ? "Réservation active — Nuit (RDC présence, chambres confort)"
              : "Réservation active — Confort (5h-7h)";
        return { currentRule: current, nextRule: `Départ tardif convenu à ${D} h` };
      }
      if (hour >= 7 && hour < 20) {
        return { currentRule: "Réservation active — Présence (7h-20h)", nextRule: "À 20h → Confort (nuit)" };
      }
      if (hour >= 20) {
        return {
          currentRule: "Réservation active — Confort (nuit)",
          nextRule: "À 0h → Présence RDC / Confort chambres",
        };
      }
      if (hour < 5) {
        return {
          currentRule: "Réservation active — Nuit (RDC présence, chambres confort)",
          nextRule: "À 5h → Confort partout",
        };
      }
      return { currentRule: "Réservation active — Confort (5h-7h)", nextRule: "À 7h → Mode présence" };
  }
}
