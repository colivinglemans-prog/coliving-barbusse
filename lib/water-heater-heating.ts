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
 */
export type Verdict = boolean | null;

export interface HeatingInput {
  dead: Verdict;
  stalled: Verdict;
  /** Constats déjà confirmés de l'alerte `water-heater-heating`. */
  open: ReadonlySet<string>;
  guests: number;
  /** Eau du thermo (°C), `undefined` si les sondes sont aberrantes. */
  water: number | undefined;
  target: number;
}

/** Écart sous la consigne en dessous duquel l'eau est « froide » pour la gravité de la PAC. */
const COLD_GAP_C = 10;

export function heatingFindings(i: HeatingInput): TrackedAlert[] {
  const keep = (id: string, v: Verdict) => v === true || (v === null && i.open.has(id));
  const water = i.water ?? "?";
  const out: TrackedAlert[] = [];
  if (keep("dead", i.dead)) {
    out.push({
      id: "dead",
      priority: i.guests > 0 ? 5 : 3,
      line: `Le thermo ne chauffe plus du tout : eau à ${water}°C, aucune consommation depuis plus d'une heure, ${i.guests} voyageur(s) dans la maison. Lancer la marche forcée (dashboard ou appli Cozytouch) et regarder l'écran du ballon (code d'erreur ?).`,
    });
  }
  if (keep("pac-stalled", i.stalled)) {
    // Eau chaude : l'appoint compense (souvent l'air trop froid dans le garage, sous 8 °C, où la
    // PAC s'arrête normalement) → 3. Eau froide avec des voyageurs → 4.
    const cold = i.water !== undefined && i.water < i.target - COLD_GAP_C;
    out.push({
      id: "pac-stalled",
      priority: i.guests > 0 && cold ? 4 : 3,
      line: `PAC à l'arrêt depuis au moins deux heures : eau à ${water}°C pour une consigne de ${i.target}°C, l'appoint chauffe seul (coût ×3), s'il chauffe. Air trop froid dans le garage (la PAC s'arrête sous 8 °C) ? Sinon, regarder l'écran du ballon (code d'erreur ?) et les entrées d'air.`,
    });
  }
  return out;
}
