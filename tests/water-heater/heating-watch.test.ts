import { describe, expect, it } from "vitest";
import {
  getExpectedSettings,
  heatPumpStalled,
  heaterDead,
  keepManualBoost,
  waterTemperature,
} from "@/lib/cozytouch";
import { PEAK_ABSENCE, SUBSCRIBED_KVA } from "@/lib/electrical-budget";
import { dailyHeatingHours, thermoPowerW, type WaterHeaterLogEntry } from "@/lib/water-heater-log";

describe("12 kVA : plus d'Absence aux heures de pic", () => {
  it("abonnement de 12 kVA en vigueur : pas d'Absence aux pics", () => {
    expect(SUBSCRIBED_KVA).toBe(12);
    expect(PEAK_ABSENCE).toBe(false);
  });

  it("à 12 kVA, voyageurs présents à 19 h : Éco 55 °C sans Absence", () => {
    expect(getExpectedSettings(16, 19, 0, false)).toMatchObject({
      mode: "manualEcoActive",
      targetTemperature: 55,
      absence: false,
      peak: true,
    });
  });
});

// Relevés réels du 5/12/2026 (journal du thermo) : panne complète à partir de 13 h 23 (Paris).
const panne = {
  energyConsumption: 3019262,
  middleTemperature: 15,
  bottomTemperature: 13.7,
};

describe("thermo complètement arrêté (heaterDead)", () => {
  const now = new Date("2026-12-05T13:23:00Z"); // 14 h 23 à Paris

  it("5/12 : compteur d'énergie figé depuis 1 h, eau à 15 °C → arrêté", () => {
    expect(heaterDead(panne, { at: "2026-12-05T12:23:00Z", energy: 3019262 }, now)).toBe(true);
  });

  it("compteur qui avance → non (seul signe de reprise) ; eau chaude compteur figé → on ne sait pas", () => {
    expect(heaterDead(panne, { at: "2026-12-05T12:23:00Z", energy: 3018969 }, now)).toBe(false);
    expect(heaterDead({ ...panne, middleTemperature: 52 }, { at: "2026-12-05T12:23:00Z", energy: 3019262 }, now)).toBeNull();
  });

  it("mesure trop récente, compteur absent, journal illisible ou sondes aberrantes → on ne sait pas", () => {
    const earlier = { at: "2026-12-05T12:23:00Z", energy: 3019262 };
    expect(heaterDead(panne, { at: "2026-12-05T12:50:00Z", energy: 3019262 }, now)).toBeNull();
    expect(heaterDead({ ...panne, energyConsumption: undefined }, earlier, now)).toBeNull();
    expect(heaterDead(panne, null, now)).toBeNull();
    expect(heaterDead({ ...panne, middleTemperature: 0, bottomTemperature: 0 }, earlier, now)).toBeNull();
  });

  it("sonde du milieu aberrante : on lit celle du bas", () => {
    expect(waterTemperature({ middleTemperature: 0, bottomTemperature: 13 })).toBe(13);
    expect(waterTemperature({ middleTemperature: 0, bottomTemperature: 0 })).toBeUndefined();
  });
});

describe("PAC à l'arrêt à 12 kVA : l'Absence n'excuse plus rien", () => {
  const now = new Date("2026-12-05T20:00:00Z");
  const s = { heatPumpHours: 1799, middleTemperature: 12, bottomTemperature: 12.4, targetTemperature: 55, absenceActive: true };

  it("5/12 au soir, Absence posée au pic : la panne reste signalée (plus de faux retour à la normale)", () => {
    expect(heatPumpStalled(s, { at: "2026-12-05T17:00:00Z", heatPumpHours: 1799, middle: 12, bottom: 12.4, target: 55 }, now, true, false)).toBe(true);
  });

  it("PAC morte, eau remontée par l'appoint : toujours à l'arrêt (au moins 2 h d'appoint)", () => {
    const hot = { ...s, middleTemperature: 55, absenceActive: false, electricHours: 1322 };
    expect(heatPumpStalled(hot, { at: "2026-12-05T17:00:00Z", heatPumpHours: 1799, electricHours: 1319 }, now, false, false)).toBe(true);
    expect(heatPumpStalled(hot, { at: "2026-12-05T17:00:00Z", heatPumpHours: 1799, electricHours: 1321 }, now, false, false)).toBeNull();
    expect(heatPumpStalled(hot, { at: "2026-12-05T17:00:00Z", heatPumpHours: 1799, electricHours: 1322 }, now, false, false)).toBeNull();
    expect(heatPumpStalled(hot, { at: "2026-12-05T17:00:00Z", heatPumpHours: 1798, electricHours: 1319 }, now, false, false)).toBe(false);
  });

  it("à 9 kVA, l'Absence suspend la détection (on ne sait pas : rien ne se ferme)", () => {
    expect(heatPumpStalled(s, { at: "2026-12-05T17:00:00Z", heatPumpHours: 1799 }, now, true, true)).toBeNull();
  });
});

