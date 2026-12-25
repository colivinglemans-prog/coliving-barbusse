import { describe, expect, it } from "vitest";
import {
  deviceMode,
  EMPTY_EVENING_MEMO,
  EVENING_CFT_MODE,
  eveningComfortDecision,
  inEveningWindow,
  type EveningMemo,
} from "@/lib/heating-evening";
import { expectedHeatingMode, preheatHours, type StayDates } from "@/lib/heating-schedule";
import type { RadiatorReading } from "@/lib/radiator-load";
import type { HeatzyZone } from "@/lib/types";

/*
 * Confort du soir d'arrivée (décision de l'hôte du 25/12/2026) : pièces sous 18 °C gardées en
 * confort au lieu de la présence, libérées après deux passages à 18 °C ou plus. Données inventées.
 */

const reading = (did: string, c: number | null, extra: Partial<RadiatorReading> = {}): RadiatorReading => ({
  did,
  name: did,
  zoneId: "1er",
  online: true,
  attrs: c === null ? null : { cur_temp: Math.round(c * 10), mode: "cft", derog_mode: 3, cft_temp: 180 },
  ...extra,
});

const zone: Pick<HeatzyZone, "id" | "devices"> = {
  id: "1er",
  devices: [
    { did: "c3", name: "c3", defaultMode: "fro" },
    { did: "c5", name: "c5", defaultMode: "fro" },
    { did: "c9", name: "c9", defaultMode: "fro", preheatIgnore: true },
    { did: "ver", name: "ver", defaultMode: "fro", alerts: false },
  ],
};

const memo = (m: Partial<EveningMemo> = {}): EveningMemo => ({ kept: [], released: [], high: {}, ...m });

const decide = (readings: RadiatorReading[], m: EveningMemo = memo(), excluded = new Set<string>()) =>
  eveningComfortDecision({ zonesInWindow: [zone], readings, excluded, memo: m });

describe("inEveningWindow — selon le mode attendu de la zone", () => {
  const TODAY = "2026-12-25";
  const arrival: StayDates[] = [{ arrival: TODAY, departure: "2026-12-27" }];
  const rotation: StayDates[] = [
    { arrival: "2026-12-22", departure: TODAY },
    { arrival: TODAY, departure: "2026-12-27" },
  ];
  const window = (stays: StayDates[], h: number, m: number, stagger = 0) => {
    const z = { staggerMinutes: stagger };
    const e = expectedHeatingMode(stays, TODAY, h, z, m);
    return inEveningWindow({
      zoneSituation: e.situation,
      zoneMode: e.mode,
      arrivalToday: stays.some((b) => b.arrival === TODAY && b.departure > TODAY),
      checkInHour: preheatHours(stays, TODAY).checkIn,
      hour: h,
    });
  };

  it("de 17 h à 20 h, pas avant ni après", () => {
    expect(window(arrival, 16, 47)).toBe(false);
    expect(window(arrival, 17, 2)).toBe(true);
    expect(window(arrival, 19, 47)).toBe(true);
    expect(window(arrival, 20, 2)).toBe(false);
  });

  it("décalage des étages : 1er (+15) encore en présence à 20 h 09, dernier (−15) en confort à 19 h 47", () => {
    expect(window(arrival, 20, 9, 15)).toBe(true);
    expect(window(arrival, 20, 17, 15)).toBe(false);
    expect(window(arrival, 19, 47, -15)).toBe(false);
  });

  it("arrivée anticipée à 14 h : dès 14 h", () => {
    const early: StayDates[] = [{ arrival: TODAY, departure: "2026-12-27", arrivalHour: 14 }];
    expect(window(early, 13, 47)).toBe(false);
    expect(window(early, 14, 2)).toBe(true);
  });

  it("rotation : le matin des partants non, la soirée des arrivants oui", () => {
    expect(window(rotation, 8, 2)).toBe(false);
    expect(window(rotation, 17, 2)).toBe(true);
  });

  it("lendemain de l'arrivée (maison occupée, pas d'arrivée) : non", () => {
    expect(window(arrival.map((b) => ({ ...b, arrival: "2026-12-24" })), 17, 2)).toBe(false);
  });
});

describe("eveningComfortDecision", () => {
  it("garde les pièces sous 18 °C ; vérandas, chambre 9, override écartés", () => {
    const d = decide([reading("c3", 15.1), reading("c5", 18.5), reading("c9", 12.4), reading("ver", 10)], memo(), new Set());
    expect([...d.kept]).toEqual(["c3"]);
    expect(d.newlyKept.map((r) => r.did)).toEqual(["c3"]);
    expect(d.changed).toBe(true);
    expect(decide([reading("c3", 15.1)], memo(), new Set(["c3"])).kept.size).toBe(0);
  });

  it("seuil : 17,9 °C gardée ; 18,0 °C une fois : gardée ; deux fois de suite : libérée", () => {
    expect(decide([reading("c3", 17.9)]).kept.has("c3")).toBe(true);
    const first = decide([reading("c3", 18)], memo({ kept: ["c3"] }));
    expect(first.kept.has("c3")).toBe(true);
    expect(first.memo.high).toEqual({ c3: 1 });
    const second = decide([reading("c3", 18.2)], first.memo);
    expect(second.kept.has("c3")).toBe(false);
    expect(second.newlyReleased.map((r) => r.did)).toEqual(["c3"]);
    expect(second.memo.released).toEqual(["c3"]);
  });

  it("une lecture haute isolée ne libère pas (le compteur repart de zéro)", () => {
    const d = decide([reading("c3", 17.5)], memo({ kept: ["c3"], high: { c3: 1 } }));
    expect(d.kept.has("c3")).toBe(true);
    expect(d.memo.high).toEqual({});
  });

  it("libérée qui redescend : reste en présence", () => {
    const d = decide([reading("c3", 15)], memo({ released: ["c3"] }));
    expect(d.kept.size).toBe(0);
    expect(d.changed).toBe(false);
  });

  it("pièce gardée hors ligne ou lecture aberrante : reste gardée", () => {
    expect(decide([reading("c3", 15, { online: false })], memo({ kept: ["c3"] })).kept.has("c3")).toBe(true);
    expect(decide([reading("c3", 40)], memo({ kept: ["c3"] })).kept.has("c3")).toBe(true);
    expect(decide([reading("c3", null)], memo()).kept.size).toBe(0);
  });

  it("pièce déjà chaude à l'arrivée : en présence, puis libérée au 2e passage chaud", () => {
    const first = decide([reading("c5", 18.5)]);
    expect(first.kept.has("c5")).toBe(false);
    const second = decide([reading("c5", 18.4)], first.memo);
    expect(second.memo.released).toEqual(["c5"]);
    expect(second.newlyReleased).toEqual([]);
  });

  it("mémoire inchangée : pas d'écriture", () => {
    const d = decide([reading("c3", 15)], memo({ kept: ["c3"] }));
    expect(d.changed).toBe(false);
    expect(EMPTY_EVENING_MEMO).toEqual({ kept: [], released: [], high: {} });
  });
});

describe("deviceMode et interrupteur", () => {
  it("confort seulement pour une pièce gardée d'une zone en présence", () => {
    const applied = new Set(["c3"]);
    expect(deviceMode("presence", "c3", applied)).toBe("cft");
    expect(deviceMode("presence", "c5", applied)).toBe("presence");
    expect(deviceMode("eco", "c3", applied)).toBe("eco");
    expect(deviceMode(null, "c3", applied)).toBeNull();
  });

  it("livré en observation", () => {
    expect(EVENING_CFT_MODE).toBe("observe");
  });
});
