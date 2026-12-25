/**
 * Journal des températures des pièces (préchauffe selon l'écart, 25/12/2026) : à chaque passage
 * de `heating-automation`, la température, le mode et la consigne confort de chaque radiateur,
 * `barbusse:heating:temps`, le plus récent en tête, 14 jours. Sert à mesurer la vitesse de montée
 * de chaque zone (`zoneRates`), aujourd'hui fixée à 1 °C/h (`PREHEAT_GAP.rateCPerH`).
 *
 * Aucun appel Heatzy en plus : les radiateurs sont déjà lus par le passage (`readRadiators`).
 */
import type { RadiatorReading } from "./radiator-load";
import { getRedis, redisKey } from "./redis";

const KEY = redisKey("heating", "temps");
/** 14 jours à un passage par quart d'heure. */
const MAX_ENTRIES = 14 * 96;

export interface RoomTemp {
  did: string;
  zoneId: string;
  /** °C, `null` si illisible ou hors ligne. */
  c: number | null;
  mode: string | null;
  /** Consigne confort lue sur le radiateur, °C. */
  cftC: number | null;
  /** Radiateur tenu à la main (override, verrou) ou zone délestée : hors mesure de vitesse. */
  held?: boolean;
  /**
   * `derog_mode` lu (3 = mode présence : `mode` est alors le palier, `cft` si quelqu'un est
   * détecté). Depuis le 25/12/2026, pour observer les chambres restées vides (`roomPresence`).
   */
  derog?: number;
}

export interface TempsEntry {
  at: string;
  situation: string;
  outdoorC?: number | null;
  rooms: RoomTemp[];
}

const tenth = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v / 10 : null);

/** L'entrée d'un passage, à partir des lectures déjà faites. */
export function tempsEntry(input: {
  at: Date;
  situation: string;
  outdoorC?: number | null;
  readings: readonly RadiatorReading[];
  held: ReadonlySet<string>;
}): TempsEntry {
  return {
    at: input.at.toISOString(),
    situation: input.situation,
    ...(input.outdoorC !== undefined && { outdoorC: input.outdoorC }),
    rooms: input.readings.map((r) => ({
      did: r.did,
      zoneId: r.zoneId,
      c: r.online && r.attrs ? tenth(r.attrs.cur_temp) : null,
      mode: r.online && r.attrs && typeof r.attrs.mode === "string" ? r.attrs.mode : null,
      cftC: r.online && r.attrs ? tenth(r.attrs.cft_temp) : null,
      ...(input.held.has(r.did) && { held: true }),
      ...(r.online && r.attrs && typeof r.attrs.derog_mode === "number" && { derog: r.attrs.derog_mode }),
    })),
  };
}

/** Ne lève jamais : un journal raté ne doit pas faire échouer le passage. */
export async function appendTempsEntry(entry: TempsEntry): Promise<void> {
  try {
    const redis = getRedis();
    await redis.lpush(KEY, JSON.stringify(entry));
    await redis.ltrim(KEY, 0, MAX_ENTRIES - 1);
  } catch (e) {
    console.error("[heating-temps] journal:", e instanceof Error ? e.message : e);
  }
}

/** Le journal, du plus récent au plus ancien ; `[]` si illisible. */
export async function readTempsEntries(count = MAX_ENTRIES): Promise<TempsEntry[]> {
  try {
    const raw = await getRedis().lrange<unknown>(KEY, 0, count - 1);
    return raw
      .map((x) => (typeof x === "string" ? (JSON.parse(x) as TempsEntry) : (x as TempsEntry)))
      .filter((e) => e && typeof e.at === "string" && Array.isArray(e.rooms));
  } catch (e) {
    console.error("[heating-temps] lecture:", e instanceof Error ? e.message : e);
    return [];
  }
}

const RATES_KEY = redisKey("heating", "temp-rates");
/** Les vitesses ne bougent qu'à chaque montée : recalculées au plus toutes les 3 h. */
const RATES_TTL_S = 3 * 3600;

/**
 * Vitesses mesurées par zone, pour le dashboard : depuis un cache de 3 h, sinon recalculées sur le
 * journal entier (~1,8 Mo une fois plein). Sans cache, la page (rafraîchie toutes les 30 s) lirait
 * le journal entier à chaque fois (relecture Fable). `{}` si illisible ; ne lève jamais.
 */
