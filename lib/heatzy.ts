import type { HeatzyMode, HeatzyZoneConfig } from "./types";
import { readFileSync } from "fs";
import { join } from "path";
import { getRedis, redisKey } from "./redis";
import type { RadiatorReading } from "./radiator-load";
import { parseOverride, type HeatingOverride } from "./heating-overrides";
import { parseBoost, type SetpointBoost } from "./heating-boosts";

const LOCKS_KEY = "heatzy:locked-devices";
const LOCK_UNTIL_KEY = "heatzy:locked-until";
const OVERRIDE_KEY = "heatzy:override";
/** Consignes temporaires (`lib/heating-boosts.ts`), clé neuve donc préfixée : `barbusse:heatzy:setpoint-boost`. */
const BOOST_KEY = redisKey("heatzy", "setpoint-boost");
const EXTRAS_KEY = "heatzy:extra-devices";
const SUMMER_MODE_KEY = "heatzy:summer-mode";

// In-memory cache to reduce Redis calls (TTL 60s)
const cache = new Map<string, { value: unknown; expires: number }>();
const CACHE_TTL = 60_000;

function getCached<T>(key: string): T | undefined {
  const entry = cache.get(key);
  if (entry && entry.expires > Date.now()) return entry.value as T;
  return undefined;
}

function setCached(key: string, value: unknown) {
  cache.set(key, { value, expires: Date.now() + CACHE_TTL });
}

// ─── Scheduling logic ───────────────────────────────────────
//
// Le mode attendu vit dans `lib/heating-schedule.ts` (pur, testé) : une seule source pour
// l'automatisation, le reset, le dashboard et la préparation d'arrivée. Réexporté ici pour
// les appelants historiques.
export {
  getOccupiedMode,
  getBetweenReservationsMode,
  getHeatingRules,
  expectedHeatingMode,
  heatingSituation,
  isOccupiedAt,
  resetTarget,
} from "./heating-schedule";

const GIZWITS_APP_ID = "c70a66ff039d41b4a220e198b0fcc8b3";
const BASE_URL = "https://euapi.gizwits.com";

// ─── Token cache (module-level, survives within a single serverless invocation) ─

let cachedToken: string | null = null;
let tokenExpiresAt = 0;

// ─── Authentication ─────────────────────────────────────────

async function heatzyLogin(): Promise<{ token: string; expiresAt: number }> {
  const email = process.env.HEATZY_EMAIL;
  const password = process.env.HEATZY_PASSWORD;
  if (!email || !password) {
    throw new Error("HEATZY_EMAIL and HEATZY_PASSWORD must be set");
  }

  const res = await fetch(`${BASE_URL}/app/login`, {
    method: "POST",
    headers: {
      "X-Gizwits-Application-Id": GIZWITS_APP_ID,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ username: email, password, lang: "en" }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`Heatzy login failed: ${res.status} ${res.statusText}`);
  }

  const data = await res.json();
  // Token valid for 7 days, refresh 1 hour before expiry
  const expiresAt = Date.now() + 6 * 24 * 60 * 60 * 1000;
  return { token: data.token, expiresAt };
}

async function getHeatzyToken(): Promise<string> {
  if (cachedToken && Date.now() < tokenExpiresAt) {
    return cachedToken;
  }
  const { token, expiresAt } = await heatzyLogin();
  cachedToken = token;
  tokenExpiresAt = expiresAt;
  return token;
}

// ─── Generic fetch wrapper ──────────────────────────────────

/**
 * Délai d'expiration de chaque appel Gizwits (2026-11-16) : sans lui, une API qui ne répond plus
 * gardait le cron jusqu'au `maxDuration` de Vercel, sans erreur ni alerte. Un délai dépassé lève
 * comme une panne ordinaire (`TimeoutError`), que l'appelant traite déjà.
 */
const FETCH_TIMEOUT_MS = 10_000;

async function heatzyFetch<T>(
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
  retry = true,
): Promise<T> {
  const token = await getHeatzyToken();

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      "X-Gizwits-Application-Id": GIZWITS_APP_ID,
      "X-Gizwits-User-token": token,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  // Jeton refusé avant son échéance supposée (7 jours) : on l'oublie, on se reconnecte et on
  // réessaie **une** fois. Il restait en cache jusqu'au redémarrage de l'instance.
  if (res.status === 401 && retry) {
    cachedToken = null;
    tokenExpiresAt = 0;
    return heatzyFetch<T>(method, path, body, false);
  }

  if (!res.ok) {
    throw new Error(`Heatzy API error: ${res.status} ${res.statusText} on ${method} ${path}`);
  }

  return res.json();
}

