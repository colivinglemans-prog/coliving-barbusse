/**
 * Confort du soir d'arrivée (décision de l'hôte du 25/12/2026) : le jour d'une arrivée, de l'heure
 * d'arrivée jusqu'au confort de 20 h, une pièce encore froide reste en **confort** au lieu du mode
 * présence, qui la laisserait à 15 °C tant que personne n'y entre (le 25/12, les chambres 3, 7 et 8
 * sont restées collées à 15 °C de 18 h à 19 h).
 *
 * - fenêtre : maison occupée, arrivée le jour même, à partir de l'heure d'arrivée retenue, et
 *   **zone attendue en `presence`** (décalage des étages compris : pas de borne fixe à 20 h, le
 *   1er étage passe en confort à 20 h 15 et le dernier à 19 h 45) ;
 * - pièces retenues : celles de la préchauffe selon l'écart (`countedDevices`) — vérandas et
 *   chambre 9 écartées (`preheatIgnore`) ;
 * - une pièce sous 18 °C est gardée en confort ; **deux passages de suite à 18 °C ou plus** la
 *   libèrent, et elle reste alors en présence (pas d'aller-retour) ;
 * - le délestage passe avant (la zone délestée passe en éco).
 *
 * Fonctions pures (`tests/heating/evening-comfort.test.ts`) ; mémoire dans Redis
 * (`lib/heating-evening-state.ts`).
 */
import type { HeatingSituation } from "./heating-schedule";
import { countedDevices, PREHEAT_GAP } from "./heating-preheat";
import type { RadiatorReading } from "./radiator-load";
import type { HeatzyMode, HeatzyZone } from "./types";

/**
 * `observe` : calculé, mémorisé et affiché, sans toucher aux radiateurs. `active` : les pièces
 * gardées passent en confort. Passage en `active` sur accord de l'hôte, après un soir observé.
 */
export const EVENING_CFT_MODE: "observe" | "active" = "observe";

export const EVENING_CFT = {
  /** Seuil de libération (décision de l'hôte). */
  thresholdC: 18,
  /** Passages de suite au seuil ou plus pour libérer : une lecture haute isolée ne suffit pas. */
  confirmPasses: 2,
} as const;

export interface EveningMemo {
  /** Pièces gardées en confort au dernier passage. */
  kept: string[];
  /** Pièces libérées ce jour-là : en présence jusqu'au confort de 20 h. */
  released: string[];
  /** Passages de suite au seuil ou plus, par pièce. */
  high: Record<string, number>;
}

export const EMPTY_EVENING_MEMO: EveningMemo = { kept: [], released: [], high: {} };

/** La zone est-elle dans la fenêtre du soir d'arrivée ? */
export function inEveningWindow(input: {
  zoneSituation: HeatingSituation;
  zoneMode: HeatzyMode | null;
  arrivalToday: boolean;
  checkInHour: number;
  hour: number;
}): boolean {
  return (
    input.arrivalToday &&
    input.zoneSituation === "occupied" &&
    input.zoneMode === "presence" &&
    input.hour >= input.checkInHour
  );
}

export interface EveningRoom {
  did: string;
  name: string;
  c: number;
}

export interface EveningDecision {
  memo: EveningMemo;
  /** Pièces à garder en confort à ce passage. */
  kept: Set<string>;
  newlyKept: EveningRoom[];
  newlyReleased: EveningRoom[];
  /** La mémoire a changé : à réécrire. */
  changed: boolean;
}

const validC = (r: RadiatorReading | undefined): number | null => {
  if (!r || !r.online || !r.attrs) return null;
  const raw = r.attrs.cur_temp;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  const c = raw / 10;
  return c < PREHEAT_GAP.minValidC || c > PREHEAT_GAP.maxValidC ? null : c;
};

/**
 * Décision d'un passage. `zonesInWindow` : les zones dans la fenêtre. Une pièce gardée dont la
 * lecture manque (hors ligne, aberrante) reste gardée sans que rien d'autre ne change pour elle.
 */
export function eveningComfortDecision(input: {
  zonesInWindow: ReadonlyArray<Pick<HeatzyZone, "id" | "devices">>;
  readings: readonly RadiatorReading[];
  excluded: ReadonlySet<string>;
  memo: EveningMemo;
}): EveningDecision {
  const byDid = new Map(input.readings.map((r) => [r.did, r]));
  const wasKept = new Set(input.memo.kept);
  const released = new Set(input.memo.released);
  const high: Record<string, number> = {};
  const kept = new Set<string>();
  const newlyKept: EveningRoom[] = [];
  const newlyReleased: EveningRoom[] = [];

  for (const zone of input.zonesInWindow) {
    for (const did of countedDevices(zone, input.excluded)) {
      if (released.has(did)) continue;
      const r = byDid.get(did);
      const c = validC(r);
      if (c === null) {
        if (wasKept.has(did)) {
          kept.add(did);
          if (input.memo.high[did]) high[did] = input.memo.high[did];
        }
        continue;
      }
      const name = r!.name;
      if (c >= EVENING_CFT.thresholdC) {
        const n = (input.memo.high[did] ?? 0) + 1;
        if (n >= EVENING_CFT.confirmPasses) {
          released.add(did);
          if (wasKept.has(did)) newlyReleased.push({ did, name, c });
          continue;
        }
        high[did] = n;
        // Premier passage haut : une pièce gardée le reste, une autre reste en présence.
        if (wasKept.has(did)) kept.add(did);
        continue;
      }
      kept.add(did);
      if (!wasKept.has(did)) newlyKept.push({ did, name, c });
    }
  }

  const memo: EveningMemo = { kept: [...kept].sort(), released: [...released].sort(), high };
  const changed = JSON.stringify(memo) !== JSON.stringify(normalize(input.memo));
  return { memo, kept, newlyKept, newlyReleased, changed };
}

function normalize(m: EveningMemo): EveningMemo {
  return { kept: [...m.kept].sort(), released: [...m.released].sort(), high: { ...m.high } };
}

/**
 * Mode posé sur un radiateur : celui de sa zone, sauf une pièce gardée d'une zone en présence,
 * qui passe en confort. `applied` : vide hors mode `active`.
 */
export function deviceMode(zoneMode: HeatzyMode | null, did: string, applied: ReadonlySet<string>): HeatzyMode | null {
  return zoneMode === "presence" && applied.has(did) ? "cft" : zoneMode;
}