export async function readZoneRatesCached(): Promise<Record<string, { rateCPerH: number; runs: number }>> {
  try {
    const cached = await getRedis().get<unknown>(RATES_KEY);
    if (cached && typeof cached === "object") return cached as Record<string, { rateCPerH: number; runs: number }>;
    if (typeof cached === "string") return JSON.parse(cached) as Record<string, { rateCPerH: number; runs: number }>;
  } catch (e) {
    console.error("[heating-temps] cache vitesses:", e instanceof Error ? e.message : e);
  }
  const rates = zoneRates(await readTempsEntries());
  try {
    await getRedis().set(RATES_KEY, JSON.stringify(rates), { ex: RATES_TTL_S });
  } catch (e) {
    console.error("[heating-temps] cache vitesses:", e instanceof Error ? e.message : e);
  }
  return rates;
}

const HEATING_MODES = new Set(["cft", "eco"]);
/** Une montée compte si elle dure au moins 1 h et gagne au moins 1 °C. */
const MIN_RUN_MS = 60 * 60_000;
const MIN_RISE_C = 1;
/** Deux relevés à plus de 40 min d'écart coupent la montée (passage manqué). */
const MAX_GAP_MS = 40 * 60_000;

/**
 * Vitesse de montée mesurée, en °C/h, par zone : pour chaque pièce, les montées continues
 * (mode confort ou éco, encore à plus de 1 °C sous sa consigne confort, pas tenue à la main), au
 * moins 1 h et 1 °C ; la médiane des 5 dernières montées de la zone. Fonction pure.
 */
export function zoneRates(entries: readonly TempsEntry[]): Record<string, { rateCPerH: number; runs: number }> {
  const chrono = [...entries].sort((a, b) => a.at.localeCompare(b.at));
  const byRoom = new Map<string, Array<{ t: number; c: number; zoneId: string; ok: boolean }>>();
  for (const e of chrono) {
    const t = Date.parse(e.at);
    for (const r of e.rooms) {
      const list = byRoom.get(r.did) ?? [];
      const ok =
        r.c !== null &&
        r.mode !== null &&
        HEATING_MODES.has(r.mode) &&
        r.held !== true &&
        r.cftC !== null &&
        r.c < r.cftC - 1;
      list.push({ t, c: r.c ?? NaN, zoneId: r.zoneId, ok });
      byRoom.set(r.did, list);
    }
  }
  const runsByZone = new Map<string, Array<{ end: number; rate: number }>>();
  for (const points of byRoom.values()) {
    let start: (typeof points)[number] | null = null;
    let last: (typeof points)[number] | null = null;
    const close = () => {
      if (start && last && last.t - start.t >= MIN_RUN_MS && last.c - start.c >= MIN_RISE_C) {
        const list = runsByZone.get(start.zoneId) ?? [];
        list.push({ end: last.t, rate: (last.c - start.c) / ((last.t - start.t) / 3_600_000) });
        runsByZone.set(start.zoneId, list);
      }
      start = null;
      last = null;
    };
    for (const p of points) {
      if (!p.ok || (last && p.t - last.t > MAX_GAP_MS)) {
        close();
        if (!p.ok) continue;
      }
      if (start === null) start = p;
      last = p;
    }
    close();
  }
  const out: Record<string, { rateCPerH: number; runs: number }> = {};
  for (const [zoneId, runs] of runsByZone) {
    const recent = runs.sort((a, b) => b.end - a.end).slice(0, 5).map((r) => r.rate).sort((a, b) => a - b);
    const mid = Math.floor(recent.length / 2);
    const median = recent.length % 2 === 1 ? recent[mid] : (recent[mid - 1] + recent[mid]) / 2;
    out[zoneId] = { rateCPerH: Math.round(median * 100) / 100, runs: runs.length };
  }
  return out;
}

/** Deux relevés plus rapprochés que ça (double passage de cron) n'en font qu'un. */
const MIN_STEP_MS = 10 * 60_000;

