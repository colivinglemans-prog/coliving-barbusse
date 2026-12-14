import { inRiskWindow, RISK_WINDOW } from "./power-risk";
import type { PlannedBoost } from "./water-heater-planned";

/**
 * **Relance automatique du thermo** (plan de délestage à 12 kVA, lot 1.3, validé par l'hôte le
 * 13/12/2026). Après une micro-coupure, l'ÉGÉO reste en Éco sans chauffer ; le 6/12, seul le
 * passage en `manualEcoInactive` puis la marche forcée l'ont fait repartir. Fonction pure, testée
 * sans Redis (`tests/water-heater/kick.test.ts`).
 *
 * **Quand :** le constat `dead` (`heaterDead` : eau sous 30 °C, compteur d'énergie figé depuis
 * 1 h) est confirmé sur deux passages, des voyageurs sont là, et l'on est **hors de la fenêtre du
 * soir** (`RISK_WINDOW`, 21 h 23 - 1 h 23 : sans mesure, on ne relance pas l'appoint au moment où la
 * maison tire le plus).
 *
 * **Comment, un passage à la fois (15 min) :**
 * 1. `mode` : le thermo passe en `manualEcoInactive` ; notification de priorité 4 ;
 * 2. au passage suivant : si le compteur d'énergie a avancé, il est reparti et revient en Éco ;
 *    sinon, **marche forcée** (planifiée, motif `kick`), jusqu'à 40 °C, 3 h au plus et jamais
 *    au-delà du début de la fenêtre du soir. Comme toute marche forcée, le mode est alors figé
 *    (on ne sait pas si un changement de mode coupe le boost de l'ÉGÉO) : l'Éco revient à sa fin ;
 * 3. si le compteur n'a toujours pas bougé 30 min après la marche forcée : notification de
 *    priorité 5, et l'on s'arrête là.
 *
 * **Une relance par épisode :** une nouvelle relance n'est permise qu'après une relance réussie.
 * Après un échec, plus rien tant que l'état est gardé (48 h) : c'est à l'hôte d'intervenir.
 */
export interface HeaterKick {
  startedAt: string;
  step: "mode" | "boost" | "done";
  /** Compteur d'énergie du thermo au début de la relance (Wh). */
  energyAtStart: number;
  boostAt?: string;
  outcome?: "repris" | "échec";
  endedAt?: string;
}

export const KICK = {
  /** Avance du compteur qui prouve la reprise (Wh) : 15 min de PAC, c'est environ 150 Wh. */
  energyToleranceWh: 20,
  /** Délai après la marche forcée avant de conclure à l'échec. */
  failAfterMs: 30 * 60 * 1000,
  boostStopAtC: 40,
  boostMaxMs: 3 * 60 * 60 * 1000,
} as const;

export type KickDecision =
  | { action: "none" }
  | { action: "wait" }
  | { action: "start"; kick: HeaterKick }
  | { action: "boost"; kick: HeaterKick; boost: PlannedBoost }
  | { action: "recovered"; kick: HeaterKick }
  | { action: "failed"; kick: HeaterKick };

/** Relance en cours (mode ou marche forcée) : le contrôle n'en signale ni le mode ni le boost. */
export function kickInProgress(k: HeaterKick | null): boolean {
  return k !== null && k.step !== "done";
}

function advanced(k: HeaterKick, energy: number | undefined): boolean {
  return energy !== undefined && energy - k.energyAtStart > KICK.energyToleranceWh;
}

/** Minutes jusqu'au début de la fenêtre du soir (hors fenêtre seulement). */
function minutesToWindow(minuteOfDay: number): number {
  return (RISK_WINDOW.from - minuteOfDay + 24 * 60) % (24 * 60);
}

export function kickDecision(input: {
  current: HeaterKick | null;
  /** `dead` vrai à ce passage et déjà confirmé (alerte `water-heater-heating` ouverte). */
  deadConfirmed: boolean;
  guests: number;
  minuteOfDay: number;
  /** Compteur d'énergie du thermo (Wh), `undefined` s'il n'est pas remonté. */
  energy: number | undefined;
  now: Date;
}): KickDecision {
  const { current: k, now } = input;
  const at = now.toISOString();

  if (k && k.step === "mode") {
    if (advanced(k, input.energy)) return { action: "recovered", kick: { ...k, step: "done", outcome: "repris", endedAt: at } };
    const until = Math.min(
      now.getTime() + KICK.boostMaxMs,
      now.getTime() + minutesToWindow(input.minuteOfDay) * 60_000,
    );
    return {
      action: "boost",
      kick: { ...k, step: "boost", boostAt: at },
      boost: { reason: "kick", startedAt: at, until: new Date(until).toISOString(), stopAtC: KICK.boostStopAtC },
    };
  }

  if (k && k.step === "boost") {
    if (advanced(k, input.energy)) return { action: "recovered", kick: { ...k, step: "done", outcome: "repris", endedAt: at } };
    if (now.getTime() - Date.parse(k.boostAt ?? k.startedAt) >= KICK.failAfterMs) {
      return { action: "failed", kick: { ...k, step: "done", outcome: "échec", endedAt: at } };
    }
    return { action: "wait" };
  }

  // Une relance par épisode : après un échec, l'hôte reprend la main.
  if (k && k.outcome === "échec") return { action: "none" };
  if (!input.deadConfirmed || input.guests <= 0 || input.energy === undefined) return { action: "none" };
  if (inRiskWindow(input.minuteOfDay)) return { action: "none" };
  return { action: "start", kick: { startedAt: at, step: "mode", energyAtStart: input.energy } };
}
