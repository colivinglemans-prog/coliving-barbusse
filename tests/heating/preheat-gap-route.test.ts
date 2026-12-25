/**
 * Préchauffe selon l'écart dans `heating-automation` (25/12/2026) : vraie règle
 * (`lib/heating-schedule.ts`, `lib/heating-preheat.ts`), mode forcé à `active` ou `observe` ;
 * Heatzy, Redis, réservations et ntfy simulés ; données inventées, températures du 25/12.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// 25/12/2030 (hiver, UTC+1) : arrivée à 17 h.
const at = (hhmm: string) => new Date(`2030-12-25T${String(Number(hhmm.slice(0, 2)) - 1).padStart(2, "0")}:${hhmm.slice(3)}:00Z`);

const h = vi.hoisted(() => ({
  mode: "active" as "active" | "observe",
  temps: {} as Record<string, number>,
  modes: {} as Record<string, string>,
  memo: {} as Record<string, unknown> | null,
  memoDate: "2030-12-25",
  refuseSave: false,
  bookings: [] as Array<Record<string, unknown>>,
  modesSent: [] as Array<[string, string]>,
  shedRuns: 0,
}));

const ZONES = [
  { id: "rdc", label: "RDC", defaultMode: "fro", cftTemp: 190, ecoTemp: 150, devices: [{ did: "salon", name: "Salon", defaultMode: "fro" }] },
  { id: "1er", label: "1er", defaultMode: "fro", cftTemp: 190, ecoTemp: 150, staggerMinutes: 15, devices: [{ did: "c5", name: "Chambre 5", defaultMode: "fro" }] },
  { id: "dernier", label: "Dernier", defaultMode: "fro", cftTemp: 200, ecoTemp: 150, staggerMinutes: -15, devices: [{ did: "c9", name: "Chambre 9", defaultMode: "fro" }] },
];

vi.mock("@/lib/heating-preheat", async () => {
  const actual = await vi.importActual<typeof import("@/lib/heating-preheat")>("@/lib/heating-preheat");
  return {
    ...actual,
    get PREHEAT_GAP_MODE() {
      return h.mode;
    },
  };
});
vi.mock("@/lib/heating-preheat-state", () => ({
  readPreheatMemo: async (d: string) => (h.memo === null ? null : d === h.memoDate ? { ...h.memo } : {}),
  savePreheatMemo: async (d: string, m: Record<string, unknown>) => {
    if (h.refuseSave) throw new Error("Redis indisponible");
    h.memo = { ...m };
    h.memoDate = d;
  },
  savePreheatReport: async () => {},
}));
vi.mock("@sejour/socle/lib/cron-auth", () => ({ verifyCronAuth: () => true }));
vi.mock("@/lib/heatzy", () => ({
  alertIgnoredDids: () => new Set<string>(),
  getFullZoneConfig: async () => ({ zones: ZONES }),
  getLockedDevices: async () => new Set<string>(),
  getLockUntil: async () => null,
  getOverrides: async () => ({}),
  clearOverride: async () => {},
  getBoosts: async () => ({}),
  clearBoost: async () => {},
  saveLockedDevices: async () => {},
  setLockUntil: async () => {},
  setDeviceMode: async (did: string, mode: string) => {
    h.modesSent.push([did, mode]);
  },
  setDeviceTemperatures: async () => {},
  getSummerMode: async () => false,
  readRadiators: async () =>
    ZONES.flatMap((z) =>
      z.devices.map((d) => ({
        did: d.did,
        name: d.name,
        zoneId: z.id,
        online: true,
        attrs: { cur_temp: Math.round((h.temps[d.did] ?? 18) * 10), mode: h.modes[d.did] ?? "eco", cft_temp: z.cftTemp, eco_temp: 150 },
      })),
    ),
}));
vi.mock("@/lib/heating-state", () => ({
  readOnlineRadiators: async () => ["Salon", "Chambre 5", "Chambre 9"],
  readPowerCut: async () => null,
  readHeatingLoad: async () => null,
  readShedState: async () => null,
  saveHeatingLoad: async () => {},
  recordLoadDay: async () => {
    h.shedRuns += 1;
  },
  saveOnlineRadiators: async () => {},
  savePowerCut: async () => {},
  saveShedState: async () => {},
}));
vi.mock("@/lib/heating-temps", () => ({ appendTempsEntry: async () => {}, tempsEntry: () => ({}) }));
vi.mock("@/lib/weather", () => ({ readCachedOutdoorTemperature: async () => null }));
vi.mock("@/lib/bookings", () => ({ getActiveBookings: async () => h.bookings, countGuests: () => 0 }));
vi.mock("@/lib/power-risk-state", () => ({
  readPowerRisk: async () => null,
  savePowerRisk: async () => {},
  riskActive: () => false,
  readLoweredDevices: async () => new Set<string>(),
  saveLoweredDevices: async () => {},
}));
vi.mock("@/lib/power-journal-state", () => ({ appendPowerEvent: async () => {} }));
vi.mock("@/lib/power-reading-state", () => ({ readPowerReadings: async () => [] }));
vi.mock("@/lib/stay-hours", () => ({ withStayHours: async <T,>(p: Promise<T>) => p }));
vi.mock("@/lib/heating-locks", () => ({ locksToRelease: () => [] }));
vi.mock("@/lib/departure-lock", () => ({
  runDepartureLockCheck: async () => ({ status: "none", detail: "" }),
  runDepartureLockCheckSummer: async () => null,
}));
vi.mock("@/lib/departure-observation", () => ({ recordDoorCheck: async () => {}, runDepartureObservation: async () => null }));
vi.mock("@/lib/alerts", () => ({ sendHeatingAlert: async () => {} }));
vi.mock("@/lib/alert-memory", () => ({ reportAlerts: async () => {}, reportCronRun: async () => {} }));
vi.mock("@/lib/heartbeat", () => ({ beat: async () => {} }));
vi.mock("@/lib/redis", () => ({
  getRedis: () => ({ set: async () => "OK" }),
  redisKey: (...p: Array<string | number>) => ["barbusse", ...p].join(":"),
}));

import { GET as automation } from "@/app/api/cron/heating-automation/route";
import { expectedHeatingMode } from "@/lib/heating-schedule";

const run = async (hhmm: string) => {
  vi.setSystemTime(at(hhmm));
  h.modesSent = [];
  const res = await automation(new NextRequest("https://example.test/api/cron/heating-automation", { headers: { authorization: "Bearer x" } }));
  return res.json();
};
const sent = (did: string) => h.modesSent.filter(([d]) => d === did).map(([, m]) => m);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  h.mode = "active";
  h.temps = { salon: 17.7, c5: 11.3, c9: 10.9 };
  h.modes = {};
  h.memo = {};
  h.memoDate = "2030-12-25";
  h.refuseSave = false;
  h.bookings = [{ arrival: "2030-12-25", departure: "2030-12-27", status: "confirmed" }];
  h.shedRuns = 0;
});

describe("heating-automation — préchauffe selon l'écart (mode active)", () => {
  it("10 h 32 : rien encore ; 10 h 47 : le dernier étage (10,9 °C pour 20 °C) part en confort, le reste en hors-gel", async () => {
    const early = await run("10:32");
    expect(sent("c9")).toEqual(["fro"]);
    expect(early.preheatGap.zones).toContainEqual(expect.objectContaining({ zone: "dernier", kind: "wait", startAt: "10 h 45" }));

    const body = await run("10:47");
    expect(sent("c9")).toEqual(["cft"]);
    expect(sent("c5")).toEqual(["fro"]);
    expect(sent("salon")).toEqual(["fro"]);
    expect(h.memo).toHaveProperty("dernier");
    expect(body.actions).toContain("Préchauffe selon l'écart : Dernier en confort (Chambre 9 à 10,9 °C, écart 9,1 °C)");
    // Une zone partie : la maison chauffe pour des voyageurs, l'estimation de charge tourne.
    expect(h.shedRuns).toBe(1);
  });

  it("le 1er (11,3 °C pour 19 °C) part à 11 h 15 ; le RDC (17,7 °C) attend 15 h", async () => {
    await run("11:17");
    expect(sent("c5")).toEqual(["cft"]);
    expect(sent("salon")).toEqual(["fro"]);
    await run("13:02");
    expect(sent("salon")).toEqual(["eco"]);
  });

  it("zone partie, pièce réchauffée : tenue en confort jusqu'à l'arrivée", async () => {
    await run("10:47");
    h.temps.c9 = 19.8;
    await run("13:02");
    expect(sent("c9")).toEqual(["cft"]);
  });

  it("1er parti à 11 h 15 : confort sans trou à 15 h 02 et 15 h 09 (décalage +15, relecture Fable)", async () => {
    const start = await run("11:17");
    expect(start.actions).toContain("Chambre 5: pré-chauffage confort anticipé (selon l'écart)");
    for (const t of ["13:02", "15:02", "15:09", "15:17"]) {
      await run(t);
      expect(sent("c5")).toEqual(["cft"]);
    }
  });

  it("mémoire d'un autre jour : ignorée", async () => {
    h.memo = { dernier: { startedAt: "2030-12-24T09:47:00Z", gapC: 9, coldest: "Chambre 9", coldestC: 11, startMinute: 645 } };
    h.memoDate = "2030-12-24";
    await run("10:32");
    expect(sent("c9")).toEqual(["fro"]);
  });

  it("réservation annulée après le départ d'une zone : plus de confort imposé", async () => {
    await run("10:47");
    h.bookings = [];
    await run("13:02");
    expect(sent("c9")).not.toContain("cft");
  });

  it("arrivée anticipée convenue à 14 h : le dernier étage part à 7 h 45 (A − 6 h − 15 min)", async () => {
    h.bookings = [{ arrival: "2030-12-25", departure: "2030-12-27", status: "confirmed", arrivalHour: 14 }];
    await run("07:32");
    expect(sent("c9")).toEqual(["fro"]);
    await run("07:47");
    expect(sent("c9")).toEqual(["cft"]);
  });

  it("écriture de la mémoire ratée : rien ne part (pas d'oscillation)", async () => {
    h.refuseSave = true;
    const body = await run("10:47");
    expect(sent("c9")).toEqual(["fro"]);
    expect(body.actions.some((a: string) => a.startsWith("Préchauffe selon l'écart non enregistrée"))).toBe(true);
  });

  it("mémoire illisible : une zone dont les radiateurs sont en confort y reste", async () => {
    h.memo = null;
    h.modes = { c9: "cft" };
    // 12 h 17 : le 1er (+15 min) est passé en éco à 12 h 15.
    await run("12:17");
    expect(sent("c9")).toEqual(["cft"]);
    expect(sent("c5")).toEqual(["eco"]);
  });

  it("jour de rotation : éco de 9 h à 17 h, inchangé", async () => {
    h.bookings = [
      { arrival: "2030-12-22", departure: "2030-12-25", status: "confirmed" },
      { arrival: "2030-12-25", departure: "2030-12-27", status: "confirmed" },
    ];
    await run("11:47");
    expect(sent("c9")).toEqual(["eco"]);
    expect(h.memo).toEqual({});
  });
});

describe("heating-automation — préchauffe selon l'écart (mode observe)", () => {
  it("calculée et notée, rien d'appliqué", async () => {
    h.mode = "observe";
    const body = await run("10:47");
    expect(sent("c9")).toEqual(["fro"]);
    expect(h.memo).toHaveProperty("dernier");
    expect(body.actions).toContain(
      "Préchauffe selon l'écart (observation, non appliquée) : Dernier partirait en confort (Chambre 9 à 10,9 °C, écart 9,1 °C)",
    );
    expect(h.shedRuns).toBe(0);
  });

  it("sur toute la journée, les modes envoyés sont ceux des heures fixes", async () => {
    h.mode = "observe";
    for (const t of ["07:47", "10:47", "11:17", "12:02", "13:02", "14:47", "15:02", "15:09", "15:17", "16:47"]) {
      await run(t);
      const [hh, mm] = t.split(":").map(Number);
      for (const z of ZONES) {
        const expected = expectedHeatingMode([{ arrival: "2030-12-25", departure: "2030-12-27" }], "2030-12-25", hh, z, mm).mode;
        expect(sent(z.devices[0].did), `${t} ${z.id}`).toEqual([expected]);
      }
    }
    // Les deux étages froids sont partis « en observation » : mémoire écrite, rien d'appliqué. Le RDC
    // (17,7 °C) part à 15 h, l'heure fixe : la règle n'a rien à avancer.
    expect(Object.keys(h.memo ?? {}).sort()).toEqual(["1er", "dernier"]);
  });
});
