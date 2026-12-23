import { getRedis, redisKey } from "./redis";
import type { CozytouchWaterHeaterStatus } from "./types";

/**
 * Journal horaire du ballon, pour savoir **qui chauffe** (PAC ou appoint de 1 800 W) et ce que
 * ça coûte avant de toucher aux profils (revue du 2026-11-07 : rien ne le mesurait).
 *
 * Écrit par `water-heater-automation` à chaque commande appliquée, et sinon une fois par heure
 * (le cron passe toutes les 15 min depuis le 2026-11-09), dans une liste Redis
 * `barbusse:water-heater:log` (plus récent en tête), bornée à 60 jours. L'écart des compteurs
 * cumulés `heatPumpHours` / `electricHours` entre deux entrées donne les heures de PAC et
 * d'appoint de l'heure écoulée. Pas de nom de voyageur : un nombre de personnes seulement.
 */
export const WATER_HEATER_LOG_KEY = redisKey("water-heater", "log");
export const WATER_HEATER_LOG_MAX = 60 * 24;

export interface WaterHeaterLogEntry {
  at: string;
  guests: number;
  profile: string;
  mode: string;
  target: number;
  boost: boolean;
  /** Ancien boost de rattrapage (entrées du 7 au 9/11/2026). */
  catchUp?: boolean;
  /** Heure de pic (Absence attendue) et état Absence constaté (depuis le 2026-11-09). */
  peak?: boolean;
  absence?: boolean;
  /** Version du 9/11 au soir, retirée : charge des radiateurs et appoint permis. */
  radiatorLoadW?: number | null;
  boosterAllowed?: boolean;
  boosterReason?: string;
  bottom: number;
  middle?: number;
  remaining?: number;
  showers?: number;
  heating: boolean;
  powerHeatPump?: number;
  powerElectric?: number;
  heatPumpHours?: number;
  electricHours?: number;
  energy?: number;
  applied: string[];
}

export function logEntry(
  at: Date,
  guests: number,
  profile: string,
  peak: boolean,
  status: CozytouchWaterHeaterStatus,
  applied: string[],
): WaterHeaterLogEntry {
  return {
    at: at.toISOString(),
    guests,
    profile,
    mode: status.mode,
    target: status.targetTemperature,
    boost: status.boostActive,
    peak,
    absence: status.absenceActive ?? false,
    bottom: status.bottomTemperature,
    middle: status.middleTemperature,
    remaining: status.remainingHotWater,
    showers: status.showersRemaining,
    heating: status.isHeating,
    powerHeatPump: status.powerHeatPump,
    powerElectric: status.powerElectric,
    heatPumpHours: status.heatPumpHours,
    electricHours: status.electricHours,
    energy: status.energyConsumption,
    applied,
  };
}

/** Ne lève jamais : un journal raté ne doit pas faire échouer le pilotage. */
export async function appendWaterHeaterLog(entry: WaterHeaterLogEntry): Promise<void> {
  try {
    const redis = getRedis();
    await redis.lpush(WATER_HEATER_LOG_KEY, JSON.stringify(entry));
    await redis.ltrim(WATER_HEATER_LOG_KEY, 0, WATER_HEATER_LOG_MAX - 1);
  } catch (e) {
    console.error("[water-heater-log]", e instanceof Error ? e.message : e);
  }
}

/** Les dernières entrées, plus récente en tête. `[]` si Redis est injoignable. */
export async function readWaterHeaterLog(limit = 12): Promise<WaterHeaterLogEntry[]> {
  try {
    const rows = await getRedis().lrange<unknown>(WATER_HEATER_LOG_KEY, 0, limit - 1);
    return rows.map((r) => (typeof r === "string" ? JSON.parse(r) : r) as WaterHeaterLogEntry);
  } catch (e) {
    console.error("[water-heater-log] lecture:", e instanceof Error ? e.message : e);
    return [];
  }
}

/** La plus récente entrée vieille d'au moins `ageMs` (pour voir si la PAC a tourné depuis). */
export function entryOlderThan(
  entries: readonly WaterHeaterLogEntry[],
  now: Date,
  ageMs: number,
  has?: keyof WaterHeaterLogEntry,
): WaterHeaterLogEntry | null {
  return (
    entries.find((e) => now.getTime() - new Date(e.at).getTime() >= ageMs && (has === undefined || e[has] != null)) ??
    null
  );
}

/**
 * La consigne a monté depuis moins de `ms` (préchauffe 50 → 60 °C, dès 12 h la veille d'une arrivée) : une
 * entrée de cette période, ou la dernière d'avant, avait une consigne plus basse que `current`.
 * La dernière d'avant compte, car le journal n'écrit qu'une entrée par heure quand rien ne change.
 */
export function targetRaisedWithin(
  entries: readonly WaterHeaterLogEntry[],
  now: Date,
  ms: number,
  current: number,
): boolean {
  for (const e of entries) {
    const age = now.getTime() - new Date(e.at).getTime();
    // Au-delà de la période plus une heure et quart : un trou de journal, pas « la dernière d'avant ».
    if (age >= ms + 75 * 60_000) return false;
    if (e.target < current) return true;
    if (age >= ms) return false;
  }
  return false;
}

/** Une entrée par heure au plus quand rien n'a changé : `true` si celle-ci peut s'écrire. */
export async function claimHourlyLogSlot(): Promise<boolean> {
  try {
    const res = await getRedis().set(redisKey("water-heater", "log-slot"), "1", { nx: true, ex: 55 * 60 });
    return res === "OK";
  } catch {
    return true;
  }
}

