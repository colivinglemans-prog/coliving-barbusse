import { getRedis, redisKey } from "@/lib/redis";

/**
 * L'interrupteur à deux clés de l'envoi des prix, **seul** : le mode (`PRICING_PUSH_MODE`) et le
 * coupe-circuit (`barbusse:pricing:halt`). Module léger, sans Beds24 ni moteur, pour les lecteurs qui
 * n'ont besoin que de savoir si le moteur écrit (la grille de la page Tarifs, 72 passages par jour).
 * L'écriture reste dans `./push` (porte unique), qui réexporte ces fonctions.
 */
export type PushMode = "off" | "dry" | "live";

export const HALT_KEY = redisKey("pricing", "halt");

/** Variable absente ou inconnue = `off` (fail closed). */
export function pushMode(): PushMode {
  const v = process.env.PRICING_PUSH_MODE;
  return v === "live" || v === "dry" ? v : "off";
}

/** `true` si le coupe-circuit est posé **ou** si Redis ne répond pas (fail closed). */
export async function isHalted(): Promise<boolean> {
  try {
    return (await getRedis().get(HALT_KEY)) !== null;
  } catch {
    return true;
  }
}