describe("marche forcée lancée à la main (keepManualBoost)", () => {
  const now = new Date("2026-12-06T08:08:00Z");
  const cold = { boostActive: true, middleTemperature: 13, bottomTemperature: 14 };

  it("6/12 à 8 h 53 : eau à 13 °C, boost vu il y a 15 min → gardé", () => {
    expect(keepManualBoost(cold, "2026-12-06T07:53:00Z", now)).toBe(true);
  });

  it("au-delà de 3 h, eau remontée à 40 °C, boost inconnu ou éteint → coupé", () => {
    expect(keepManualBoost(cold, "2026-12-06T05:00:00Z", now)).toBe(false);
    expect(keepManualBoost({ ...cold, middleTemperature: 40 }, "2026-12-06T07:53:00Z", now)).toBe(false);
    expect(keepManualBoost(cold, null, now)).toBe(false);
    expect(keepManualBoost({ ...cold, boostActive: false }, "2026-12-06T07:53:00Z", now)).toBe(false);
  });
});

describe("heures de PAC et d'appoint par jour", () => {
  const e = (at: string, hp: number, eh: number, guests = 16) =>
    ({ at, heatPumpHours: hp, electricHours: eh, guests }) as WaterHeaterLogEntry;

  it("écart entre la première entrée du jour et celle du lendemain, plus récent en tête", () => {
    // Plus récente en tête, comme le journal Redis.
    const log = [
      e("2026-12-06T17:38:00Z", 1803, 1321, 0),
      e("2026-12-06T08:23:00Z", 1799, 1313),
      e("2026-12-05T23:23:00Z", 1799, 1313),
      e("2026-12-04T23:23:00Z", 1793, 1312),
      e("2026-12-04T10:00:00Z", 1790, 1310), // jour le plus ancien, peut-être tronqué : écarté
    ];
    // 12-05 (Paris) : une entrée, comparée à la première du 12-06 ; 12-06 : première → dernière.
    expect(dailyHeatingHours(log, 14)).toEqual([
      { date: "2026-12-06", heatPumpHours: 4, electricHours: 8, maxGuests: 16 },
      { date: "2026-12-05", heatPumpHours: 6, electricHours: 1, maxGuests: 16 },
    ]);
    expect(dailyHeatingHours(log, 1)).toHaveLength(1);
  });
});

describe("puissance du thermo d'après son compteur d'énergie", () => {
  const now = new Date("2026-12-06T09:23:00Z");
  it("6/12 : 972 Wh en une heure → 972 W", () => {
    expect(thermoPowerW({ at: "2026-12-06T08:23:00Z", energy: 3019367 }, 3020339, now)).toBe(972);
  });
  it("moins de 10 min, ou compteur absent → inconnu", () => {
    expect(thermoPowerW({ at: "2026-12-06T09:20:00Z", energy: 3020300 }, 3020339, now)).toBeNull();
    expect(thermoPowerW(undefined, 3020339, now)).toBeNull();
    expect(thermoPowerW({ at: "2026-12-06T08:23:00Z" }, 3020339, now)).toBeNull();
  });
});

describe("heures par jour : un jour manquant ne se reporte pas sur la veille", () => {
  it("trou de deux jours dans le journal", () => {
    const e = (at: string, hp: number, eh: number) => ({ at, heatPumpHours: hp, electricHours: eh, guests: 0 }) as WaterHeaterLogEntry;
    const log = [
      e("2026-12-06T10:00:00Z", 1810, 1320),
      e("2026-12-03T10:00:00Z", 1800, 1310),
      e("2026-12-03T08:00:00Z", 1799, 1310),
      e("2026-12-02T10:00:00Z", 1790, 1300),
    ];
    const days = dailyHeatingHours(log, 14);
    expect(days.find((d) => d.date === "2026-12-03")).toMatchObject({ heatPumpHours: 1, electricHours: 0 });
  });
});
