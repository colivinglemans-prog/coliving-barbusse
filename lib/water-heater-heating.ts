import type { TrackedAlert } from "./alert-memory";

/**
 * Constats de chauffe du thermo pour un passage de `water-heater-automation` (06/12/2026, après la
 * panne du 5-6/12), en fonction pure pour être testée sur une séquence de passages.
 *
 * Chaque détection répond `true` (en panne), `false` (reprise prouvée par un compteur qui avance)
 * ou `null` (on ne sait pas). Règle :
 * - `true` → le constat est envoyé ;
 * - `null` → il est **reconduit s'il est déjà confirmé** (alerte ouverte), sinon omis : un trou de
 *   mesure ne ferme rien, n'ouvre rien, et remet à zéro une confirmation en cours (sans quoi deux
 *   `true` séparés par deux jours de `null` comptaient comme « deux passages de suite ») ;
 * - `false` → omis. L'alerte ne se ferme que si tous ses constats sont omis.
 *
 * Ajouts du 06/12/2026 (soir) : le **code d'erreur** du ballon (constat `error` dès qu'il n'est plus
 * 255) et la **température extérieure** (Open-Meteo, `lib/weather.ts`) pour la gravité de la PAC :
 * sous 8 °C, arrêt probablement normal (la PAC s'arrête sous 8 °C d'air) → 3 ; à 10 °C ou plus,
 * vraie panne probable → 4 ; entre les deux ou inconnue : 4 sur eau froide avec voyageurs, 3 sinon.
 */
export type Verdict = boolean | null;

export interface HeatingInput {
  dead: Verdict;
  stalled: Verdict;
  /** Thermo bloqué (`heaterIdle`) : compteur d'énergie figé 2 h, eau du milieu loin de la consigne. */
  idle?: Verdict;
  /** Une arrivée dans les 48 h (gravité du thermo bloqué, maison vide). */
  arrivalSoon?: boolean;
  /** Constats déjà confirmés de l'alerte `water-heater-heating`. */
  open: ReadonlySet<string>;
  guests: number;
  /** Eau du thermo (°C), `undefined` si les sondes sont aberrantes. */
  water: number | undefined;
  target: number;
  /** Température extérieure au Mans (°C), `null` si Open-Meteo ne répond pas. */
  outdoorC?: number | null;
  /** Code d'erreur du ballon, `undefined` s'il n'est pas remonté. */
  error?: { code: number; minor?: number; family?: string; type?: number };
}

/** Seuils d'air de la PAC : arrêt normal en dessous, panne probable au-dessus. */
export const PAC_AIR = { normalBelowC: 8, faultAboveC: 10 } as const;
const NO_ERROR = 255;

/** Écart sous la consigne en dessous duquel l'eau est « froide » pour la gravité de la PAC. */
const COLD_GAP_C = 10;

export function heatingFindings(i: HeatingInput): TrackedAlert[] {
  const keep = (id: string, v: Verdict) => v === true || (v === null && i.open.has(id));
  const water = i.water ?? "?";
  const out: TrackedAlert[] = [];
  if (keep("dead", i.dead)) {
    out.push({
      id: "dead",
      // Arrivée dans les 48 h : jamais moins grave que le thermo bloqué qu'il remplace.
      priority: i.guests > 0 ? 5 : i.arrivalSoon ? 4 : 3,
      line: `Le thermo ne chauffe plus du tout : eau à ${water}°C, aucune consommation depuis plus d'une heure, ${i.guests} voyageur(s) dans la maison. Lancer la marche forcée (dashboard ou appli Cozytouch) et regarder l'écran du ballon (code d'erreur ?).`,
    });
  }
  // Thermo bloqué : pas en plus de « thermo arrêté » **déjà confirmé**, qui dit plus grave. Tant que
  // `dead` attend sa confirmation, `idle` reste : sinon l'alerte se fermerait (« retour à la
  // normale ») au passage où l'eau tombe sous 30 °C (relecture Fable du 23/12).
  if (keep("idle", i.idle ?? null) && !(i.open.has("dead") && out.some((f) => f.id === "dead"))) {
    out.push({
      id: "idle",
      priority: i.guests > 0 || i.arrivalSoon ? 4 : 3,
      line: `Le thermo ne lance plus de chauffe : eau à ${water}°C pour une consigne de ${i.target}°C, aucune consommation depuis plus de deux heures (${i.guests > 0 ? `${i.guests} voyageur(s)` : i.arrivalSoon ? "arrivée dans les 48 h" : "maison vide"}). Souvent après une coupure de courant ; le 300 L prend le relais s'il est alimenté. Avec des voyageurs, une relance automatique est tentée hors soirée si la maison n'est pas trop chargée (une toutes les 12 h au plus). Sinon, ou si l'alerte revient : lancer la marche forcée (dashboard ou appli Cozytouch).`,
    });
  }
  if (keep("pac-stalled", i.stalled)) {
    const cold = i.water !== undefined && i.water < i.target - COLD_GAP_C;
    const outdoor = i.outdoorC ?? null;
    let priority: 3 | 4 = i.guests > 0 && cold ? 4 : 3;
    let hint = "Température extérieure inconnue. Regarder l'écran du ballon et les entrées d'air.";
    if (outdoor !== null && outdoor < PAC_AIR.normalBelowC) {
      priority = 3;
      hint = `Il fait ${outdoor}°C dehors : arrêt probablement normal (la PAC s'arrête sous 8 °C d'air), elle repartira avec le redoux.`;
    } else if (outdoor !== null && outdoor >= PAC_AIR.faultAboveC) {
      priority = 4;
      hint = `Il fait ${outdoor}°C dehors : ce n'est pas le froid, vraie panne probable. Regarder l'écran du ballon (code d'erreur ?) et les entrées d'air.`;
    } else if (outdoor !== null) {
      hint = `Il fait ${outdoor}°C dehors : à la limite de fonctionnement de la PAC (8 °C). Regarder l'écran du ballon si l'arrêt dure.`;
    }
    out.push({
      id: "pac-stalled",
      priority,
      line: `PAC à l'arrêt depuis au moins deux heures : eau à ${water}°C pour une consigne de ${i.target}°C, l'appoint chauffe seul (coût ×3), s'il chauffe. ${hint}`,
    });
  }
  // Code d'erreur : absent → on ne sait pas (reconduit s'il est ouvert) ; 255 → aucune erreur.
  const errorVerdict: Verdict = i.error === undefined ? null : i.error.code !== NO_ERROR;
  if (keep("error", errorVerdict)) {
    const e = i.error;
    const label = e ? `${e.family ?? ""}${e.code}${e.minor != null && e.minor !== NO_ERROR ? `.${e.minor}` : ""}` : "(plus remonté)";
    out.push({
      id: "error",
      priority: i.guests > 0 ? 4 : 3,
      line: `Le ballon signale une erreur : code ${label}. Noter le code affiché à l'écran du ballon et chercher dans la notice Atlantic ÉGÉO (ou appeler le SAV).`,
    });
  }
  return out;
}
