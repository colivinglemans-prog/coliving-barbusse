import { getJson, redisKey, setJson } from "./redis";

/**
 * Température extérieure au Mans (Open-Meteo, gratuit, sans compte ni clé), 06/12/2026 : le
 * thermo n'a pas de sonde d'air (41 états Cozytouch relus) et sa PAC s'arrête sous 8 °C d'air
 * dans le garage non chauffé. L'extérieur sert d'approximation pour dire si un arrêt de la PAC
 * est probablement normal (froid) ou une vraie panne.
 *
 * Coordonnées de la ville (pas de l'adresse : rien de personnel ne part chez Open-Meteo). Gardée
 * 30 min en Redis : un appel par demi-heure au plus. Ne lève jamais : `null` si indisponible.
 */
const LE_MANS = { latitude: 48.0, longitude: 0.2 } as const;
const CACHE_KEY = redisKey("weather", "outdoor");
const CACHE_TTL_S = 30 * 60;

interface OutdoorMemo {
  temperatureC: number;
  at: string;
}

export async function getOutdoorTemperature(): Promise<number | null> {
  try {
    const cached = await getJson<OutdoorMemo>(CACHE_KEY);
    if (cached && typeof cached.temperatureC === "number") return cached.temperatureC;
  } catch {
    // Redis illisible : on interroge Open-Meteo.
  }
  try {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${LE_MANS.latitude}&longitude=${LE_MANS.longitude}` +
      `&current=temperature_2m&timezone=Europe%2FParis`;
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return null;
    const temperatureC = parseOpenMeteo(await res.json());
    if (temperatureC === null) return null;
    await setJson(CACHE_KEY, { temperatureC, at: new Date().toISOString() }, CACHE_TTL_S).catch(() => {});
    return temperatureC;
  } catch (e) {
    console.error("[weather] Open-Meteo:", e instanceof Error ? e.message : e);
    return null;
  }
}

/**
 * La température du cache seulement, sans appel à Open-Meteo : pour un journal qui ne doit pas
 * ajouter d'appel réseau (`lib/heating-temps.ts`). `null` si absente ou illisible.
 */
export async function readCachedOutdoorTemperature(): Promise<number | null> {
  try {
    const cached = await getJson<OutdoorMemo>(CACHE_KEY);
    return cached && typeof cached.temperatureC === "number" ? cached.temperatureC : null;
  } catch {
    return null;
  }
}

/** `{ current: { temperature_2m } }` → °C, ou `null`. */
export function parseOpenMeteo(body: unknown): number | null {
  const current = (body as { current?: { temperature_2m?: unknown } } | null)?.current;
  const t = current ? Number(current.temperature_2m) : NaN;
  return Number.isFinite(t) ? Math.round(t * 10) / 10 : null;
}