/** Une Absence journalisée depuis `since` : la PAC a pu s'arrêter normalement. */
export function absenceSince(entries: readonly WaterHeaterLogEntry[], since: string | undefined): boolean {
  if (!since) return false;
  return entries.some((e) => e.at >= since && e.absence === true);
}

/**
 * Depuis quand le boost est constaté (marche forcée lancée à la main, `keepManualBoost`) : posé
 * au premier passage qui le voit, effacé dès qu'il n'est plus actif. Ne lève jamais : Redis
 * injoignable → `null`, et le boost est coupé comme avant.
 */
const BOOST_SINCE_KEY = redisKey("water-heater", "boost-since");

export async function trackBoostSince(active: boolean, now: Date, available = true): Promise<string | null> {
  try {
    const redis = getRedis();
    if (!active) {
      // Une lecture vide (thermo indisponible) remonte `boostActive: false` : on n'efface pas, sans
      // quoi les 3 h repartiraient de zéro au passage suivant.
      if (available) await redis.del(BOOST_SINCE_KEY);
      return null;
    }
    // 48 h : un boost que la coupure ne parvient pas à arrêter ne rouvre pas de nouvelle fenêtre.
    await redis.set(BOOST_SINCE_KEY, now.toISOString(), { nx: true, ex: 48 * 3600 });
    return (await redis.get<string>(BOOST_SINCE_KEY)) ?? null;
  } catch (e) {
    console.error("[water-heater-log] boost-since:", e instanceof Error ? e.message : e);
    return null;
  }
}

/**
 * Repose la date (marche forcée relancée depuis le dashboard) ou l'efface (l'automation vient de
 * couper le boost) : sans quoi un boost relancé après la coupure des 3 h héritait de l'ancienne
 * date et était recoupé au passage suivant (relecture Fable du 06/12). Ne lève jamais.
 */
export async function resetBoostSince(now: Date | null): Promise<void> {
  try {
    if (now) await getRedis().set(BOOST_SINCE_KEY, now.toISOString(), { ex: 48 * 3600 });
    else await getRedis().del(BOOST_SINCE_KEY);
  } catch (e) {
    console.error("[water-heater-log] boost-since:", e instanceof Error ? e.message : e);
  }
}

/** Lecture seule, pour le contrôle du ballon (qui ne doit pas poser la date à la place de l'automation). */
export async function readBoostSince(): Promise<string | null> {
  try {
    return (await getRedis().get<string>(BOOST_SINCE_KEY)) ?? null;
  } catch {
    return null;
  }
}

/**
 * Heures de PAC et d'appoint par jour (heure de Paris), d'après les compteurs cumulés du journal :
 * écart entre la première entrée du jour et la première du lendemain (la dernière du jour pour
 * aujourd'hui, ou si le lendemain manque). Le jour le plus ancien, peut-être tronqué par la limite
 * de lecture, est écarté. Affiché par le dashboard pour voir si la PAC fait son travail.
 */
export interface DailyHeatingHours {
  date: string;
  heatPumpHours: number;
  electricHours: number;
  maxGuests: number;
}

export function dailyHeatingHours(entries: readonly WaterHeaterLogEntry[], days: number): DailyHeatingHours[] {
  const asc = [...entries]
    .filter((e) => e.heatPumpHours != null && e.electricHours != null)
    .sort((a, b) => a.at.localeCompare(b.at));
  const byDay = new Map<string, WaterHeaterLogEntry[]>();
  for (const e of asc) {
    const d = new Date(e.at).toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
    const list = byDay.get(d) ?? [];
    list.push(e);
    byDay.set(d, list);
  }
  const dates = [...byDay.keys()].sort();
  const out: DailyHeatingHours[] = [];
  dates.forEach((d, i) => {
    const list = byDay.get(d)!;
    const following = dates[i + 1] ? byDay.get(dates[i + 1])![0] : null;
    // Un jour sans entrée (panne Redis) ne reporte pas ses heures sur la veille.
    const contiguous = following !== null && Date.parse(following.at) - Date.parse(list[list.length - 1].at) <= 24 * 3_600_000;
    const next = contiguous ? following! : list[list.length - 1];
    out.push({
      date: d,
      heatPumpHours: Math.max(0, next.heatPumpHours! - list[0].heatPumpHours!),
      electricHours: Math.max(0, next.electricHours! - list[0].electricHours!),
      maxGuests: Math.max(...list.map((e) => e.guests)),
    });
  });
  return out.slice(1).slice(-days).reverse();
}

/**
 * Puissance moyenne du thermo depuis une entrée du journal, d'après le compteur d'énergie cumulé
 * (Wh) : les états de puissance remontés par Cozytouch restent figés (1 800 W d'appoint affichés
 * en permanence). `null` si l'écart est trop court (moins de 10 min) ou un compteur absent.
 */
export function thermoPowerW(
  last: Pick<WaterHeaterLogEntry, "at" | "energy"> | undefined,
  energyNow: number | undefined,
  now: Date,
): number | null {
  if (!last || last.energy == null || energyNow == null) return null;
  const hours = (now.getTime() - new Date(last.at).getTime()) / 3_600_000;
  if (hours < 10 / 60) return null;
  return Math.max(0, Math.round((energyNow - last.energy) / hours));
}
