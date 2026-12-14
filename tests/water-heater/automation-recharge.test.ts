/**
 * Recharge de l'après-midi dans `water-heater-automation` (`lib/water-heater-planned.ts`) : boost
 * allumé et enregistré, mode et consigne figés, arrêt à 55 °C, et une marche forcée lancée à la
 * main jamais prise pour la nôtre. Cozytouch, Redis, réservations et ntfy simulés ; données
 * inventées.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { PlannedBoost } from "@/lib/water-heater-planned";

// 15 h 08 à Paris (UTC+1 en hiver).
const AFTERNOON = new Date("2030-01-15T14:08:00Z");

const h = vi.hoisted(() => ({
  status: {} as Record<string, unknown>,
  planned: null as PlannedBoost | null,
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
vi.mock("@/lib/alerts", () => ({ sendWaterHeaterAlert: async () => {} }));
vi.mock("@/lib/alert-memory", () => ({
  confirmedIds: async () => new Set<string>(),
  reportAlerts: async () => {},
  reportCronRun: async () => {},
}));
vi.mock("@/lib/heartbeat", () => ({ beat: async () => {} }));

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
