/**
 * Mesure du Shelly Pro 3EM du tableau (lot 1.B du délestage à 12 kVA). Fonctions pures, testées
 * sans Redis (`tests/heating/power-reading.test.ts`).
 *
 * Le Shelly envoie chaque minute (`POST /api/power/reading`, script v2) :
 * - `a` : courant de la voie A, la maison entière, en A ;
 * - `b` : la rangée du bas (avant son différentiel 63 A) : les deux ballons, mais aussi
 *   l'électricité de l'entrée, la box internet, les lave-linge et les sèche-linge (précision de
 *   l'hôte du 25/12/2026) ; `b − c` n'est donc **pas** le thermo seul ;
 * - `c` : le ballon de 300 L (en sortie du contacteur) ;
 * - `peakA` : la pointe de la voie A depuis l'envoi précédent (relevée chaque seconde) ;
 * - `shed` : le relais de l'add-on est fermé **pour surcharge**, donc le 300 L est délesté ;
 * - `vacant` (script v3, lot 1.6) : le relais est fermé parce que la maison est vide. Distinct de
 *   `shed` : une coupure maison vide n'est pas un dépassement.
 *
 * Le Shelly coupe le 300 L **seul**, en 2 s, au-delà de 45 A. Le site n'est qu'une seconde ligne,
 * plus lente : il baisse les chambres d'1 °C dès 43 A (`MEASURED_RULES`).
 */

export interface PowerReading {
  /** Heure de réception, ISO 8601 (horloge du serveur : celle du Shelly peut être fausse). */
  at: string;
  a: number;
  b: number;
  c: number;
  peakA: number;
  shed: boolean;
  /** 300 L coupé maison vide (script v3) ; absent avant le v3. */
  vacant?: boolean;
}

/** Bornes acceptées pour un courant : les pinces du Pro 3EM mesurent jusqu'à 120 A. */
const MAX_A = 200;

/** Une mesure plus vieille n'existe plus : le site revient au mode de repli (`lib/power-risk.ts`). */
export const READING_FRESH_MS = 3 * 60 * 1000;

/**
 * Seuils validés le 13/12 : le site agit à 43 A et revient à la normale sous 40 A. Le Shelly
 * délestant lui-même à 45 A, `shed` vaut un dépassement. La fenêtre couvre l'écart entre deux
 * passages de `heating-automation` (15 min).
 */
export const MEASURED_RULES = { enterA: 43, stayA: 40, windowMin: 15 } as const;

/**
 * Un étage en éco (lot 1.2) : la maison **reste** à 47 A malgré le 300 L coupé. Le Shelly coupant
 * le 300 L en 2 s au-delà de 45 A, il faut `floorMinutes` relevés instantanés (`a`, un par
 * minute) à 47 A ou plus dans la fenêtre : le pic de 2 s qui précède la coupure ne suffit pas.
 * Fin comme le risque : le quart d'heure resté sous 40 A.
 */
export const FLOOR_SHED_RULES = { enterA: 47, floorMinutes: 2 } as const;

/** Nombre de mesures gardées (une par minute) : une heure. */
export const READINGS_KEPT = 60;

function current(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= MAX_A ? Math.round(v * 100) / 100 : null;
}

/**
 * Le corps envoyé par le Shelly, validé. `null` = refusé (400). `peakA` absent ou inférieur à `a`
 * vaut `a` : la pointe ne peut pas être sous la valeur instantanée.
 */
export function parseReading(body: unknown, now: Date): PowerReading | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const o = body as Record<string, unknown>;
  const a = current(o.a);
  const b = current(o.b);
  const c = current(o.c);
  if (a === null || b === null || c === null || typeof o.shed !== "boolean") return null;
  if (o.vacant !== undefined && typeof o.vacant !== "boolean") return null;
  const peak = o.peakA === undefined ? a : current(o.peakA);
  if (peak === null) return null;
  return { at: now.toISOString(), a, b, c, peakA: Math.max(a, peak), shed: o.shed, ...(o.vacant === true && { vacant: true }) };
}

/** Une entrée relue dans Redis, contrôlée : une valeur abîmée est ignorée, jamais crue. */
export function isPowerReading(v: unknown): v is PowerReading {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.at === "string" &&
    Number.isFinite(Date.parse(o.at)) &&
    [o.a, o.b, o.c, o.peakA].every((x) => typeof x === "number" && Number.isFinite(x)) &&
    typeof o.shed === "boolean"
  );
}

export interface MeasuredSummary {
  /** La dernière mesure reçue. */
  last: PowerReading;
  /** Pointe de la voie A sur la fenêtre (`MEASURED_RULES.windowMin`). */
  peakA: number;
  /** Le Shelly a délesté le 300 L pendant la fenêtre. */
  shed: boolean;
  /** Mesures dans la fenêtre. */
  count: number;
  /** Relevés instantanés de la voie A à 47 A ou plus dans la fenêtre (`FLOOR_SHED_RULES`). */
  floorMinutes: number;
}

/**
 * Résumé des mesures récentes, ou `null` si la plus récente a plus de 3 min (Shelly muet, Wi-Fi
 * coupé) : l'appelant revient alors au mode de repli. L'ordre des entrées est indifférent.
 */
export function summarizeReadings(readings: readonly PowerReading[], now: Date): MeasuredSummary | null {
  const t = now.getTime();
  const sorted = [...readings].filter((r) => Date.parse(r.at) <= t).sort((x, y) => Date.parse(y.at) - Date.parse(x.at));
  const last = sorted[0];
  if (!last || t - Date.parse(last.at) > READING_FRESH_MS) return null;
  const from = t - MEASURED_RULES.windowMin * 60 * 1000;
  const window = sorted.filter((r) => Date.parse(r.at) >= from);
  return {
    last,
    peakA: Math.max(...window.map((r) => r.peakA)),
    shed: window.some((r) => r.shed),
    count: window.length,
    floorMinutes: window.filter((r) => r.a >= FLOOR_SHED_RULES.enterA).length,
  };
}

/**
 * Motifs du risque mesuré : `shed` si le Shelly a délesté dans la fenêtre, `measured` si la
 * pointe a atteint 43 A (40 A si le risque mesuré était déjà en cours : hystérésis). Vide = pas
 * de risque.
 */
export function measuredRiskReasons(summary: MeasuredSummary, wasActive: boolean): Array<"measured" | "shed"> {
  const reasons: Array<"measured" | "shed"> = [];
  if (summary.shed) reasons.push("shed");
  if (summary.peakA >= (wasActive ? MEASURED_RULES.stayA : MEASURED_RULES.enterA)) reasons.push("measured");
  return reasons;
}

/**
 * Faut-il un étage en éco à ce passage ? Entrée : `floorMinutes` relevés à 47 A ou plus ; un
 * étage déjà délesté sur la mesure le reste tant que la pointe du quart d'heure atteint 40 A
 * (l'étage, lui, tourne à chaque passage).
 */
export function measuredFloorShed(summary: MeasuredSummary, wasActive: boolean): boolean {
  if (wasActive) return summary.peakA >= MEASURED_RULES.stayA;
  return summary.floorMinutes >= FLOOR_SHED_RULES.floorMinutes;
}
