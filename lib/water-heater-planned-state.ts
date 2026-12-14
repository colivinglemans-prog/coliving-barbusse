import { getJson, redisKey, setJson } from "./redis";
import type { PlannedBoost } from "./water-heater-planned";

/**
 * Marche forcée planifiée du thermo dans Redis (`barbusse:water-heater:planned-boost`), écrite par
 * `water-heater-automation`, lue par `water-heater-health`. Gardée 6 h après sa fin : le contrôle
 * et la détection de la PAC à l'arrêt excusent l'appoint qu'elle a fait tourner (2 h).
 *
 * Ne lève jamais : Redis illisible = aucune marche forcée connue. L'automation n'en lance alors
 * pas (l'écriture échouerait aussi) et coupe un boost qu'elle ne reconnaît pas comme le sien,
 * sauf marche forcée lancée à la main (`keepManualBoost`).
 */
export const PLANNED_BOOST_KEY = redisKey("water-heater", "planned-boost");

const TTL_SECONDS = 9 * 3600;

export async function readPlannedBoost(): Promise<PlannedBoost | null> {
  try {
    return await getJson<PlannedBoost>(PLANNED_BOOST_KEY);
  } catch (e) {
    console.error("[water-heater-planned] lecture:", e instanceof Error ? e.message : e);
    return null;
  }
}

/** `true` si l'écriture a réussi : une marche forcée non enregistrée ne doit pas être lancée. */
export async function savePlannedBoost(p: PlannedBoost): Promise<boolean> {
  try {
    await setJson(PLANNED_BOOST_KEY, p, TTL_SECONDS);
    return true;
  } catch (e) {
    console.error("[water-heater-planned] écriture:", e instanceof Error ? e.message : e);
    return false;
  }
}
