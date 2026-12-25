/**
 * Préchauffe selon l'écart (décision de l'hôte du 25/12/2026, jour de grand froid où les chambres
 * étaient à 11 °C à l'arrivée) : chaque zone passe en **confort** plus ou moins tôt avant l'arrivée,
 * selon l'écart entre sa pièce la plus froide et sa consigne confort.
 *
 * - durée = écart ÷ vitesse (1 °C/h par défaut, à mesurer ensuite) + 30 min de marge ;
 * - bornée entre arrivée − 6 h et arrivée − 2 h (− 2 h = le confort de 15 h pour 17 h, comme
 *   avant), décalage de la zone compris (`staggerMinutes`) ;
 * - seulement le jour d'une arrivée, avant elle (`arrival-morning`, `preheat-eco`) : jamais un
 *   jour de rotation (éco de 9 h à 17 h, décision de l'hôte), jamais maison occupée.
 *
 * Une pièce sous 15 °C chauffe déjà à pleine puissance en éco (`lib/radiator-load.ts`) : le gain
 * vient de l'heure à laquelle la zone **démarre**, pas du passage de l'éco au confort. Par grand
 * froid, toutes les zones partent à − 6 h et les plus froides ne sont pas à la consigne à
 * l'arrivée : limite acceptée par l'hôte.
 *
 * Fonctions pures (`tests/heating/preheat-gap.test.ts`) ; la mémoire des zones parties vit dans
 * Redis (`lib/heating-preheat-state.ts`).
 */
import type { HeatingSituation } from "./heating-schedule";
import type { RadiatorReading } from "./radiator-load";
import type { HeatzyZone } from "./types";

/**
 * `observe` : calculé, journalisé et affiché, sans toucher aux radiateurs. `active` : les zones
 * parties passent en confort. Passage en `active` sur accord de l'hôte, après une arrivée observée.
 */
export const PREHEAT_GAP_MODE: "observe" | "active" = "observe";

export const PREHEAT_GAP = {
  /** Vitesse de montée par défaut, prudente (décision de l'hôte), avant mesure. */
  rateCPerH: 1,
  marginMin: 30,
  /** Au plus tôt, avant l'arrivée (décision de l'hôte). */
  earliestBeforeMin: 6 * 60,
  /** Au plus tard : le confort de 15 h pour une arrivée à 17 h, comme avant. */
  latestBeforeMin: 2 * 60,
  /** Lectures plausibles d'une pièce, en °C. */
  minValidC: 3,
  maxValidC: 30,
} as const;

/** Situations où la préchauffe selon l'écart peut avancer le confort. */
export const PREHEAT_GAP_SITUATIONS: ReadonlySet<HeatingSituation> = new Set(["arrival-morning", "preheat-eco"]);

export interface ColdestRoom {
  name: string;
  c: number;
}

/**
 * Radiateurs pris en compte par la préchauffe selon l'écart (voir `coldestRoom`) et par le confort
 * du soir d'arrivée (`lib/heating-evening.ts`).
 */
export function countedDevices(zone: Pick<HeatzyZone, "devices">, excluded: ReadonlySet<string>): Set<string> {
  return new Set(
    zone.devices
      .filter((d) => d.alerts !== false && d.unpaired !== true && d.preheatIgnore !== true && !excluded.has(d.did))
      .map((d) => d.did),
  );
}

/**
 * Repli quand la mémoire Redis est illisible : la zone est-elle déjà partie en confort ? Oui si un
 * de ses radiateurs retenus (mêmes exclusions que `coldestRoom`) est en confort (`cft`, `cft1`,
 * `cft2`) — avant l'arrivée, seule la préchauffe selon l'écart l'y met (overrides écartés). Une
 * zone délestée en éco au passage précédent n'est pas reconnue : elle retombe sur les heures fixes,
 * le délestage primant de toute façon.
 */
export function alreadyInComfort(
  zone: Pick<HeatzyZone, "id" | "devices">,
  readings: readonly RadiatorReading[],
  excluded: ReadonlySet<string>,
): boolean {
  const counted = countedDevices(zone, excluded);
  return readings.some(
    (r) => r.zoneId === zone.id && counted.has(r.did) && r.online && typeof r.attrs?.mode === "string" && r.attrs.mode.startsWith("cft"),
  );
}

