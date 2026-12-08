import type { HeatzyZone } from "./types";
import { OVERRIDE_HOURS } from "./heating-overrides";

/**
 * Consigne confort temporaire d'un radiateur (2026-12-08) : monter la consigne confort au-dessus
 * de celle de la zone pendant une durée choisie, depuis le dashboard (un radiateur ou toute une
 * zone). Né d'un séjour par gel où les voyageurs avaient froid : « RDC à 20 °C pendant 2 h ».
 * Logique pure, testée sans Redis (`tests/heating/boosts.test.ts`).
 *
 * **Distincte de l'override de mode** (`lib/heating-overrides.ts`) et cumulable avec lui : un
 * override tient le mode (confort 24 h), la consigne temporaire tient la température (20 °C 2 h).
 * Poser l'une ne lève pas l'autre, chacune finit à son heure.
 *
 * Pendant la consigne temporaire, `heating-automation` et `heating-reset` la prennent pour
 * consigne de la zone (`zoneWithBoost`) : ils la réappliquent si le radiateur s'en écarte et ne
 * la « ramènent » plus. À l'échéance, `heating-automation` remet les consignes de la zone et
 * notifie en priorité 2. La consigne éco ne bouge pas.
 *
 * **Fin garantie** : une consigne échue n'est effacée de Redis qu'une fois les consignes de la
 * zone acceptées par le radiateur ; sinon elle reste, échue, et le passage suivant réessaie
 * (sous un override, rien d'autre ne la ferait redescendre). Annuler depuis le dashboard ou
 * verrouiller le radiateur la rend échue (`endBoost`) avant de tenter la remise.
 */

/** Consignes proposées, en °C. Plafond 22 °C : au-delà, des radiateurs de 1 000 W ne suivent pas. */
export const BOOST_TEMPS_C: readonly number[] = [19.5, 20, 20.5, 21, 21.5, 22];

/** Durées proposées : celles de l'override. */
export const BOOST_HOURS = OVERRIDE_HOURS;

export interface SetpointBoost {
  /** Consigne confort tenue, en dixièmes de °C comme l'API Heatzy (200 = 20 °C). */
  cftTemp: number;
  /** Fin, ISO 8601. */
  until: string;
  /** Pose, ISO 8601. */
  setAt: string;
}

export function isBoostTemp(tempC: unknown): tempC is number {
  return typeof tempC === "number" && BOOST_TEMPS_C.includes(tempC);
}

/**
 * La consigne temporaire posée maintenant, ou `null` si la température ou la durée ne sont pas
 * proposées. Qu'elle dépasse bien la consigne de la zone se vérifie radiateur par radiateur
 * (`boostRaisesZone`).
 */
export function newBoost(tempC: unknown, hours: unknown, now: Date): SetpointBoost | null {
  if (!isBoostTemp(tempC) || typeof hours !== "number" || !BOOST_HOURS.includes(hours)) return null;
  return {
    cftTemp: Math.round(tempC * 10),
    until: new Date(now.getTime() + hours * 3_600_000).toISOString(),
    setAt: now.toISOString(),
  };
}

/** Une consigne temporaire ne sert qu'à monter : à la consigne de la zone ou en dessous, refusée. */
export function boostRaisesZone(boost: Pick<SetpointBoost, "cftTemp">, zone: Pick<HeatzyZone, "cftTemp">): boolean {
  return zone.cftTemp !== undefined && boost.cftTemp > zone.cftTemp;
}

/** Lecture tolérante d'une valeur Redis (objet déjà décodé ou chaîne JSON) ; illisible → `null`. */
export function parseBoost(raw: unknown): SetpointBoost | null {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;
  const b = value as Record<string, unknown>;
  if (typeof b.cftTemp !== "number" || !isBoostTemp(b.cftTemp / 10)) return null;
  if (typeof b.until !== "string" || Number.isNaN(Date.parse(b.until))) return null;
  return { cftTemp: b.cftTemp, until: b.until, setAt: typeof b.setAt === "string" ? b.setAt : b.until };
}

/**
 * La zone telle que les crons doivent la voir pour ce radiateur : sa consigne confort remplacée
 * par la consigne temporaire en cours (jamais abaissée). Sans consigne temporaire, la zone telle
 * quelle.
 */
export function zoneWithBoost<Z extends Pick<HeatzyZone, "cftTemp">>(zone: Z, boost: SetpointBoost | undefined): Z {
  if (!boost || zone.cftTemp === undefined || boost.cftTemp <= zone.cftTemp) return zone;
  return { ...zone, cftTemp: boost.cftTemp };
}

/**
 * La consigne arrêtée maintenant : échue, donc plus tenue, mais gardée jusqu'à ce que les
 * consignes de la zone soient remises (le passage suivant de `heating-automation` s'en charge si
 * la remise immédiate échoue). Une consigne déjà échue garde son échéance.
 */
export function endBoost(boost: SetpointBoost, now: Date): SetpointBoost {
  return Date.parse(boost.until) <= now.getTime() ? boost : { ...boost, until: now.toISOString() };
}

/** Le radiateur n'applique pas (ou plus) la consigne temporaire : à reposer. */
export function boostNotApplied(attrs: Record<string, unknown> | null | undefined, boost: SetpointBoost): boolean {
  return !attrs || attrs.cft_temp !== boost.cftTemp;
}
