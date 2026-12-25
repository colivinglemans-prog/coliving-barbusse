/**
 * Mémoire de la préchauffe selon l'écart (`lib/heating-preheat.ts`) : par jour de Paris, les zones
 * parties en confort, `barbusse:heating:preheat:<date>`, gardée 48 h. Une zone partie y reste
 * jusqu'à l'arrivée, même quand l'écart se resserre (sinon elle repasserait en éco au passage
 * suivant).
 */
import { PREHEAT_GAP_MODE, type PreheatStart } from "./heating-preheat";
import { getJson, redisKey, setJson } from "./redis";

const TTL_S = 48 * 3600;

export type PreheatMemo = Record<string, PreheatStart>;

const key = (date: string) => redisKey("heating", "preheat", date);

/** `null` : Redis illisible (le cron garde alors en confort une zone dont les radiateurs y sont). */
export async function readPreheatMemo(date: string): Promise<PreheatMemo | null> {
  try {
    return (await getJson<PreheatMemo>(key(date))) ?? {};
  } catch (e) {
    console.error("[heating-preheat] lecture:", e instanceof Error ? e.message : e);
    return null;
  }
}

/** Lève si l'écriture échoue : la zone ne part pas, faute de pouvoir la tenir au passage suivant. */
export async function savePreheatMemo(date: string, memo: PreheatMemo): Promise<void> {
  await setJson(key(date), memo, TTL_S);
}

/**
 * Zones parties en confort aujourd'hui, **seulement en mode `active`** : ce que lisent le reset,
 * le dashboard, la sonde de préparation et le forçage manuel. Illisible : aucune (heures fixes).
 */
export async function earlyComfortZones(date: string): Promise<Set<string>> {
  if (PREHEAT_GAP_MODE !== "active") return new Set();
  const memo = await readPreheatMemo(date);
  return new Set(Object.keys(memo ?? {}));
}

/** Une ligne du compte rendu du dernier passage, pour le dashboard. */
export interface PreheatReportLine {
  zone: string;
  kind: "keep" | "wait" | "start";
  /** « 11 h 30 » pour `wait`. */
  startAt?: string;
  /** « Chambre 9 10.9 °C ». */
  coldest?: string;
  gapC?: number;
}

const reportKey = (date: string) => redisKey("heating", "preheat-report", date);

/** Ne lève jamais : le compte rendu n'est qu'un affichage. */
export async function savePreheatReport(date: string, lines: PreheatReportLine[]): Promise<void> {
  try {
    await setJson(reportKey(date), { at: new Date().toISOString(), lines }, 24 * 3600);
  } catch (e) {
    console.error("[heating-preheat] compte rendu:", e instanceof Error ? e.message : e);
  }
}

export async function readPreheatReport(date: string): Promise<{ at: string; lines: PreheatReportLine[] } | null> {
  try {
    return await getJson<{ at: string; lines: PreheatReportLine[] }>(reportKey(date));
  } catch {
    return null;
  }
}