/**
 * La pièce la plus froide de la zone, parmi les radiateurs en ligne, ni écartés (verrouillés, sous
 * override), ni tenus hors des alertes, ni non appairés, ni marqués `preheatIgnore` (vérandas).
 * Lectures en dixièmes, hors plage plausible ignorées. `null` : aucune lecture valable.
 */
export function coldestRoom(
  zone: Pick<HeatzyZone, "id" | "devices">,
  readings: readonly RadiatorReading[],
  excluded: ReadonlySet<string>,
): ColdestRoom | null {
  const counted = countedDevices(zone, excluded);
  let best: ColdestRoom | null = null;
  for (const r of readings) {
    if (r.zoneId !== zone.id || !counted.has(r.did) || !r.online || !r.attrs) continue;
    const raw = r.attrs.cur_temp;
    if (typeof raw !== "number" || !Number.isFinite(raw)) continue;
    const c = raw / 10;
    if (c < PREHEAT_GAP.minValidC || c > PREHEAT_GAP.maxValidC) continue;
    if (best === null || c < best.c) best = { name: r.name, c };
  }
  return best;
}

/**
 * Minute du jour où la zone passe en confort : arrivée − (écart ÷ vitesse + marge), bornée entre
 * arrivée − 6 h et arrivée − 2 h, décalage de la zone ajouté aux deux bornes (−15 = un quart
 * d'heure plus tôt, comme `zoneHour`), puis bornée à la journée.
 */
export function comfortStartMinute(input: {
  checkInHour: number;
  gapC: number;
  rateCPerH?: number;
  staggerMinutes?: number;
}): number {
  const rate = input.rateCPerH && input.rateCPerH > 0 ? input.rateCPerH : PREHEAT_GAP.rateCPerH;
  const checkIn = input.checkInHour * 60;
  const stagger = input.staggerMinutes ?? 0;
  const needed = input.gapC > 0 ? (input.gapC / rate) * 60 + PREHEAT_GAP.marginMin : 0;
  const earliest = checkIn - PREHEAT_GAP.earliestBeforeMin + stagger;
  const latest = checkIn - PREHEAT_GAP.latestBeforeMin + stagger;
  const start = Math.min(latest, Math.max(earliest, Math.round(checkIn - needed)));
  return Math.min(23 * 60 + 59, Math.max(0, start));
}

export interface PreheatStart {
  startedAt: string;
  gapC: number;
  coldest: string;
  coldestC: number;
  /** Minute du jour calculée pour le départ. */
  startMinute: number;
}

export type PreheatDecision =
  | { kind: "none" }
  | { kind: "keep" }
  | { kind: "wait"; startMinute: number; gapC: number; coldest: ColdestRoom }
  | { kind: "start"; entry: PreheatStart; coldest: ColdestRoom };

/**
 * Décision pour une zone, à un passage. `started` : la zone est déjà partie aujourd'hui (mémoire).
 * Hors des situations de préchauffe, rien. Sans lecture valable, rien : la zone garde les heures
 * fixes.
 */
export function preheatDecision(input: {
  situation: HeatingSituation;
  zone: Pick<HeatzyZone, "id" | "devices" | "cftTemp" | "staggerMinutes">;
  readings: readonly RadiatorReading[];
  excluded: ReadonlySet<string>;
  checkInHour: number;
  minuteOfDay: number;
  started: boolean;
  now: Date;
  rateCPerH?: number;
}): PreheatDecision {
  if (!PREHEAT_GAP_SITUATIONS.has(input.situation) || input.zone.cftTemp === undefined) return { kind: "none" };
  if (input.started) return { kind: "keep" };
  const coldest = coldestRoom(input.zone, input.readings, input.excluded);
  if (coldest === null) return { kind: "none" };
  const gapC = Math.round((input.zone.cftTemp / 10 - coldest.c) * 10) / 10;
  const startMinute = comfortStartMinute({
    checkInHour: input.checkInHour,
    gapC,
    rateCPerH: input.rateCPerH,
    staggerMinutes: input.zone.staggerMinutes,
  });
  if (input.minuteOfDay < startMinute) return { kind: "wait", startMinute, gapC, coldest };
  return {
    kind: "start",
    coldest,
    entry: { startedAt: input.now.toISOString(), gapC, coldest: coldest.name, coldestC: coldest.c, startMinute },
  };
}

/** « 11 h 30 » pour une minute du jour. */
export function minuteLabel(m: number): string {
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return mm === 0 ? `${h} h` : `${h} h ${String(mm).padStart(2, "0")}`;
}