// ─── Device operations ──────────────────────────────────────

interface GizwitsBinding {
  did: string;
  dev_alias: string;
  mac: string;
  is_online: boolean;
  product_name: string;
}

interface GizwitsBindingsResponse {
  devices: GizwitsBinding[];
}

export async function getDevices() {
  const data = await heatzyFetch<GizwitsBindingsResponse>(
    "GET",
    "/app/bindings?limit=30&skip=0",
  );
  return data.devices ?? [];
}

interface GizwitsDeviceData {
  attr: {
    mode?: string;
    cur_temp?: number;
    [key: string]: unknown;
  };
}

export async function getDeviceStatus(did: string) {
  const data = await heatzyFetch<GizwitsDeviceData>(
    "GET",
    `/app/devdata/${did}/latest`,
  );
  return data.attr ?? {};
}

export async function setDeviceMode(did: string, mode: HeatzyMode | string) {
  if (mode === "presence") {
    // Presence detection is controlled via derog_mode, not mode
    await heatzyFetch("POST", `/app/control/${did}`, {
      attrs: { derog_mode: 3 },
    });
  } else {
    // Send derog_mode and mode as separate commands (sending both at once is ignored by some devices)
    await heatzyFetch("POST", `/app/control/${did}`, {
      attrs: { derog_mode: 0 },
    });
    await sleep(100);
    await heatzyFetch("POST", `/app/control/${did}`, {
      attrs: { mode },
    });
  }
}

export async function setDevicePilotLock(did: string, locked: boolean) {
  await heatzyFetch("POST", `/app/control/${did}`, {
    attrs: { lock_switch: locked ? 1 : 0 },
  });
}

// ─── Zone operations ────────────────────────────────────────

let zoneConfigCache: HeatzyZoneConfig | null = null;

function getBaseZoneConfig(): HeatzyZoneConfig {
  if (zoneConfigCache) return zoneConfigCache;
  const filePath = join(process.cwd(), "data", "heatzy-zones.json");
  const raw = readFileSync(filePath, "utf-8");
  zoneConfigCache = JSON.parse(raw) as HeatzyZoneConfig;
  return zoneConfigCache;
}

interface ExtraDevice {
  did: string;
  name: string;
  zoneId: string;
  defaultMode: HeatzyMode;
}

export async function getExtraDevices(): Promise<ExtraDevice[]> {
  const cached = getCached<ExtraDevice[]>(EXTRAS_KEY);
  if (cached) return cached;

  try {
    const value = await getRedis().get<ExtraDevice[]>(EXTRAS_KEY);
    const devices = value ?? [];
    setCached(EXTRAS_KEY, devices);
    return devices;
  } catch (e) {
    console.error("getExtraDevices Redis error:", e);
    return [];
  }
}

export async function saveExtraDevices(devices: ExtraDevice[]) {
  await getRedis().set(EXTRAS_KEY, devices);
  setCached(EXTRAS_KEY, devices);
}

export function getZoneConfig(): HeatzyZoneConfig {
  return getBaseZoneConfig();
}

/** Radiateurs tenus hors de toute alerte (`alerts: false` dans `data/heatzy-zones.json`). */
export function alertIgnoredDids(config: HeatzyZoneConfig): Set<string> {
  return new Set(config.zones.flatMap((z) => z.devices).filter((d) => d.alerts === false).map((d) => d.did));
}

/** Merges base config with extra devices from Blob */
export async function getFullZoneConfig(): Promise<HeatzyZoneConfig> {
  const base = getBaseZoneConfig();
  const extras = await getExtraDevices();
  if (extras.length === 0) return base;

  // Deep clone zones to avoid mutating cache
  const zones = base.zones.map((z) => ({
    ...z,
    devices: [...z.devices],
  }));

  for (const extra of extras) {
    const zone = zones.find((z) => z.id === extra.zoneId);
    if (!zone) continue;
    // Don't add if already present
    if (zone.devices.some((d) => d.did === extra.did)) continue;
    zone.devices.push({
      did: extra.did,
      name: extra.name,
      defaultMode: extra.defaultMode,
    });
  }

  // Update roomMapping deviceIds
  const allDids = zones.flatMap((z) => z.devices.map((d) => d.did));
  const config = { ...base, zones };
  for (const key of Object.keys(config.roomMapping)) {
    config.roomMapping[key] = {
      ...config.roomMapping[key],
      deviceIds: allDids,
    };
  }

  return config;
}

