/**
 * Mesure du Shelly (lot 1.B, `lib/power-reading.ts`) : validation du corps, fraîcheur, pointe du
 * quart d'heure et hystérésis 43 A / 40 A. Données inventées.
 */
import { describe, expect, it } from "vitest";
import {
  isPowerReading,
  measuredFloorShed,
  measuredRiskReasons,
  parseReading,
  summarizeReadings,
  type PowerReading,
} from "@/lib/power-reading";

const NOW = new Date("2030-01-15T22:17:00Z");
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
const r = (min: number, peakA: number, shed = false): PowerReading => ({ at: ago(min), a: peakA, b: 0, c: 0, peakA, shed });

describe("parseReading", () => {
  it("accepte le corps du Shelly et date la mesure à la réception", () => {
    expect(parseReading({ a: 31.456, b: 12, c: 11.9, peakA: 38.2, shed: false, uptime: 120 }, NOW)).toEqual({
      at: NOW.toISOString(),
      a: 31.46,
      b: 12,
      c: 11.9,
      peakA: 38.2,
      shed: false,
    });
  });

  it("une pointe absente ou sous la valeur instantanée vaut la valeur instantanée", () => {
    expect(parseReading({ a: 20, b: 0, c: 0, shed: true }, NOW)?.peakA).toBe(20);
    expect(parseReading({ a: 20, b: 0, c: 0, peakA: 10, shed: true }, NOW)?.peakA).toBe(20);
  });

  it.each([
    ["pas un objet", "42"],
    ["tableau", [1, 2]],
    ["courant manquant", { a: 1, b: 2, shed: false }],
    ["courant négatif", { a: -1, b: 0, c: 0, shed: false }],
    ["courant absurde", { a: 500, b: 0, c: 0, shed: false }],
    ["chaîne", { a: "30", b: 0, c: 0, shed: false }],
    ["NaN", { a: Number.NaN, b: 0, c: 0, shed: false }],
    ["shed absent", { a: 1, b: 0, c: 0 }],
    ["pointe invalide", { a: 1, b: 0, c: 0, peakA: "x", shed: false }],
  ])("refuse : %s", (_label, body) => {
    expect(parseReading(body, NOW)).toBeNull();
  });
});

describe("isPowerReading", () => {
  it("écarte une entrée abîmée", () => {
    expect(isPowerReading(r(0, 30))).toBe(true);
    expect(isPowerReading({ ...r(0, 30), at: "hier" })).toBe(false);
    expect(isPowerReading({ ...r(0, 30), peakA: null })).toBe(false);
    expect(isPowerReading(null)).toBe(false);
  });
});

describe("summarizeReadings", () => {
  it("rien, ou une dernière mesure de plus de 3 min : null (mode de repli)", () => {
    expect(summarizeReadings([], NOW)).toBeNull();
    expect(summarizeReadings([r(4, 50), r(5, 50)], NOW)).toBeNull();
  });

  it("pointe et délestage sur le seul dernier quart d'heure, dans n'importe quel ordre", () => {
    const s = summarizeReadings([r(20, 60, true), r(1, 30), r(14, 44), r(0, 25)], NOW)!;
    expect(s.last.at).toBe(ago(0));
    expect(s.peakA).toBe(44);
    expect(s.shed).toBe(false);
    expect(s.count).toBe(3);
  });

  it("ignore une mesure datée dans le futur", () => {
    expect(summarizeReadings([{ ...r(0, 50), at: new Date(NOW.getTime() + 60_000).toISOString() }], NOW)).toBeNull();
  });
});

describe("measuredRiskReasons", () => {
  const sum = (peakA: number, shed = false) => summarizeReadings([r(0, peakA, shed)], NOW)!;

  it("entre à 43 A, pas en dessous", () => {
    expect(measuredRiskReasons(sum(42.9), false)).toEqual([]);
    expect(measuredRiskReasons(sum(43), false)).toEqual(["measured"]);
  });

  it("reste jusqu'à 40 A une fois entré (hystérésis)", () => {
    expect(measuredRiskReasons(sum(41), true)).toEqual(["measured"]);
    expect(measuredRiskReasons(sum(39.9), true)).toEqual([]);
  });

  it("300 L délesté par le Shelly : risque, même sous les seuils", () => {
    expect(measuredRiskReasons(sum(20, true), false)).toEqual(["shed"]);
    expect(measuredRiskReasons(sum(46, true), false)).toEqual(["shed", "measured"]);
  });
});

describe("measuredFloorShed (lot 1.2)", () => {
  const sum = (...as: number[]) =>
    summarizeReadings(as.map((a, i) => ({ ...r(i, a), a })), NOW)!;

  it("entre avec deux relevés instantanés à 47 A ou plus, pas un seul", () => {
    expect(sum(47, 30).floorMinutes).toBe(1);
    expect(measuredFloorShed(sum(47, 30), false)).toBe(false);
    expect(measuredFloorShed(sum(47, 48, 30), false)).toBe(true);
  });

  it("déjà en cours : reste tant que la pointe atteint 40 A", () => {
    expect(measuredFloorShed(sum(41), true)).toBe(true);
    expect(measuredFloorShed(sum(39), true)).toBe(false);
  });
});
