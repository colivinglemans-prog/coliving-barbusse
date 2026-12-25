/**
 * Marche forcée **planifiée** du thermo (plan de délestage à 12 kVA, lot 1.1, décisions de l'hôte
 * du 13 et 14/12/2026) : une seule à la fois, lancée par l'automation, jamais par un voyageur.
 * Fonctions pures, testées sans Redis (`tests/water-heater/planned-boost.test.ts`).
 *
 * **Recharge de l'après-midi**, tous les séjours : si l'eau du thermo est **sous 50 °C**, marche
 * forcée jusqu'à **55 °C**, **3 h au plus**, et jamais au-delà de la fin de sa plage :
 * - **14 h - 18 h** les jours ordinaires ;
 * - **10 h - 14 h le jour d'une arrivée**, pour qu'elle soit finie avant le préchauffage confort
 *   des radiateurs (choix de l'hôte du 14/12). Avec la préchauffe selon l'écart (25/12), des zones
 *   peuvent partir en confort dès 11 h : la garde de 6 kW estimés bloque alors la recharge.
 *
 * **Sans mesure** (pas de Shelly) : elle ne part que si la charge **estimée** des radiateurs est
 * **sous 6 kW** (choix de l'hôte du 14/12), et s'arrête si elle passe au-dessus ou devient
 * inconnue. La marche forcée chauffe par la résistance (1 800 W), environ trois fois plus cher
 * que la PAC : elle sert le confort, **elle ne protège pas de la pointe**.
 *
 * Pendant une marche forcée planifiée, l'automation ne touche ni au mode ni à la consigne, le
 * contrôle du thermo ne signale ni le boost, ni le mode, ni la consigne, et l'appoint qui a tourné
 * n'est pas lu comme une PAC à l'arrêt.
 */

/** `kick` : marche forcée de la relance automatique (`lib/water-heater-kick.ts`, lot 1.3). */
export type PlannedBoostReason = "recharge" | "kick";

export interface PlannedBoost {
  reason: PlannedBoostReason;
  startedAt: string;
  /** Échéance au plus tard (3 h, ou la fin de la plage), ISO 8601. */
  until: string;
  /** Arrêt dès que l'eau atteint cette température. */
  stopAtC: number;
  /** Fin réelle, ISO 8601 ; absente tant qu'elle tourne. */
  endedAt?: string;
  endReason?: string;
}

export const RECHARGE = {
  belowC: 50,
  stopAtC: 55,
  maxMs: 3 * 60 * 60 * 1000,
  /** Plage des jours ordinaires, en minutes depuis minuit (heure de Paris). */
  window: { from: 14 * 60, to: 18 * 60 },
  /** Plage du jour d'une arrivée. */
  arrivalWindow: { from: 10 * 60, to: 14 * 60 },
  /** Charge estimée des radiateurs au-delà de laquelle elle ne part pas, ou s'arrête. */
  maxRadiatorsW: 6000,
} as const;

/** Après la fin d'une marche forcée, l'appoint qu'elle a fait tourner reste dans les compteurs 2 h. */
export const PLANNED_EXCUSE_MS = 2 * 60 * 60 * 1000;

export function plannedActive(p: PlannedBoost | null): p is PlannedBoost {
  return p !== null && !p.endedAt;
}

/** En cours, ou finie depuis moins de 2 h : l'appoint vu dans les compteurs vient d'elle. */
export function plannedRecent(p: PlannedBoost | null, now: Date): boolean {
  if (!p) return false;
  if (!p.endedAt) return true;
  return now.getTime() - Date.parse(p.endedAt) < PLANNED_EXCUSE_MS;
}

/**
 * Le boost en cours est-il le nôtre ? Oui s'il a été vu allumé (`boostSince`) avant la fin de la
 * marche forcée planifiée. Un boost vu après cette fin a été lancé à la main.
 */
export function boostIsPlanned(p: PlannedBoost | null, boostSince: string | null): boolean {
  if (!p) return false;
  if (!p.endedAt) return true;
  return boostSince !== null && Date.parse(boostSince) <= Date.parse(p.endedAt);
}

