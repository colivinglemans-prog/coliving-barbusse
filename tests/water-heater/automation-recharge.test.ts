/**
 * Recharge de l'après-midi dans `water-heater-automation` (`lib/water-heater-planned.ts`) : boost
 * allumé et enregistré, mode et consigne figés, arrêt à 55 °C, et une marche forcée lancée à la
 * main jamais prise pour la nôtre. Et la relance automatique d'un thermo arrêté
 * (`lib/water-heater-kick.ts`). Cozytouch, Redis, réservations et ntfy simulés ; données inventées.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { PlannedBoost } from "@/lib/water-heater-planned";
import type { HeaterKick } from "@/lib/water-heater-kick";

// 15 h 08 à Paris (UTC+1 en hiver).
const AFTERNOON = new Date("2030-01-15T14:08:00Z");

const h = vi.hoisted(() => ({
  status: {} as Record<string, unknown>,
  planned: null as PlannedBoost | null,
  kick: null as HeaterKick | null,
  open: new Set<string>(),
  dead: null as boolean | null,
  idle: null as boolean | null,
  reading: null as Record<string, unknown> | null,
  alerts: [] as Array<{ subject: string; priority: number | undefined }>,
  reported: [] as string[],
  boostSince: null as string | null,
  radiatorsW: 3000 as number | null,
  bookings: [] as Array<Record<string, unknown>>,
  setBoostMode: vi.fn(async (_on: boolean) => {}),
  setDHWMode: vi.fn(async (_m: string) => {}),
  setTargetTemperature: vi.fn(async (_t: number) => {}),
  setAbsenceMode: vi.fn(async (_on: boolean) => {}),
}));

vi.mock("@sejour/socle/lib/cron-auth", () => ({ verifyCronAuth: () => true }));
vi.mock("@/lib/cozytouch", async () => {
  const actual = await vi.importActual<typeof import("@/lib/cozytouch")>("@/lib/cozytouch");
  return {
    ...actual,
    getConnectivity: async () => ({ deviceAvailable: true, gatewayStatus: "OK" }),
    isUnreachable: () => false,
    getWaterHeaterStatus: async () => ({ ...h.status }),
    heaterDead: () => h.dead,
    heaterIdle: () => h.idle,
    setBoostMode: h.setBoostMode,
    setDHWMode: h.setDHWMode,
    setTargetTemperature: h.setTargetTemperature,
    setAbsenceMode: h.setAbsenceMode,
  };
});
vi.mock("@/lib/bookings", async () => {
  const actual = await vi.importActual<typeof import("@/lib/bookings")>("@/lib/bookings");
  return { ...actual, getBookingsAround: async () => h.bookings };
});
vi.mock("@/lib/stay-hours", () => ({ withStayHours: async <T,>(p: Promise<T>) => p }));
vi.mock("@/lib/water-heater-planned-state", () => ({
  readPlannedBoost: async () => h.planned,
  readHeaterKick: async () => h.kick,
  saveHeaterKick: async (k: HeaterKick) => {
    h.kick = k;
    return true;
  },
  savePlannedBoost: async (p: PlannedBoost) => {
    h.planned = p;
    return true;
  },
}));
vi.mock("@/lib/heating-state", () => ({
  freshLoad: (m: unknown) => m,
  readHeatingLoad: async () => (h.radiatorsW === null ? null : { totalW: h.radiatorsW, at: AFTERNOON.toISOString() }),
  recordLoadDay: async () => {},
}));
vi.mock("@/lib/water-heater-log", () => ({
  absenceSince: () => false,
  appendWaterHeaterLog: async () => {},
  claimHourlyLogSlot: async () => false,
  entryOlderThan: () => null,
  logEntry: () => ({}),
  readWaterHeaterLog: async () => [],
  thermoPowerW: () => null,
  resetBoostSince: async () => {},
  targetRaisedWithin: () => false,
  trackBoostSince: async (active: boolean, now: Date) => {
    if (!active) {
      h.boostSince = null;
      return null;
    }
    h.boostSince ??= now.toISOString();
    return h.boostSince;
  },
}));
vi.mock("@/lib/weather", () => ({ getOutdoorTemperature: async () => 10 }));
vi.mock("@/lib/alerts", () => ({
  sendWaterHeaterAlert: async (subject: string, _body: string, priority?: number) => {
    h.alerts.push({ subject, priority });
  },
}));
vi.mock("@/lib/alert-memory", () => ({
  confirmedIds: async () => h.open,
  reportAlerts: async (key: string, findings: Array<{ id: string }>) => {
    h.reported.push(...findings.map((f) => `${key}:${f.id}`));
  },
  reportCronRun: async () => {},
}));
vi.mock("@/lib/vacant-cut-run", () => ({ runVacantCut: async () => null }));
vi.mock("@/lib/heartbeat", () => ({ beat: async () => {} }));
vi.mock("@/lib/power-reading-state", () => ({ readLatestReading: async () => h.reading }));

import { GET } from "@/app/api/cron/water-heater-automation/route";

const run = async () =>
  (await GET(new NextRequest("https://example.test/api/cron/water-heater-automation", { headers: { authorization: "Bearer x" } }))).json();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AFTERNOON);
  h.status = {
    isAvailable: true,
    mode: "manualEcoActive",
    targetTemperature: 60,
    boostActive: false,
    absenceActive: false,
    middleTemperature: 45,
    bottomTemperature: 44,
    isHeating: true,
    heatPumpHours: 1840,
    electricHours: 1342,
    energyConsumption: 3090000,
  };
  h.planned = null;
  h.kick = null;
  h.open = new Set();
  h.dead = null;
  h.idle = null;
  h.reading = null;
  h.alerts = [];
  h.reported = [];
  h.boostSince = null;
  h.radiatorsW = 3000;
  // Séjour en cours, 12 voyageurs.
  h.bookings = [{ arrival: "2030-01-13", departure: "2030-01-18", numAdult: 12, numChild: 0, status: "confirmed" }];
  for (const f of [h.setBoostMode, h.setDHWMode, h.setTargetTemperature, h.setAbsenceMode]) f.mockClear();
});

describe("water-heater-automation — recharge de l'après-midi", () => {
  it("eau à 45 °C à 15 h : boost allumé, recharge enregistrée", async () => {
    const body = await run();
    expect(body.recharge).toBe("start");
    expect(h.setBoostMode).toHaveBeenCalledWith(true);
    expect(h.planned).toMatchObject({ reason: "recharge", stopAtC: 55 });
    expect(h.setDHWMode).not.toHaveBeenCalled();
  });

  it("en cours, consigne remontée différente : mode et consigne figés, boost tenu", async () => {
    await run();
    h.status = { ...h.status, boostActive: true, targetTemperature: 62, middleTemperature: 50 };
    h.setBoostMode.mockClear();
    vi.setSystemTime(new Date(AFTERNOON.getTime() + 15 * 60_000));
    const body = await run();
    expect(body.recharge).toBe("keep");
    expect(h.setTargetTemperature).not.toHaveBeenCalled();
    expect(h.setBoostMode).not.toHaveBeenCalled();
  });

  it("eau à 55 °C : recharge arrêtée, boost coupé, consigne reprise", async () => {
    await run();
    h.status = { ...h.status, boostActive: true, targetTemperature: 62, middleTemperature: 55 };
    vi.setSystemTime(new Date(AFTERNOON.getTime() + 60 * 60_000));
    const body = await run();
    expect(body.recharge).toBe("stop");
    expect(h.planned?.endedAt).toBeDefined();
    expect(h.setBoostMode).toHaveBeenLastCalledWith(false);
    expect(h.setTargetTemperature).toHaveBeenCalledWith(60);
  });

  it("veille d'une arrivée, maison vide, eau à 45 °C à 15 h : préchauffe à 60 °C par la PAC, pas de recharge", async () => {
    h.bookings = [{ arrival: "2030-01-16", departure: "2030-01-18", numAdult: 12, numChild: 0, status: "confirmed" }];
    h.status = { ...h.status, targetTemperature: 50 };
    const body = await run();
    expect(body.guests).toBe(12);
    expect(body.recharge).toBe("none");
    expect(h.setBoostMode).not.toHaveBeenCalled();
    expect(h.setTargetTemperature).toHaveBeenCalledWith(60);
  });

  it("enchaînement : voyageurs présents jusqu'à demain + arrivants de demain, eau à 45 °C : recharge lancée", async () => {
    h.bookings = [
      { arrival: "2030-01-13", departure: "2030-01-16", numAdult: 4, numChild: 0, status: "confirmed" },
      { arrival: "2030-01-16", departure: "2030-01-18", numAdult: 12, numChild: 0, status: "confirmed" },
    ];
    const body = await run();
    expect(body.guests).toBe(16);
    expect(body.recharge).toBe("start");
    expect(h.setBoostMode).toHaveBeenCalledWith(true);
  });

  it("recharge en cours, départ tardif à 16 h, arrivée demain : arrêtée faute de voyageurs présents", async () => {
    h.bookings = [
      { arrival: "2030-01-13", departure: "2030-01-15", departureHour: 16, numAdult: 4, numChild: 0, status: "confirmed" },
      { arrival: "2030-01-16", departure: "2030-01-18", numAdult: 12, numChild: 0, status: "confirmed" },
    ];
    expect((await run()).recharge).toBe("start");
    h.status = { ...h.status, boostActive: true, middleTemperature: 48 };
    vi.setSystemTime(new Date(AFTERNOON.getTime() + 60 * 60_000));
    const body = await run();
    expect(body.guests).toBe(12);
    expect(body.recharge).toBe("stop");
    expect(h.planned).toMatchObject({ reason: "recharge", endReason: "plus de voyageurs" });
    expect(h.setBoostMode).toHaveBeenLastCalledWith(false);
  });

  it("18 h, eau à 35 °C : constat avec voyageurs présents, aucun la veille d'une arrivée maison vide", async () => {
    vi.setSystemTime(new Date("2030-01-15T17:08:00Z"));
    h.status = { ...h.status, middleTemperature: 35, bottomTemperature: 34 };
    await run();
    expect(h.reported).toContain("water-heater-evening:cold-18");

    h.reported = [];
    h.bookings = [{ arrival: "2030-01-16", departure: "2030-01-18", numAdult: 12, numChild: 0, status: "confirmed" }];
    expect((await run()).guests).toBe(12);
    expect(h.reported).not.toContain("water-heater-evening:cold-18");
  });

  it("radiateurs estimés à 7 kW : pas de recharge", async () => {
    h.radiatorsW = 7000;
    const body = await run();
    expect(body.recharge).toBe("none");
    expect(h.setBoostMode).not.toHaveBeenCalled();
  });

  it("marche forcée lancée à la main sur eau froide : gardée, pas de recharge", async () => {
    h.status = { ...h.status, boostActive: true, middleTemperature: 30, bottomTemperature: 29 };
    const body = await run();
    expect(body.manualBoost).toBe(true);
    expect(body.recharge).toBe("none");
    expect(h.planned).toBeNull();
    expect(h.setBoostMode).not.toHaveBeenCalled();
  });

  it("après une recharge, une marche forcée lancée à la main n'est pas prise pour la nôtre", async () => {
    h.planned = {
      reason: "recharge",
      startedAt: "2030-01-15T12:00:00Z",
      until: "2030-01-15T15:00:00Z",
      stopAtC: 55,
      endedAt: "2030-01-15T13:30:00Z",
    };
    h.status = { ...h.status, boostActive: true, middleTemperature: 30, bottomTemperature: 29 };
    const body = await run();
    expect(body.manualBoost).toBe(true);
  });
});

describe("water-heater-automation — relance automatique du thermo", () => {
  // 9 h 08 à Paris : hors de la fenêtre du soir et de la plage de recharge.
  const MORNING = new Date("2030-01-15T08:08:00Z");
  const deadThermo = () => {
    vi.setSystemTime(MORNING);
    h.status = { ...h.status, middleTemperature: 14, bottomTemperature: 13, isHeating: false };
    h.dead = true;
    h.open = new Set(["dead"]);
  };
  const later = (min: number) => vi.setSystemTime(new Date(MORNING.getTime() + min * 60_000));

  it("thermo arrêté confirmé : manualEcoInactive, relance enregistrée, priorité 4", async () => {
    deadThermo();
    await run();
    expect(h.setDHWMode).toHaveBeenCalledWith("manualEcoInactive");
    expect(h.setBoostMode).not.toHaveBeenCalled();
    expect(h.kick).toMatchObject({ step: "mode", energyAtStart: 3090000 });
    expect(h.alerts).toEqual([{ subject: "Ballon arrêté : relance automatique", priority: 4 }]);
  });

  it("constat pas encore confirmé : rien", async () => {
    deadThermo();
    h.open = new Set();
    await run();
    expect(h.setDHWMode).not.toHaveBeenCalled();
    expect(h.kick).toBeNull();
  });

  it("compteur figé au passage suivant : marche forcée de relance, mode laissé tel quel", async () => {
    deadThermo();
    await run();
    h.status = { ...h.status, mode: "manualEcoInactive" };
    h.setDHWMode.mockClear();
    later(15);
    await run();
    expect(h.setBoostMode).toHaveBeenCalledWith(true);
    expect(h.setDHWMode).not.toHaveBeenCalled();
    expect(h.planned).toMatchObject({ reason: "kick", stopAtC: 55 });
    expect(h.kick?.step).toBe("boost");
  });

  it("compteur reparti : retour en Éco, pas de marche forcée", async () => {
    deadThermo();
    await run();
    h.status = { ...h.status, mode: "manualEcoInactive", energyConsumption: 3090200 };
    later(15);
    await run();
    expect(h.setBoostMode).not.toHaveBeenCalled();
    expect(h.setDHWMode).toHaveBeenLastCalledWith("manualEcoActive");
    expect(h.kick).toMatchObject({ step: "done", outcome: "repris" });
  });

  it("toujours figé 30 min après la marche forcée : priorité 5, une seule fois", async () => {
    deadThermo();
    await run();
    later(15);
    await run();
    h.status = { ...h.status, mode: "manualEcoInactive", boostActive: true };
    later(30);
    await run();
    expect(h.kick?.step).toBe("boost");
    later(45);
    await run();
    expect(h.kick).toMatchObject({ step: "done", outcome: "échec" });
    later(60);
    await run();
    expect(h.alerts.map((a) => a.priority)).toEqual([4, 5]);
  });

  it("thermo bloqué confirmé (eau à 44 °C pour 60) : relance, puis marche forcée jusqu'à 55 °C", async () => {
    vi.setSystemTime(MORNING);
    h.status = { ...h.status, middleTemperature: 44, bottomTemperature: 30, isHeating: false };
    h.idle = true;
    h.open = new Set(["idle"]);
    await run();
    expect(h.setDHWMode).toHaveBeenCalledWith("manualEcoInactive");
    expect(h.kick).toMatchObject({ step: "mode" });
    h.status = { ...h.status, mode: "manualEcoInactive" };
    later(15);
    await run();
    // 44 °C sous 55 °C : la marche forcée n'est pas arrêtée aussitôt (elle l'était à 40 °C).
    expect(h.planned).toMatchObject({ reason: "kick", stopAtC: 55 });
    expect(h.planned?.endedAt).toBeUndefined();
    expect(h.setBoostMode).toHaveBeenCalledWith(true);
  });

  it("recharge de l'après-midi en cours : arrêtée, la relance passe en manualEcoInactive", async () => {
    // 15 h 08 : la recharge tourne (eau à 45 °C), puis le thermo bloqué est confirmé.
    h.status = { ...h.status, middleTemperature: 45, bottomTemperature: 30, isHeating: false };
    await run();
    expect(h.planned).toMatchObject({ reason: "recharge" });
    h.status = { ...h.status, boostActive: true };
    h.idle = true;
    h.open = new Set(["idle"]);
    h.setDHWMode.mockClear();
    h.setBoostMode.mockClear();
    vi.setSystemTime(new Date(AFTERNOON.getTime() + 15 * 60_000));
    await run();
    expect(h.planned).toMatchObject({ reason: "recharge", endReason: "relance du thermo" });
    expect(h.setDHWMode).toHaveBeenCalledWith("manualEcoInactive");
    expect(h.setBoostMode).toHaveBeenCalledWith(false);
    expect(h.alerts.at(-1)).toEqual({ subject: "Ballon bloqué : relance automatique", priority: 4 });
  });

  it("radiateurs à 7 kW au pas de la marche forcée : relance interrompue, pas d'appoint", async () => {
    deadThermo();
    await run();
    h.status = { ...h.status, mode: "manualEcoInactive" };
    h.radiatorsW = 7000;
    later(15);
    await run();
    expect(h.setBoostMode).not.toHaveBeenCalled();
    expect(h.kick).toMatchObject({ step: "done", outcome: "interrompu" });
    expect(h.planned).toBeNull();
  });

  it("maison à 42 A pendant la marche forcée : arrêtée, relance interrompue (pas d'échec)", async () => {
    deadThermo();
    await run();
    later(15);
    await run();
    expect(h.planned).toMatchObject({ reason: "kick" });
    h.status = { ...h.status, mode: "manualEcoInactive", boostActive: true };
    later(30);
    h.reading = { at: new Date(MORNING.getTime() + 29 * 60_000).toISOString(), a: 42, b: 0, c: 0, peakA: 42, shed: false };
    await run();
    expect(h.planned).toMatchObject({ reason: "kick", endReason: "maison à 42 A" });
    expect(h.kick).toMatchObject({ step: "done", outcome: "interrompu" });
    expect(h.setBoostMode).toHaveBeenLastCalledWith(false);
    expect(h.alerts.map((a) => a.priority)).toEqual([4]);
  });

  it("maison à 36 A : départ retenu (place pour l'appoint), raison dans la réponse", async () => {
    deadThermo();
    h.reading = { at: MORNING.toISOString(), a: 36, b: 0, c: 0, peakA: 36, shed: false };
    const body = await run();
    expect(h.kick).toBeNull();
    expect(body.kickHeldBy).toBe("maison à 36 A");
  });

  it("interrompue puis nouvel essai 1 h après : une seule notification", async () => {
    deadThermo();
    await run();
    h.status = { ...h.status, mode: "manualEcoInactive" };
    h.radiatorsW = 7000;
    later(15);
    await run();
    expect(h.kick).toMatchObject({ outcome: "interrompu" });
    h.status = { ...h.status, mode: "manualEcoActive" };
    h.radiatorsW = 3000;
    later(30);
    await run();
    expect(h.kick).toMatchObject({ outcome: "interrompu" });
    later(76);
    await run();
    expect(h.kick).toMatchObject({ step: "mode" });
    expect(h.alerts.map((a) => a.priority)).toEqual([4]);
  });

  it("15 h, relance interrompue par le Shelly, eau sous 50 °C : pas de recharge, boost coupé", async () => {
    h.status = { ...h.status, middleTemperature: 35, bottomTemperature: 30, isHeating: false };
    h.idle = true;
    h.open = new Set(["idle"]);
    await run();
    expect(h.kick).toMatchObject({ step: "mode" });
    h.status = { ...h.status, mode: "manualEcoInactive" };
    vi.setSystemTime(new Date(AFTERNOON.getTime() + 15 * 60_000));
    await run();
    expect(h.planned).toMatchObject({ reason: "kick" });
    h.status = { ...h.status, boostActive: true };
    h.reading = { at: new Date(AFTERNOON.getTime() + 30 * 60_000).toISOString(), a: 44, b: 0, c: 0, peakA: 44, shed: false };
    vi.setSystemTime(new Date(AFTERNOON.getTime() + 30 * 60_000));
    h.setBoostMode.mockClear();
    await run();
    expect(h.kick).toMatchObject({ outcome: "interrompu" });
    expect(h.planned).toMatchObject({ reason: "kick", endReason: "maison à 44 A" });
    expect(h.setBoostMode).toHaveBeenCalledWith(false);
  });

  it("mesure du Shelly vieille de plus de 3 min : ignorée", async () => {
    deadThermo();
    h.reading = { at: new Date(MORNING.getTime() - 10 * 60_000).toISOString(), a: 50, b: 0, c: 0, peakA: 50, shed: false };
    await run();
    expect(h.kick).toMatchObject({ step: "mode" });
  });

  it("radiateurs à 7 kW : pas de départ de relance", async () => {
    deadThermo();
    h.radiatorsW = 7000;
    await run();
    expect(h.kick).toBeNull();
  });

  it("thermo bloqué à null avec l'alerte ouverte, ou marche forcée à la main : pas de relance", async () => {
    vi.setSystemTime(MORNING);
    h.idle = null;
    h.open = new Set(["idle"]);
    await run();
    expect(h.kick).toBeNull();
    h.idle = true;
    h.status = { ...h.status, middleTemperature: 35, bottomTemperature: 30, boostActive: true };
    await run();
    expect(h.kick).toBeNull();
  });

  it("thermo bloqué pas encore confirmé, ou sans voyageurs : pas de relance", async () => {
    vi.setSystemTime(MORNING);
    h.idle = true;
    await run();
    expect(h.kick).toBeNull();
    h.open = new Set(["idle"]);
    h.bookings = [];
    await run();
    expect(h.kick).toBeNull();
    expect(h.setDHWMode).not.toHaveBeenCalledWith("manualEcoInactive");
  });

  it("dans la fenêtre du soir : pas de relance", async () => {
    deadThermo();
    vi.setSystemTime(new Date("2030-01-15T22:08:00Z")); // 23 h 08 à Paris
    await run();
    expect(h.kick).toBeNull();
    expect(h.setDHWMode).not.toHaveBeenCalled();
  });
});
