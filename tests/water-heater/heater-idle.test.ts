/**
 * Thermo bloqué (23/12/2026) : `heaterIdle` (`lib/cozytouch.ts`), son constat `idle`
 * (`lib/water-heater-heating.ts`) et l'arrivée dans les 48 h (`lib/bookings.ts`). Relevés réels du
 * journal du thermo le 22/12 (tableau coupé pour poser le Shelly, maison vide) : compteur figé à
 * 3 102 453 Wh, sonde du milieu à 39 °C à 20 h 23 puis 38 °C à 22 h 23, consigne de 50 °C.
 */
import { describe, expect, it } from "vitest";
import { HEATER_IDLE, heaterIdle } from "@/lib/cozytouch";
import { heatingFindings } from "@/lib/water-heater-heating";
import { arrivalWithinHours, nextDay } from "@/lib/bookings";

const E = 3_102_453;
const NOW = new Date("2026-12-22T21:23:00Z"); // 22 h 23 à Paris
const TWO_H_AGO = "2026-12-22T19:23:00Z";
const stuck = { energyConsumption: E, middleTemperature: 38, targetTemperature: 50, absenceActive: false };
const before = { at: TWO_H_AGO, energy: E, middle: 39, target: 50 };

describe("heaterIdle — thermo bloqué", () => {
  it("22/12 : compteur figé 2 h, eau du milieu à 39 puis 38 °C pour 50 °C → bloqué", () => {
    expect(heaterIdle(stuck, before, NOW, false)).toBe(true);
  });

  it("le compteur avance (tolérance de 10 Wh/h dépassée) → non", () => {
    expect(heaterIdle({ ...stuck, energyConsumption: E + 21 }, before, NOW, false)).toBe(false);
    expect(heaterIdle({ ...stuck, energyConsumption: E + 20 }, before, NOW, false)).toBe(true);
  });

  it("eau à moins de 10 °C sous la consigne, avant ou maintenant → on ne sait pas", () => {
    // 18 h 23 → 20 h 23 le 22/12 : 44 puis 39 °C, pas encore 10 °C sous la consigne il y a 2 h.
    expect(heaterIdle({ ...stuck, middleTemperature: 39 }, { ...before, middle: 44 }, NOW, false)).toBeNull();
    expect(heaterIdle(stuck, { ...before, middle: 40 }, NOW, false)).toBeNull();
    expect(heaterIdle({ ...stuck, middleTemperature: 40 }, before, NOW, false)).toBeNull();
  });

  it("consigne de l'époque : 48 °C pour 60 il y a 2 h, mais consigne de 50 alors → on ne sait pas", () => {
    // Le 14/12 (essai à 60 °C) : la consigne a changé en cours de route.
    const now60 = { ...stuck, middleTemperature: 48, targetTemperature: 60 };
    expect(heaterIdle(now60, { ...before, middle: 48, target: 50 }, NOW, false)).toBeNull();
    expect(heaterIdle(now60, { ...before, middle: 48, target: 60 }, NOW, false)).toBe(true);
    // Consigne absente du vieux relevé : celle d'aujourd'hui.
    expect(heaterIdle(now60, { at: TWO_H_AGO, energy: E, middle: 48 }, NOW, false)).toBe(true);
  });

  it("jamais sur la sonde du bas seule : milieu absent ou aberrant → on ne sait pas", () => {
    expect(heaterIdle({ ...stuck, middleTemperature: 0 }, before, NOW, false)).toBeNull();
    expect(heaterIdle(stuck, { ...before, middle: undefined }, NOW, false)).toBeNull();
  });

  it("Absence en cours ou depuis le vieux relevé → on ne sait pas", () => {
    expect(heaterIdle({ ...stuck, absenceActive: true }, before, NOW, false)).toBeNull();
    expect(heaterIdle(stuck, before, NOW, true)).toBeNull();
  });

  it("relevé de moins de 2 h, compteur absent ou journal vide → on ne sait pas", () => {
    const recent = new Date(Date.parse(TWO_H_AGO) + HEATER_IDLE.afterMs - 60_000);
    expect(heaterIdle(stuck, before, recent, false)).toBeNull();
    expect(heaterIdle({ ...stuck, energyConsumption: undefined }, before, NOW, false)).toBeNull();
    expect(heaterIdle(stuck, { ...before, energy: undefined }, NOW, false)).toBeNull();
    expect(heaterIdle(stuck, null, NOW, false)).toBeNull();
  });
});

describe("constat « thermo bloqué »", () => {
  const base = { dead: null, stalled: null, open: new Set<string>(), water: 41, target: 50 };

  it("gravité : 4 avec voyageurs ou arrivée dans les 48 h, 3 maison vide, jamais 5", () => {
    expect(heatingFindings({ ...base, idle: true, guests: 12 })).toMatchObject([{ id: "idle", priority: 4 }]);
    expect(heatingFindings({ ...base, idle: true, guests: 0, arrivalSoon: true })).toMatchObject([{ id: "idle", priority: 4 }]);
    expect(heatingFindings({ ...base, idle: true, guests: 0 })).toMatchObject([{ id: "idle", priority: 3 }]);
  });

  it("pas en plus de « thermo arrêté »", () => {
    const f = heatingFindings({ ...base, dead: true, idle: true, guests: 12 });
    expect(f.map((x) => x.id)).toEqual(["dead"]);
  });

  it("on ne sait pas : reconduit s'il est ouvert, omis sinon ; compteur qui avance : omis", () => {
    expect(heatingFindings({ ...base, idle: null, guests: 0, open: new Set(["idle"]) }).map((x) => x.id)).toEqual(["idle"]);
    expect(heatingFindings({ ...base, idle: null, guests: 0 })).toEqual([]);
    expect(heatingFindings({ ...base, idle: false, guests: 0, open: new Set(["idle"]) })).toEqual([]);
  });

  it("le message parle de coupure et du 300 L, sans nom de voyageur", () => {
    const [f] = heatingFindings({ ...base, idle: true, guests: 0 });
    expect(f.line).toContain("coupure de courant");
    expect(f.line).toContain("300 L");
    expect(f.line).toContain("maison vide");
  });
});

describe("arrivée dans les 48 h", () => {
  const now = new Date("2026-12-22T17:23:00Z"); // 18 h 23 à Paris
  const stay = (arrival: string, extra: Record<string, unknown> = {}) => ({ arrival, status: "confirmed", ...extra });

  it("arrivée le 24 à 17 h (47 h) : oui ; le 25 à 17 h (71 h) : non", () => {
    expect(arrivalWithinHours([stay("2026-12-24")], now, 48)).toBe(true);
    expect(arrivalWithinHours([stay("2026-12-25")], now, 48)).toBe(false);
  });

  it("heure convenue prise en compte ; séjour déjà commencé, annulé ou demande : non", () => {
    expect(arrivalWithinHours([stay("2026-12-24", { arrivalHour: 19 })], now, 48)).toBe(false);
    expect(arrivalWithinHours([stay("2026-12-20")], now, 48)).toBe(false);
    expect(arrivalWithinHours([stay("2026-12-23", { status: "cancelled" })], now, 48)).toBe(false);
    expect(arrivalWithinHours([stay("2026-12-23", { status: "request" })], now, 48)).toBe(false);
  });

  it("nextDay : fin de mois et d'année", () => {
    expect(nextDay("2026-12-23")).toBe("2026-12-24");
    expect(nextDay("2026-12-31")).toBe("2027-01-01");
    expect(nextDay("2027-02-28")).toBe("2027-03-01");
  });
});
