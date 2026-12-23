/**
 * Relance automatique du thermo (`lib/water-heater-kick.ts`, lot 1.3) : quand elle part, ses trois
 * pas, et une seule relance par épisode. Données inventées.
 */
import { describe, expect, it } from "vitest";
import { KICK, kickDecision, kickInProgress, kickLoadStop, type HeaterKick } from "@/lib/water-heater-kick";

const NOW = new Date("2030-01-15T08:08:00Z"); // 9 h 08 à Paris
const NINE = 9 * 60 + 8;
const E = 3_000_000;

const base = { current: null, deadConfirmed: true, idleConfirmed: false, target: 60, guests: 12, minuteOfDay: NINE, energy: E, now: NOW };
const mode: HeaterKick = { startedAt: NOW.toISOString(), step: "mode", energyAtStart: E };
const later = (min: number) => new Date(NOW.getTime() + min * 60_000);

describe("kickDecision — départ", () => {
  it("thermo arrêté confirmé, voyageurs, 9 h : relance", () => {
    expect(kickDecision(base)).toEqual({ action: "start", kick: mode });
  });

  it("pas confirmé, sans voyageurs, ou compteur inconnu : rien", () => {
    expect(kickDecision({ ...base, deadConfirmed: false }).action).toBe("none");
    expect(kickDecision({ ...base, guests: 0 }).action).toBe("none");
    expect(kickDecision({ ...base, energy: undefined }).action).toBe("none");
  });

  it("fenêtre du soir (21 h 23 - 1 h 23) : rien ; 1 h 23 et 4 h : relance", () => {
    expect(kickDecision({ ...base, minuteOfDay: 21 * 60 + 23 }).action).toBe("none");
    expect(kickDecision({ ...base, minuteOfDay: 0 }).action).toBe("none");
    expect(kickDecision({ ...base, minuteOfDay: 60 + 23 }).action).toBe("start");
    expect(kickDecision({ ...base, minuteOfDay: 4 * 60 }).action).toBe("start");
  });

  it("thermo bloqué seul : relance ; rien après un échec ; 12 h entre deux relances", () => {
    const idle = { ...base, deadConfirmed: false, idleConfirmed: true };
    expect(kickDecision(idle).action).toBe("start");
    const old = new Date(NOW.getTime() - 13 * 3_600_000).toISOString();
    const failed: HeaterKick = { ...mode, startedAt: old, step: "done", outcome: "échec" };
    const recovered: HeaterKick = { ...mode, startedAt: old, step: "done", outcome: "repris" };
    expect(kickDecision({ ...idle, current: failed }).action).toBe("none");
    expect(kickDecision({ ...base, current: failed }).action).toBe("none");
    expect(kickDecision({ ...idle, current: recovered }).action).toBe("start");
    const recent: HeaterKick = { ...mode, startedAt: new Date(NOW.getTime() - 3 * 3_600_000).toISOString(), step: "done", outcome: "repris" };
    expect(kickDecision({ ...idle, current: recent }).action).toBe("none");
    expect(kickDecision({ ...idle, current: recent, now: later(9 * 60 + 1) }).action).toBe("start");
  });

  it("eau sous 30 °C (dead) : relance sans attendre les 12 h", () => {
    const recent: HeaterKick = { ...mode, startedAt: new Date(NOW.getTime() - 3 * 3_600_000).toISOString(), step: "done", outcome: "repris" };
    expect(kickDecision({ ...base, current: recent }).action).toBe("start");
  });

  it("dans l'heure avant la fenêtre du soir : pas de départ (20 h 23 oui, 20 h 24 et 21 h 08 non)", () => {
    expect(kickDecision({ ...base, minuteOfDay: 20 * 60 + 23 }).action).toBe("start");
    expect(kickDecision({ ...base, minuteOfDay: 20 * 60 + 24 }).action).toBe("none");
    expect(kickDecision({ ...base, minuteOfDay: 21 * 60 + 8 }).action).toBe("none");
  });

  it("pas « mode » tombé dans la fenêtre du soir : relance interrompue, sans marche forcée", () => {
    const d = kickDecision({ ...base, current: mode, minuteOfDay: 21 * 60 + 23, now: later(15) });
    expect(d).toMatchObject({ action: "interrupted", kick: { step: "done", outcome: "interrompu" } });
  });
});

