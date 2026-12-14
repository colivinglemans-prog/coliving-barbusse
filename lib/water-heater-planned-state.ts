import { getJson, redisKey, setJson } from "./redis";
import type { PlannedBoost } from "./water-heater-planned";
import type { HeaterKick } from "./water-heater-kick";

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

/**
 * Relance automatique du thermo (`lib/water-heater-kick.ts`) : `barbusse:water-heater:kick`, gardée
 * 48 h. Une seule clé plutôt qu'une par date : un épisode qui passe minuit ne doit pas permettre
 * une seconde relance. Lecture en erreur = `undefined` : l'automation ne relance pas sans savoir.
 */
export const HEATER_KICK_KEY = redisKey("water-heater", "kick");

const KICK_TTL_SECONDS = 48 * 3600;

export async function readHeaterKick(): Promise<HeaterKick | null | undefined> {
  try {
    return await getJson<HeaterKick>(HEATER_KICK_KEY);
  } catch (e) {
    console.error("[water-heater-kick] lecture:", e instanceof Error ? e.message : e);
    return undefined;
  }
}

/** `true` si l'écriture a réussi : une relance non enregistrée ne doit pas être lancée. */
export async function saveHeaterKick(k: HeaterKick): Promise<boolean> {
  try {
    await setJson(HEATER_KICK_KEY, k, KICK_TTL_SECONDS);
    return true;
  } catch (e) {
    console.error("[water-heater-kick] écriture:", e instanceof Error ? e.message : e);
    return false;
  }
}
