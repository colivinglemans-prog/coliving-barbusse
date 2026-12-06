import { describe, expect, it } from "vitest";
import { waterHeaterIssues, type HealthStatus } from "@/lib/water-heater-health";

const GROUP = 14;

/** Ballon conforme hors pic : Éco 55 °C, pas d'Absence, bien chaud. */
function eco(over: Partial<HealthStatus> = {}): HealthStatus {
  return {
    isAvailable: true,
    mode: "manualEcoActive",
    targetTemperature: 55,
    boostActive: false,
    absenceActive: false,
    middleTemperature: 52,
    bottomTemperature: 48,
    ...over,
  };
}

/** Règles de 9 kVA (Absence au pic) par défaut : c'est là qu'elles ont le plus à vérifier. */
const ids = (s: HealthStatus, hour = 12, minute = 0, guests = GROUP, opts = { peakAbsence: true, manualBoost: false }) =>
  waterHeaterIssues(guests, hour, minute, s, opts).map((i) => i.id);

describe("waterHeaterIssues", () => {
  it("conforme hors pic, et en Absence au pic : rien", () => {
    expect(ids(eco())).toEqual([]);
    expect(ids(eco({ absenceActive: true }), 19)).toEqual([]);
  });

  it("hors ligne : rien ici, l'automation porte l'alerte « thermo injoignable »", () => {
    expect(ids(eco({ isAvailable: false }))).toEqual([]);
  });

  it("pic sans Absence : signalé ; Absence restée hors pic : signalée", () => {
    expect(ids(eco(), 19)).toEqual(["absence-missing"]);
    expect(ids(eco({ absenceActive: true }), 12)).toEqual(["absence-stuck"]);
  });

  it("maison vide au pic : pas d'Absence attendue", () => {
    expect(ids(eco({ targetTemperature: 50 }), 19, 0, 0)).toEqual([]);
  });

  it("boost, mode ou consigne divergents : signalés", () => {
    expect(ids(eco({ boostActive: true }))).toEqual(["boost-on"]);
    expect(ids(eco({ mode: "manualEcoInactive" }))).toEqual(["mode"]);
    expect(ids(eco({ targetTemperature: 60 }))).toEqual(["target"]);
  });

  it("sonde du milieu absente : signalée", () => {
    expect(ids(eco({ middleTemperature: 0 }))).toEqual(["middle-missing"]);
  });

  it("12 kVA : plus d'Absence attendue au pic, une Absence posée est signalée", () => {
    const at12 = { peakAbsence: false, manualBoost: false };
    expect(ids(eco(), 19, 0, GROUP, at12)).toEqual([]);
    expect(ids(eco({ absenceActive: true }), 19, 0, GROUP, at12)).toEqual(["absence-stuck"]);
  });

  it("marche forcée lancée à la main et gardée : ni boost ni mode signalés", () => {
    const kept = { peakAbsence: false, manualBoost: true };
    expect(ids(eco({ boostActive: true, mode: "manualEcoInactive", middleTemperature: 13 }), 9, 0, GROUP, kept)).toEqual([]);
  });
});