describe("kickLoadStop — garde de charge de la marche forcée", () => {
  it("radiateurs au-delà de 6 kW ; maison au-delà de 32 A pour démarrer, 40 A une fois lancée ; inconnu : rien", () => {
    expect(kickLoadStop(6000, 32, "start")).toBeNull();
    expect(kickLoadStop(6001, null, "run")).toBe("radiateurs à 6001 W");
    expect(kickLoadStop(null, 36, "start")).toBe("maison à 36 A");
    expect(kickLoadStop(null, 36, "run")).toBeNull();
    expect(kickLoadStop(null, 40.5, "run")).toBe("maison à 40.5 A");
    expect(kickLoadStop(null, null, "start")).toBeNull();
  });

  it("relance interrompue : nouvel essai 1 h après, thermo arrêté comme bloqué", () => {
    const at = (min: number) => new Date(NOW.getTime() + min * 60_000).toISOString();
    const cut: HeaterKick = { ...mode, startedAt: at(-50), step: "done", outcome: "interrompu", endedAt: at(-30) };
    expect(kickDecision({ ...base, current: cut }).action).toBe("none");
    expect(kickDecision({ ...base, deadConfirmed: false, idleConfirmed: true, current: cut }).action).toBe("none");
    expect(kickDecision({ ...base, current: cut, now: later(31) }).action).toBe("start");
    expect(kickDecision({ ...base, deadConfirmed: false, idleConfirmed: true, current: cut, now: later(31) }).action).toBe("start");
  });
});

describe("kickDecision — suite", () => {
  it("compteur reparti après le passage en manualEcoInactive : reprise", () => {
    const d = kickDecision({ ...base, current: mode, energy: E + 150, now: later(15) });
    expect(d).toMatchObject({ action: "recovered", kick: { step: "done", outcome: "repris" } });
  });

  it("compteur figé (tolérance comprise) : marche forcée jusqu'à la consigne − 5 °C, 3 h au plus", () => {
    const d = kickDecision({ ...base, current: mode, energy: E + KICK.energyToleranceWh, now: later(15) });
    expect(d.action).toBe("boost");
    if (d.action !== "boost") return;
    expect(d.boost).toMatchObject({ reason: "kick", stopAtC: 55 });
    const d50 = kickDecision({ ...base, target: 50, current: mode, now: later(15) });
    expect(d50.action === "boost" && d50.boost.stopAtC).toBe(45);
    expect(Date.parse(d.boost.until) - later(15).getTime()).toBe(KICK.boostMaxMs);
    expect(d.kick.step).toBe("boost");
  });

  it("marche forcée lancée à 19 h 30 : échéance au début de la fenêtre du soir", () => {
    const at = later(10 * 60 + 22); // 19 h 30 à Paris
    const d = kickDecision({ ...base, current: mode, minuteOfDay: 19 * 60 + 30, now: at });
    expect(d.action).toBe("boost");
    if (d.action !== "boost") return;
    expect(Date.parse(d.boost.until) - at.getTime()).toBe(113 * 60_000);
  });

  it("après la marche forcée : attente 30 min, puis échec ; reprise dès que le compteur avance", () => {
    const boost: HeaterKick = { ...mode, step: "boost", boostAt: later(15).toISOString() };
    expect(kickDecision({ ...base, current: boost, now: later(30) }).action).toBe("wait");
    expect(kickDecision({ ...base, current: boost, now: later(45) })).toMatchObject({
      action: "failed",
      kick: { step: "done", outcome: "échec" },
    });
    expect(kickDecision({ ...base, current: boost, energy: E + 400, now: later(30) }).action).toBe("recovered");
  });

  it("kickInProgress : vrai pendant les pas mode et marche forcée seulement", () => {
    expect(kickInProgress(null)).toBe(false);
    expect(kickInProgress(mode)).toBe(true);
    expect(kickInProgress({ ...mode, step: "boost" })).toBe(true);
    expect(kickInProgress({ ...mode, step: "done", outcome: "repris" })).toBe(false);
  });
});
