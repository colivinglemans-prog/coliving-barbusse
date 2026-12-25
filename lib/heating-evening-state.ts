/**
 * Mémoire du confort du soir d'arrivée (`lib/heating-evening.ts`) : par jour de Paris, les pièces
 * gardées, les pièces libérées et les passages au seuil, `barbusse:heating:evening-cft:<date>`,
 * gardée 24 h. Lue et écrite par `heating-automation` seulement (le reset et la fin d'un override
 * remettent la présence 15 min au plus, accepté avec le plan du 25/12/2026).
 */
import type { EveningMemo } from "./heating-evening";
import { getJson, redisKey, setJson } from "./redis";

const TTL_S = 24 * 3600;

const key = (date: string) => redisKey("heating", "evening-cft", date);

/** `null` : Redis illisible (rien n'est gardé, présence partout : le comportement d'avant). */
export async function readEveningMemo(date: string): Promise<EveningMemo | null> {
  try {
    const m = await getJson<EveningMemo>(key(date));
    if (!m) return { kept: [], released: [], high: {} };
    const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    const high: Record<string, number> = {};
    if (m.high && typeof m.high === "object") {
      for (const [did, n] of Object.entries(m.high)) if (typeof n === "number" && Number.isFinite(n)) high[did] = n;
    }
    return { kept: ids(m.kept), released: ids(m.released), high };
  } catch (e) {
    console.error("[heating-evening] lecture:", e instanceof Error ? e.message : e);
    return null;
  }
}

/** Lève si l'écriture échoue : une libération non enregistrée laisse la pièce en confort. */
export async function saveEveningMemo(date: string, memo: EveningMemo): Promise<void> {
  await setJson(key(date), memo, TTL_S);
}
