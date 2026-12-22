import { getJson, redisKey, setJson } from "./redis";
import type { ReheatState, VacantDecision } from "./vacant-cut";

/**
 * 300 L coupé maison vide (lot 1.6, `lib/vacant-cut.ts`), dans Redis :
 *
 * - `barbusse:power:vacant` : la décision, réécrite par `water-heater-automation` toutes les
 *   15 min (1 h de vie : un cron arrêté ne laisse pas le 300 L coupé), lue par la route de
 *   réception du Shelly à chaque mesure ;
 * - `barbusse:power:reheat` : la chauffe qui suit un rallumage, écrite par la route (pince C),
 *   lue par `water-heater-automation` pour l'alerte « aucune chauffe ».
 *
 * Lecture : `null` si absent ou illisible (le 300 L reste alors alimenté). Rien ici ne lève.
 */
export const VACANT_KEY = redisKey("power", "vacant");
export const REHEAT_KEY = redisKey("power", "reheat");

async function safeGet<T>(key: string): Promise<T | null> {
  try {
    return await getJson<T>(key);
  } catch (e) {
    console.error("[vacant-cut] lecture:", e instanceof Error ? e.message : e);
    return null;
  }
}

async function safeSet(key: string, value: unknown, ttl: number): Promise<void> {
  try {
    await setJson(key, value, ttl);
  } catch (e) {
    console.error("[vacant-cut] écriture:", e instanceof Error ? e.message : e);
  }
}

export const readVacantDecision = () => safeGet<VacantDecision>(VACANT_KEY);
export const saveVacantDecision = (d: VacantDecision) => safeSet(VACANT_KEY, d, 3600);

export const readReheat = () => safeGet<ReheatState>(REHEAT_KEY);
/** 3 jours : le suivi d'un rallumage n'a plus de sens après l'arrivée. */
export const saveReheat = (s: ReheatState) => safeSet(REHEAT_KEY, s, 3 * 24 * 3600);
