import { getJson, getRedis, redisKey, setJson } from "./redis";
import type { ShedState } from "./load-shedding";
import type { PowerCut } from "./power-cut";

/**
 * État partagé du chauffage dans Redis, écrit par `heating-automation` (toutes les 15 min) :
 *
 * - `shed` : le délestage du quart d'heure (`lib/load-shedding.ts`), lu par `heating-reset` pour
 *   ne pas rallumer une zone délestée, et par le dashboard ;
 * - `load` : la charge estimée des radiateurs après ce passage, affichée par le dashboard ;
 * - `online` / `power-cut` : la détection de coupure (`lib/power-cut.ts`).
 *
 * Lecture et écriture ne lèvent jamais : un Redis injoignable ne doit pas arrêter le chauffage.
 */
export const HEATING_SHED_KEY = redisKey("heating", "shed");
export const HEATING_LOAD_KEY = redisKey("heating", "load");
export const HEATING_ONLINE_KEY = redisKey("heating", "online");
export const HEATING_POWER_CUT_KEY = redisKey("heating", "power-cut");

export interface HeatingLoadMemo {
  /** Charge estimée des radiateurs après les modes posés à ce passage (délestage compris). */
  totalW: number;
  capW: number;
  /** Zones réellement délestées à ce passage (vide en observation). */
  shedZones: string[];
  /** En observation : les zones que le délestage aurait mises en éco. */
  observedShedZones?: string[];
  unknown: string[];
  at: string;
}

const HOUR = 3600;

async function read<T>(key: string): Promise<T | null> {
  try {
    return await getJson<T>(key);
  } catch (e) {
    console.error(`[heating-state] lecture ${key}:`, e instanceof Error ? e.message : e);
    return null;
  }
}

async function write(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  try {
    await setJson(key, value, ttlSeconds);
  } catch (e) {
    console.error(`[heating-state] écriture ${key}:`, e instanceof Error ? e.message : e);
  }
}

export const readShedState = () => read<ShedState>(HEATING_SHED_KEY);
export const saveShedState = (s: ShedState) => write(HEATING_SHED_KEY, s, HOUR);

export const readHeatingLoad = () => read<HeatingLoadMemo>(HEATING_LOAD_KEY);
export const saveHeatingLoad = (m: HeatingLoadMemo) => write(HEATING_LOAD_KEY, m, HOUR);

export const readOnlineRadiators = () => read<string[]>(HEATING_ONLINE_KEY);
export const saveOnlineRadiators = (names: string[]) => write(HEATING_ONLINE_KEY, names, 2 * HOUR);

export const readPowerCut = () => read<PowerCut>(HEATING_POWER_CUT_KEY);
export async function savePowerCut(cut: PowerCut | null): Promise<void> {
  if (cut) return write(HEATING_POWER_CUT_KEY, cut, 24 * HOUR);
  try {
    await getRedis().del(HEATING_POWER_CUT_KEY);
  } catch (e) {
    console.error("[heating-state] suppression power-cut:", e instanceof Error ? e.message : e);
  }
}

/** Une charge mémorisée encore valable (moins de 20 min : un passage de 15 min, plus une marge). */
export function freshLoad(memo: HeatingLoadMemo | null, now: Date): HeatingLoadMemo | null {
  if (!memo) return null;
  return now.getTime() - new Date(memo.at).getTime() < 20 * 60 * 1000 ? memo : null;
}

/**
 * Charge maximale estimée de chaque jour (06/12/2026, passage à 12 kVA) : sans historique, le
 * délestage, toujours en observation, ne pouvait pas se calibrer. Une clé par jour
 * et par cron (`barbusse:heating:load-day:AAAA-MM-JJ` pour les radiateurs,
 * `barbusse:heating:load-day-total:AAAA-MM-JJ` pour le total : un cron ne réécrit jamais la
 * mesure de l'autre), gardées 90 jours :
 *
 * - `radiatorsW` : charge estimée des radiateurs, écrite par `heating-automation` (15 min), avec
 *   le nombre de passages au-dessus du plafond (`overCapPasses`) ;
 * - `totalW` : radiateurs + puissance **mesurée** du thermo (PAC et appoint), écrite par
 *   `water-heater-automation` (15 min) ; le thermo y est une moyenne sur environ 1 h. Ni le ballon classique de 300 L (~3 kW) ni la cuisine ne
 *   sont mesurés : à comparer à l'abonnement avec cette marge en tête.
 */
export interface HeatingLoadDay {
  date: string;
  capW?: number;
  radiatorsW?: number;
  radiatorsAt?: string;
  overCapPasses?: number;
  totalW?: number;
  totalAt?: string;
}

const LOAD_DAY_TTL = 90 * 24 * HOUR;
const loadDayKey = (date: string) => redisKey("heating", "load-day", date);
const loadDayTotalKey = (date: string) => redisKey("heating", "load-day-total", date);

/** Ne lève jamais. Une clé par cron : la lecture puis l'écriture ne se marchent pas dessus. */
export async function recordLoadDay(
  date: string,
  sample: { radiatorsW?: number; totalW?: number; capW?: number },
  at: Date,
): Promise<void> {
  try {
    if (sample.totalW != null) {
      const total = (await getJson<HeatingLoadDay>(loadDayTotalKey(date))) ?? { date };
      if (total.totalW == null || sample.totalW > total.totalW) {
        await setJson(loadDayTotalKey(date), { date, totalW: sample.totalW, totalAt: at.toISOString() }, LOAD_DAY_TTL);
      }
    }
    if (sample.radiatorsW == null) return;
    const day = (await getJson<HeatingLoadDay>(loadDayKey(date))) ?? { date };
    if (day.radiatorsW == null || sample.radiatorsW > day.radiatorsW) {
      day.radiatorsW = sample.radiatorsW;
      day.radiatorsAt = at.toISOString();
    }
    if (sample.capW != null) {
      day.capW = sample.capW;
      if (sample.radiatorsW > sample.capW) day.overCapPasses = (day.overCapPasses ?? 0) + 1;
    }
    await setJson(loadDayKey(date), day, LOAD_DAY_TTL);
  } catch (e) {
    console.error("[heating-state] charge du jour:", e instanceof Error ? e.message : e);
  }
}

/** Les jours demandés qui ont une mesure, dans l'ordre donné. `[]` si Redis est injoignable. */
export async function readLoadDays(dates: readonly string[]): Promise<HeatingLoadDay[]> {
  const days = await Promise.all(
    dates.map(async (d) => {
      const [rad, total] = await Promise.all([read<HeatingLoadDay>(loadDayKey(d)), read<HeatingLoadDay>(loadDayTotalKey(d))]);
      if (!rad && !total) return null;
      return { ...(rad ?? {}), ...(total ? { totalW: total.totalW, totalAt: total.totalAt } : {}), date: d } as HeatingLoadDay;
    }),
  );
  return days.filter((d): d is HeatingLoadDay => d !== null);
}