export interface RoomPresenceDay {
  /** Relevés en mode présence dont le précédent l'était déjà (palier à jour). */
  readable: number;
  /** Parmi eux, palier `cft` : quelqu'un détecté. */
  present: number;
  /** Décompte des paliers lus (`cft`, `cft1`, `cft2`, `eco`…). */
  tiers: Record<string, number>;
  /** Premier et dernier relevé avec présence (ISO). */
  firstSeen?: string;
  lastSeen?: string;
}

/**
 * Chambres restées vides (décision de l'hôte du 25/12/2026, observation seulement) : par radiateur
 * et par jour de Paris, les relevés en mode présence et ceux où quelqu'un est détecté.
 *
 * - un relevé ne compte que si le **précédent** du même radiateur était déjà en mode présence :
 *   `setDeviceMode("presence")` ne remet pas le palier à jour, et le premier relevé après le confort
 *   (7 h, arrivée, fin d'override ou de délestage) lirait encore `cft` (relecture Fable) ;
 * - un relevé à moins de 10 min du précédent est ignoré (double passage) ;
 * - seuls les relevés d'une maison occupée comptent.
 *
 * « Jamais lisible » (aucun relevé) n'est pas « sans présence ». Fonction pure.
 */
export function roomPresence(
  entries: readonly TempsEntry[],
  range: { from?: string; to?: string } = {},
): Record<string, Record<string, RoomPresenceDay>> {
  const chrono = [...entries].sort((a, b) => a.at.localeCompare(b.at));
  const out: Record<string, Record<string, RoomPresenceDay>> = {};
  const prev = new Map<string, { t: number; derog: number | undefined }>();
  for (const e of chrono) {
    const t = Date.parse(e.at);
    const day = new Date(t).toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
    for (const r of e.rooms) {
      const before = prev.get(r.did);
      if (before && t - before.t < MIN_STEP_MS) continue;
      prev.set(r.did, { t, derog: r.derog });
      if (e.situation !== "occupied") continue;
      if ((range.from && day < range.from) || (range.to && day > range.to)) continue;
      const days = (out[r.did] ??= {});
      const d = (days[day] ??= { readable: 0, present: 0, tiers: {} });
      if (r.derog !== 3 || before?.derog !== 3 || r.mode === null) continue;
      d.readable += 1;
      d.tiers[r.mode] = (d.tiers[r.mode] ?? 0) + 1;
      if (r.mode === "cft") {
        d.present += 1;
        d.firstSeen ??= e.at;
        d.lastSeen = e.at;
      }
    }
  }
  return out;
}

/**
 * Délais du mode présence (observation, 25/12/2026) : temps écoulé entre le dernier relevé `cft`
 * (quelqu'un détecté) et le premier relevé à chaque palier inférieur (`cft1`, `cft2`, `eco`), sans
 * présence entre-temps. Précision : un passage, 15 min. Mêmes règles de lisibilité que
 * `roomPresence` (relevé précédent déjà en présence, double passage ignoré). En minutes.
 */
export function presenceStepDelays(entries: readonly TempsEntry[]): Record<"cft1" | "cft2" | "eco", number[]> {
  const out: Record<"cft1" | "cft2" | "eco", number[]> = { cft1: [], cft2: [], eco: [] };
  const chrono = [...entries].sort((a, b) => a.at.localeCompare(b.at));
  const prev = new Map<string, { t: number; derog: number | undefined }>();
  const lastCft = new Map<string, { t: number; seen: Set<string> }>();
  for (const e of chrono) {
    const t = Date.parse(e.at);
    for (const r of e.rooms) {
      const before = prev.get(r.did);
      if (before && t - before.t < MIN_STEP_MS) continue;
      prev.set(r.did, { t, derog: r.derog });
      if (r.derog !== 3 || before?.derog !== 3 || r.mode === null) {
        lastCft.delete(r.did);
        continue;
      }
      if (r.mode === "cft") {
        lastCft.set(r.did, { t, seen: new Set() });
        continue;
      }
      const from = lastCft.get(r.did);
      if (!from || from.seen.has(r.mode) || !(r.mode === "cft1" || r.mode === "cft2" || r.mode === "eco")) continue;
      from.seen.add(r.mode);
      out[r.mode].push(Math.round((t - from.t) / 60_000));
    }
  }
  return out;
}
