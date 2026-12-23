import { inRiskWindow, RISK_WINDOW } from "./power-risk";
import { RECHARGE, type PlannedBoost } from "./water-heater-planned";
import { MEASURED_RULES } from "./power-reading";

/**
 * **Relance automatique du thermo** (plan de délestage à 12 kVA, lot 1.3, validé par l'hôte le
 * 13/12/2026). Après une micro-coupure, l'ÉGÉO reste en Éco sans chauffer ; le 6/12, seul le
 * passage en `manualEcoInactive` puis la marche forcée l'ont fait repartir. Fonction pure, testée
 * sans Redis (`tests/water-heater/kick.test.ts`).
 *
 * **Quand :** le constat `dead` (`heaterDead` : eau sous 30 °C, compteur d'énergie figé depuis
 * 1 h) **ou, depuis le 23/12/2026, `idle`** (`heaterIdle` : compteur figé depuis 2 h, eau du milieu
 * à 10 °C ou plus sous la consigne, typiquement après une coupure de courant) est confirmé sur deux
 * passages, des voyageurs sont là, et l'on est **hors de la fenêtre du
 * soir** (`RISK_WINDOW`, 21 h 23 - 1 h 23 : sans mesure, on ne relance pas l'appoint au moment où la
 * maison tire le plus), **ni dans l'heure qui la précède** : le pas suivant y tomberait. Si le
 * pas `mode` tombe quand même dans la fenêtre, la relance s'arrête là (`interrompu`), sans
 * marche forcée.
 *
 * **Comment, un passage à la fois (15 min) :**
 * 1. `mode` : le thermo passe en `manualEcoInactive` ; notification de priorité 4 ;
 * 2. au passage suivant : si le compteur d'énergie a avancé, il est reparti et revient en Éco ;
 *    sinon, **marche forcée** (planifiée, motif `kick`), jusqu'à la consigne − 5 °C (et non plus
 *    40 °C : sur une eau déjà à 48 °C, elle se serait arrêtée aussitôt et aurait conclu à un faux
 *    échec), 3 h au plus et jamais
 *    au-delà du début de la fenêtre du soir. Comme toute marche forcée, le mode est alors figé
 *    (on ne sait pas si un changement de mode coupe le boost de l'ÉGÉO) : l'Éco revient à sa fin ;
 * 3. si le compteur n'a toujours pas bougé 30 min après la marche forcée : notification de
 *    priorité 5, et l'on s'arrête là.
 *
 * **Thermo bloqué : une relance au plus toutes les 12 h** (sans quoi un thermo qui rechute
 * repartirait toutes les 2 h 30). Une eau sous 30 °C (`dead`) relance sans attendre, comme avant.
 * Après un échec, plus rien tant que l'état est gardé (48 h) : c'est à l'hôte d'intervenir.
 */
export interface HeaterKick {
  startedAt: string;
  step: "mode" | "boost" | "done";
  /** Compteur d'énergie du thermo au début de la relance (Wh). */
  energyAtStart: number;
  boostAt?: string;
  /** `interrompu` : pas de marche forcée, la fenêtre du soir commençait. */
  outcome?: "repris" | "échec" | "interrompu";
  endedAt?: string;
}

export const KICK = {
  /** Avance du compteur qui prouve la reprise (Wh) : 15 min de PAC, c'est environ 150 Wh. */
  energyToleranceWh: 20,
  /** Délai après la marche forcée avant de conclure à l'échec. */
  failAfterMs: 30 * 60 * 1000,
  /** La marche forcée s'arrête à la consigne moins cet écart. */
  boostStopBelowTargetC: 5,
  /** Délai minimal entre deux relances (depuis le début de la précédente). */
  minGapMs: 12 * 60 * 60 * 1000,
  boostMaxMs: 3 * 60 * 60 * 1000,
} as const;

export type KickDecision =
  | { action: "none" }
  | { action: "wait" }
  | { action: "start"; kick: HeaterKick }
  | { action: "boost"; kick: HeaterKick; boost: PlannedBoost }
  | { action: "recovered"; kick: HeaterKick }
  | { action: "failed"; kick: HeaterKick }
  | { action: "interrupted"; kick: HeaterKick };

/**
 * **Garde de charge de la relance** (décision de l'hôte du 23/12/2026) : la marche forcée de
 * relance (appoint de 1 800 W, jusqu'à 3 h) ne part pas, ou s'arrête, si les radiateurs sont
 * estimés au-delà de 6 kW (le seuil de la recharge de l'après-midi) ou si le Shelly mesure plus de
 * 40 A sur la maison (le seuil de retour à la normale du délestage). Une charge inconnue n'arrête
 * rien : la relance sert l'eau chaude des voyageurs, le Shelly déleste le 300 L à 45 A.
 * `null` = rien n'empêche la marche forcée ; sinon la raison, pour le journal.
 */
export function kickLoadStop(radiatorsW: number | null, houseA: number | null): string | null {
  if (radiatorsW !== null && radiatorsW > RECHARGE.maxRadiatorsW) return `radiateurs à ${radiatorsW} W`;
  if (houseA !== null && houseA > MEASURED_RULES.stayA) return `maison à ${houseA} A`;
  return null;
}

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
  /** `idle` (thermo bloqué) vrai à ce passage et déjà confirmé. */
  idleConfirmed: boolean;
  /** Consigne du thermo (°C) : la marche forcée s'arrête 5 °C en dessous. */
  target: number;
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
    // Fenêtre du soir commencée : pas de marche forcée (elle tournerait 15 min dans la fenêtre).
    if (inRiskWindow(input.minuteOfDay)) {
      return { action: "interrupted", kick: { ...k, step: "done", outcome: "interrompu", endedAt: at } };
    }
    const until = Math.min(
      now.getTime() + KICK.boostMaxMs,
      now.getTime() + minutesToWindow(input.minuteOfDay) * 60_000,
    );
    return {
      action: "boost",
      kick: { ...k, step: "boost", boostAt: at },
      boost: {
        reason: "kick",
        startedAt: at,
        until: new Date(until).toISOString(),
        stopAtC: input.target - KICK.boostStopBelowTargetC,
      },
    };
  }

  if (k && k.step === "boost") {
    if (advanced(k, input.energy)) return { action: "recovered", kick: { ...k, step: "done", outcome: "repris", endedAt: at } };
    if (now.getTime() - Date.parse(k.boostAt ?? k.startedAt) >= KICK.failAfterMs) {
      return { action: "failed", kick: { ...k, step: "done", outcome: "échec", endedAt: at } };
    }
    return { action: "wait" };
  }

  // Après un échec, l'hôte reprend la main ; après une reprise, 12 h avant la suivante.
  if (k && k.outcome === "échec") return { action: "none" };
  if (!input.deadConfirmed && !input.idleConfirmed) return { action: "none" };
  // 12 h entre deux relances pour un thermo bloqué ; une eau sous 30 °C relance sans attendre.
  if (k && !input.deadConfirmed && now.getTime() - Date.parse(k.startedAt) < KICK.minGapMs) return { action: "none" };
  if (input.guests <= 0 || input.energy === undefined) return { action: "none" };
  // Ni dans la fenêtre du soir, ni dans l'heure qui la précède (le pas suivant y tomberait).
  if (inRiskWindow(input.minuteOfDay) || minutesToWindow(input.minuteOfDay) < 60) return { action: "none" };
  return { action: "start", kick: { startedAt: at, step: "mode", energyAtStart: input.energy } };
}
