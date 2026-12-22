import { getRedis, redisKey } from "./redis";
import { nextPowerDay, parisDate, shedEvent, vacantEvent, type PowerDay, type PowerEvent } from "./power-journal";
import { nextReheat } from "./vacant-cut";
import { readReheat, saveReheat } from "./vacant-cut-state";
import type { PowerReading } from "./power-reading";

/**
 * Journal du délestage dans Redis (lot 1.5, `lib/power-journal.ts`), gardé 90 jours :
 *
 * - `barbusse:power:day:<jour>` : maximum, minutes délestées, mesures reçues. Écrit **seulement**
 *   par `POST /api/power/reading` (une fois par minute : pas de course) ;
 * - `barbusse:power:events:<jour>` : liste des événements (`RPUSH`, atomique), écrite par la route
 *   (300 L coupé ou rendu) et par `heating-automation` (chambres à −1 °C, étage en éco).
 *
 * Rien ici ne lève : le journal ne doit jamais faire refuser une mesure ni arrêter le chauffage.
 */
const DAYS_TTL = 90 * 24 * 3600;
const MAX_EVENTS = 200;

export const powerDayKey = (date: string) => redisKey("power", "day", date);
export const powerEventsKey = (date: string) => redisKey("power", "events", date);

function parse<T>(v: unknown): T | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") return v as T;
  try {
    return JSON.parse(v) as T;
  } catch {
    return null;
  }
}

export async function appendPowerEvent(event: PowerEvent): Promise<void> {
  try {
    const key = powerEventsKey(parisDate(event.at));
    const p = getRedis().pipeline();
    p.rpush(key, JSON.stringify(event));
    p.ltrim(key, -MAX_EVENTS, -1);
    p.expire(key, DAYS_TTL);
    await p.exec();
  } catch (e) {
    console.error("[power-journal] événement:", e instanceof Error ? e.message : e);
  }
}

/** La mesure dans le journal du jour, et l'événement du 300 L si le relais a changé. */
export async function journalReading(reading: PowerReading, prev: PowerReading | null): Promise<void> {
  try {
    const key = powerDayKey(parisDate(reading.at));
    const day = nextPowerDay(parse<PowerDay>(await getRedis().get(key)), reading);
    await getRedis().set(key, JSON.stringify(day), { ex: DAYS_TTL });
  } catch (e) {
    console.error("[power-journal] jour:", e instanceof Error ? e.message : e);
  }
  const event = shedEvent(prev, reading);
  if (event) await appendPowerEvent(event);

  // Coupure maison vide (lot 1.6) : coupé / rallumé, puis la chauffe vue par la pince C.
  const vacant = vacantEvent(prev, reading);
  if (vacant) await appendPowerEvent(vacant);
  if (vacant?.kind === "vacant-off") {
    await saveReheat({ since: reading.at });
  } else if (!reading.vacant) {
    const reheat = await readReheat();
    if (reheat && !reheat.hotAt) {
      const step = nextReheat(reheat, reading.c, reading.at);
      if (step.event) {
        await saveReheat(step.state);
        await appendPowerEvent({ at: reading.at, kind: step.event === "heating" ? "reheat-heating" : "reheat-hot" });
      }
    }
  }
}

/** Les jours demandés, dans l'ordre ; un jour absent ou illisible est omis. */
export async function readPowerDays(dates: readonly string[]): Promise<PowerDay[]> {
  if (dates.length === 0) return [];
  try {
    const raw = await getRedis().mget<unknown[]>(...dates.map(powerDayKey));
    return raw.map((v) => parse<PowerDay>(v)).filter((d): d is PowerDay => d !== null && typeof d.maxA === "number");
  } catch (e) {
    console.error("[power-journal] lecture des jours:", e instanceof Error ? e.message : e);
    return [];
  }
}

export async function readPowerEvents(date: string): Promise<PowerEvent[]> {
  try {
    const raw = await getRedis().lrange<unknown>(powerEventsKey(date), 0, -1);
    return raw.map((v) => parse<PowerEvent>(v)).filter((e): e is PowerEvent => e !== null && typeof e.at === "string");
  } catch (e) {
    console.error("[power-journal] lecture des événements:", e instanceof Error ? e.message : e);
    return [];
  }
}
