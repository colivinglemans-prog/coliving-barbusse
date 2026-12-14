import { getJson, redisKey, setJson } from "./redis";
import type { PowerRisk } from "./power-risk";

/**
 * État du risque de dépassement dans Redis (`lib/power-risk.ts`) :
 *
 * - `barbusse:power:risk` : la décision, réécrite par `heating-automation` à chaque passage (son
 *   `since` ne bouge que quand elle change), lue par `heating-reset` et le dashboard ;
 * - `barbusse:power:lowered` : les radiateurs de chambre baissés d'1 °C, pour les remettre à la
 *   sortie du risque. Un radiateur n'en sort qu'une fois sa consigne remise acceptée.
 *
 * Lecture et écriture ne lèvent jamais : un Redis injoignable ne doit pas arrêter le chauffage.
 * Lecture impossible = pas de risque connu (le chauffage reste normal), mais l'automation relira
 * au passage suivant.
 */
export const POWER_RISK_KEY = redisKey("power", "risk");
export const POWER_LOWERED_KEY = redisKey("power", "lowered");

const DAY = 24 * 3600;

/** Une décision plus vieille que ça n'existe plus (cron arrêté) : 45 min, trois passages manqués. */
const RISK_STALE_MS = 45 * 60 * 1000;

export async function readPowerRisk(): Promise<PowerRisk | null> {
  try {
    return await getJson<PowerRisk>(POWER_RISK_KEY);
  } catch (e) {
    console.error("[power-risk] lecture:", e instanceof Error ? e.message : e);
    return null;
  }
}

export async function savePowerRisk(risk: PowerRisk): Promise<void> {
  try {
    await setJson(POWER_RISK_KEY, risk, DAY);
  } catch (e) {
    console.error("[power-risk] écriture:", e instanceof Error ? e.message : e);
  }
}

/** Le risque en cours selon la dernière décision, si elle est récente. */
export function riskActive(risk: PowerRisk | null, now: Date): boolean {
  if (!risk || !risk.active) return false;
  return now.getTime() - new Date(risk.at).getTime() < RISK_STALE_MS;
}

/** `null` si Redis est illisible : l'appelant ne remet alors rien (il ne sait pas quoi). */
export async function readLoweredDevices(): Promise<Set<string> | null> {
  try {
    const list = await getJson<string[]>(POWER_LOWERED_KEY);
    return new Set(Array.isArray(list) ? list : []);
  } catch (e) {
    console.error("[power-risk] lecture des radiateurs baissés:", e instanceof Error ? e.message : e);
    return null;
  }
}

export async function saveLoweredDevices(dids: ReadonlySet<string>): Promise<void> {
  try {
    // 7 jours : un radiateur baissé dont la remise échoue reste suivi jusqu'à ce qu'elle passe.
    await setJson(POWER_LOWERED_KEY, [...dids], 7 * DAY);
  } catch (e) {
    console.error("[power-risk] écriture des radiateurs baissés:", e instanceof Error ? e.message : e);
  }
}