export type RechargeDecision =
  | { action: "none" }
  | { action: "keep" }
  | { action: "start"; boost: PlannedBoost }
  | { action: "stop"; reason: string };

/**
 * Arrêts communs à toute marche forcée planifiée : eau à sa température d'arrêt, échéance, plus
 * de voyageurs. `null` = elle continue.
 */
export function plannedStopReason(
  p: PlannedBoost,
  water: number | undefined,
  guests: number,
  now: Date,
): string | null {
  if (water !== undefined && water >= p.stopAtC) return `eau à ${water} °C`;
  if (now.getTime() >= Date.parse(p.until)) return "échéance";
  if (guests <= 0) return "plus de voyageurs";
  return null;
}

function windowEnd(now: Date, minuteOfDay: number, to: number): Date {
  return new Date(now.getTime() + (to - minuteOfDay) * 60_000);
}

/**
 * Décision de la recharge à ce passage. `water` : l'eau du thermo (`waterTemperature`), `undefined`
 * si les sondes sont aberrantes ; `radiatorsW` : la charge estimée des radiateurs (moins de 20 min),
 * `null` si inconnue.
 */
export function rechargeDecision(input: {
  current: PlannedBoost | null;
  guests: number;
  arrivalDay: boolean;
  minuteOfDay: number;
  water: number | undefined;
  radiatorsW: number | null;
  now: Date;
}): RechargeDecision {
  const { current, now } = input;
  const window = input.arrivalDay ? RECHARGE.arrivalWindow : RECHARGE.window;
  const inWindow = input.minuteOfDay >= window.from && input.minuteOfDay < window.to;

  if (plannedActive(current)) {
    // Celle de la relance n'est pas une recharge : arrêtée par `plannedStopReason` seulement.
    if (current.reason !== "recharge") return { action: "none" };
    const stop = plannedStopReason(current, input.water, input.guests, now);
    if (stop) return { action: "stop", reason: stop };
    if (input.radiatorsW === null) return { action: "stop", reason: "charge des radiateurs inconnue" };
    if (input.radiatorsW > RECHARGE.maxRadiatorsW) return { action: "stop", reason: `radiateurs à ${input.radiatorsW} W` };
    return { action: "keep" };
  }

  if (input.guests <= 0 || !inWindow) return { action: "none" };
  if (input.water === undefined || input.water >= RECHARGE.belowC) return { action: "none" };
  if (input.radiatorsW === null || input.radiatorsW >= RECHARGE.maxRadiatorsW) return { action: "none" };
  const until = Math.min(now.getTime() + RECHARGE.maxMs, windowEnd(now, input.minuteOfDay, window.to).getTime());
  return {
    action: "start",
    boost: {
      reason: "recharge",
      startedAt: now.toISOString(),
      until: new Date(until).toISOString(),
      stopAtC: RECHARGE.stopAtC,
    },
  };
}

/** Une arrivée aujourd'hui (séjour qui commence ce jour) ? */
export function isArrivalDay(bookings: ReadonlyArray<{ arrival: string; departure: string }>, today: string): boolean {
  return bookings.some((b) => b.arrival === today && b.departure > today);
}

/**
 * Eau froide à 18 h malgré la recharge (lot 1.1, surveillance) : voyageurs là, eau sous 40 °C,
 * contrôlée de 18 h à 18 h 59 seulement (quatre passages, confirmée au deuxième). Remplace toute
 * alerte « eau froide » le soir : à 60 °C de consigne, elle ne doit sonner que si quelque chose
 * cloche vraiment.
 */
export const EVENING_COLD = { hour: 18, belowC: 40 } as const;

export function eveningCold(input: { hour: number; guests: number; water: number | undefined }): boolean {
  return (
    input.hour === EVENING_COLD.hour && input.guests > 0 && input.water !== undefined && input.water < EVENING_COLD.belowC
  );
}
