import { getRedis, redisKey } from "./redis";
import { isPowerReading, READINGS_KEPT, type PowerReading } from "./power-reading";

/**
 * Mesures du Shelly dans Redis : liste `barbusse:power:readings`, la plus récente en tête, une
 * heure gardée (`READINGS_KEPT`). Écrite par `POST /api/power/reading`, lue par
 * `heating-automation` (`lib/power-reading.ts`).
 */
export const POWER_READINGS_KEY = redisKey("power", "readings");

/** La liste disparaît 2 h après la dernière mesure : un Shelly muet ne laisse rien de vieux. */
const READINGS_TTL = 2 * 3600;

/** La dernière mesure gardée, avant d'écrire la nouvelle (journal : le relais a-t-il changé ?). */
export async function readLatestReading(): Promise<PowerReading | null> {
  try {
    const v = await getRedis().lindex(POWER_READINGS_KEY, 0);
    const parsed = typeof v === "string" ? (JSON.parse(v) as unknown) : v;
    return isPowerReading(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Lève si Redis refuse : la route répond alors 503, le Shelly réessaiera à la minute suivante. */
export async function savePowerReading(reading: PowerReading): Promise<void> {
  const redis = getRedis();
  const p = redis.pipeline();
  p.lpush(POWER_READINGS_KEY, JSON.stringify(reading));
  p.ltrim(POWER_READINGS_KEY, 0, READINGS_KEPT - 1);
  p.expire(POWER_READINGS_KEY, READINGS_TTL);
  await p.exec();
}

/**
 * Les mesures gardées ; `[]` si Redis est illisible (le risque revient alors au mode de repli,
 * comme sans Shelly). Une entrée abîmée est écartée.
 */
export async function readPowerReadings(): Promise<PowerReading[]> {
  try {
    const raw = await getRedis().lrange<unknown>(POWER_READINGS_KEY, 0, READINGS_KEPT - 1);
    return raw
      .map((v) => {
        if (typeof v !== "string") return v;
        try {
          return JSON.parse(v) as unknown;
        } catch {
          return null;
        }
      })
      .filter(isPowerReading);
  } catch (e) {
    console.error("[power-reading] lecture:", e instanceof Error ? e.message : e);
    return [];
  }
}