/**
 * Radiateurs verrouillés en hors-gel. `fresh` saute le cache mémoire de 60 s : à utiliser avant
 * toute réécriture de la liste, pour ne pas effacer un verrou posé une minute plus tôt depuis le
 * dashboard (autre instance).
 */
export async function getLockedDevices(opts: { fresh?: boolean } = {}): Promise<Set<string>> {
  const cached = opts.fresh ? undefined : getCached<string[]>(LOCKS_KEY);
  if (cached) return new Set(cached);

  try {
    const value = await getRedis().get<string[]>(LOCKS_KEY);
    const arr = value ?? [];
    setCached(LOCKS_KEY, arr);
    return new Set(arr);
  } catch (e) {
    console.error("getLockedDevices Redis error:", e);
  }
  // Fallback to env var
  const env = process.env.LOCKED_DEVICES ?? "";
  if (!env.trim()) return new Set();
  return new Set(env.split(",").map((s) => s.trim()).filter(Boolean));
}

export async function saveLockedDevices(devices: Set<string>) {
  const arr = [...devices];
  await getRedis().set(LOCKS_KEY, arr);
  setCached(LOCKS_KEY, arr);
}

/**
 * Date de fin de chaque verrou (`lib/heating-locks.ts`), hachage radiateur → `YYYY-MM-DD`.
 * Lecture qui ne lève jamais : sans elle, les verrous suivent la règle d'avant (levés au premier
 * départ).
 */
export async function getLockUntil(): Promise<Record<string, string>> {
  try {
    const value = await getRedis().hgetall<Record<string, string>>(LOCK_UNTIL_KEY);
    return value ?? {};
  } catch (e) {
    console.error("getLockUntil Redis error:", e);
    return {};
  }
}

/** Pose (date) ou retire (`null`) la date de fin d'un verrou. */
export async function setLockUntil(did: string, until: string | null): Promise<void> {
  if (until) await getRedis().hset(LOCK_UNTIL_KEY, { [did]: until });
  else await getRedis().hdel(LOCK_UNTIL_KEY, did);
}

/**
 * Overrides temporaires (`lib/heating-overrides.ts`), hachage radiateur → `{ mode, until, setAt }`.
 * Lecture qui ne lève jamais : Redis injoignable ⇒ aucun override, l'automatisation reprend.
 * Les valeurs illisibles sont ignorées. Échus compris : c'est à l'appelant de trier.
 */
export async function getOverrides(): Promise<Record<string, HeatingOverride>> {
  try {
    const value = await getRedis().hgetall<Record<string, unknown>>(OVERRIDE_KEY);
    const out: Record<string, HeatingOverride> = {};
    for (const [did, raw] of Object.entries(value ?? {})) {
      const o = parseOverride(raw);
      if (o) out[did] = o;
    }
    return out;
  } catch (e) {
    console.error("getOverrides Redis error:", e);
    return {};
  }
}

export async function setOverride(did: string, override: HeatingOverride): Promise<void> {
  await getRedis().hset(OVERRIDE_KEY, { [did]: JSON.stringify(override) });
}

export async function clearOverride(did: string): Promise<void> {
  await getRedis().hdel(OVERRIDE_KEY, did);
}

/**
 * Consignes temporaires (`lib/heating-boosts.ts`), hachage radiateur → `{ cftTemp, until, setAt }`.
 * Lecture qui ne lève jamais : Redis injoignable ⇒ aucune, les consignes de la zone reprennent.
 * Échues comprises : c'est à l'appelant de trier.
 */
export async function getBoosts(): Promise<Record<string, SetpointBoost>> {
  try {
    const value = await getRedis().hgetall<Record<string, unknown>>(BOOST_KEY);
    const out: Record<string, SetpointBoost> = {};
    for (const [did, raw] of Object.entries(value ?? {})) {
      const b = parseBoost(raw);
      if (b) out[did] = b;
    }
    return out;
  } catch (e) {
    console.error("getBoosts Redis error:", e);
    return {};
  }
}

