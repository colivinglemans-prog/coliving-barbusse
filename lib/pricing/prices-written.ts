import { getRedis, redisKey } from "@/lib/redis";

/**
 * **Heure de la dernière écriture des prix dans Beds24** par l'envoi du moteur (`lib/pricing/push.ts`),
 * notée **après** la fin de l'écriture (relue ou non). Elle sert à la grille de la page Tarifs : depuis
 * la bascule du 01/12/2026, les prix ne changent plus qu'à cette heure-là (plus de Beyond), donc un prix
 * relevé après n'a pas à être redemandé (socle v3.41.0, `renewal`).
 *
 * Une clé à part plutôt que `push-last` : le journal du dernier passage est écrasé par un passage
 * « rien à écrire » (un envoi relancé à la main juste après), qui ferait oublier l'écriture.
 */
export const PRICES_WRITTEN_KEY = redisKey("pricing", "prices-written-at");

/** Filet : un prix plus vieux est redemandé même sans écriture connue (retouche à la main dans Beds24). */
export const GRID_MAX_AGE_HOURS = 30;
/** Âge au-delà duquel la grille est « périmée » (job et page) : au-dessus du filet et de 24 h + un cycle. */
export const GRID_STALE_HOURS = 36;

export async function markPricesWritten(at: Date = new Date()): Promise<void> {
  await getRedis().set(PRICES_WRITTEN_KEY, at.toISOString());
}

/** L'heure notée, `null` si aucune, `undefined` si Redis est illisible. */
export async function pricesWrittenAt(): Promise<string | null | undefined> {
  try {
    const v = await getRedis().get<string>(PRICES_WRITTEN_KEY);
    return typeof v === "string" ? v : null;
  } catch {
    return undefined;
  }
}

/**
 * Le mode de renouvellement de la grille. **Sur changement** seulement si le moteur est seul à écrire
 * les prix et qu'on sait quand il l'a fait : envoi en `live`, coupe-circuit non posé, heure d'écriture
 * connue. Sinon (`undefined`) : renouvellement par âge continu, comme avant la bascule — c'est aussi le
 * cas d'un retour arrière vers Beyond, qui écrit à des heures inconnues.
 */
export function gridRenewal(input: {
  mode: "off" | "dry" | "live";
  halted: boolean;
  writtenAt: string | null | undefined;
}): { changedAt: string; maxAgeHours: number } | undefined {
  if (input.mode !== "live" || input.halted) return undefined;
  if (typeof input.writtenAt !== "string" || !Number.isFinite(Date.parse(input.writtenAt))) return undefined;
  return { changedAt: input.writtenAt, maxAgeHours: GRID_MAX_AGE_HOURS };
}