export async function setBoost(did: string, boost: SetpointBoost): Promise<void> {
  await getRedis().hset(BOOST_KEY, { [did]: JSON.stringify(boost) });
}

export async function clearBoost(did: string): Promise<void> {
  await getRedis().hdel(BOOST_KEY, did);
}

export async function getSummerMode(): Promise<boolean> {
  const cached = getCached<boolean>(SUMMER_MODE_KEY);
  if (cached !== undefined) return cached;

  try {
    const value = await getRedis().get<boolean>(SUMMER_MODE_KEY);
    const enabled = value === true;
    setCached(SUMMER_MODE_KEY, enabled);
    return enabled;
  } catch (e) {
    console.error("getSummerMode Redis error:", e);
    return false;
  }
}

export async function saveSummerMode(enabled: boolean) {
  await getRedis().set(SUMMER_MODE_KEY, enabled);
  setCached(SUMMER_MODE_KEY, enabled);
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function setZoneMode(zoneId: string, mode: HeatzyMode | string) {
  const config = getZoneConfig();
  const zone = config.zones.find((z) => z.id === zoneId);
  if (!zone) throw new Error(`Zone not found: ${zoneId}`);

  let updated = 0;
  for (const device of zone.devices) {
    await setDeviceMode(device.did, mode);
    updated++;
    if (updated < zone.devices.length) {
      await sleep(100);
    }
  }
  return updated;
}

export async function setDeviceTemperatures(did: string, cftTemp: number, ecoTemp: number) {
  await heatzyFetch("POST", `/app/control/${did}`, {
    attrs: { cft_temp: cftTemp, eco_temp: ecoTemp },
  });
}

export async function resetZoneTemperatures(zoneId: string) {
  const config = getZoneConfig();
  const zone = config.zones.find((z) => z.id === zoneId);
  if (!zone || !zone.cftTemp || !zone.ecoTemp) return 0;

  let updated = 0;
  for (const device of zone.devices) {
    await setDeviceTemperatures(device.did, zone.cftTemp, zone.ecoTemp);
    updated++;
    if (updated < zone.devices.length) await sleep(100);
  }
  return updated;
}

export async function resetAllTemperatures() {
  const config = getZoneConfig();
  let updated = 0;
  for (const zone of config.zones) {
    if (!zone.cftTemp || !zone.ecoTemp) continue;
    for (const device of zone.devices) {
      await setDeviceTemperatures(device.did, zone.cftTemp, zone.ecoTemp);
      updated++;
      await sleep(100);
    }
  }
  return updated;
}

export async function setAllDevicesMode(mode: HeatzyMode | string) {
  const config = getZoneConfig();
  let updated = 0;
  for (const zone of config.zones) {
    for (const device of zone.devices) {
      await setDeviceMode(device.did, mode);
      updated++;
      await sleep(100);
    }
  }
  return updated;
}

// ─── Lecture de tous les radiateurs (charge, délestage, coupure) ───

/**
 * L'état de chaque radiateur configuré (hors `excludedDevices`), lu en parallèle. Un radiateur
 * illisible garde `attrs: null` (compté à 100 % par `estimateRadiatorLoad`). Lève seulement si
 * la liste des appareils est inaccessible (API Heatzy en panne) : l'appelant décide alors.
 */
export async function readRadiators(config?: HeatzyZoneConfig): Promise<RadiatorReading[]> {
  const cfg = config ?? (await getFullZoneConfig());
  const excluded = new Set(cfg.excludedDevices ?? []);
  const online = new Map((await getDevices()).map((d) => [d.did, d.is_online]));
  const devices = cfg.zones.flatMap((zone) =>
    zone.devices.filter((d) => !excluded.has(d.did)).map((d) => ({ zone, d })),
  );
  return Promise.all(
    devices.map(async ({ zone, d }) => {
      const isOnline = online.get(d.did) ?? false;
      let attrs: Record<string, unknown> | null = null;
      if (isOnline) {
        try {
          attrs = await getDeviceStatus(d.did);
        } catch {
          attrs = null;
        }
      }
      return { did: d.did, name: d.name, zoneId: zone.id, online: isOnline, attrs, powerW: d.powerW };
    }),
  );
}
