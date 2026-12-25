/**
 * Confort du soir d'arrivée dans `heating-automation` (25/12/2026) : vraie règle
 * (`lib/heating-schedule.ts`, `lib/heating-evening.ts`), mode forcé à `active` ou `observe` ;
 * Heatzy, Redis, réservations et ntfy simulés ; données inventées.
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
  evMode: "active" as "active" | "observe",
  evMemo: { kept: [], released: [], high: {} } as Record<string, unknown> | null,
  evRefuse: false,
  savedLoads: [] as unknown[],
  locked: new Set<string>(),
  offline: false,
  power: [] as Array<Record<string, unknown>>,
  shedState: null as Record<string, unknown> | null,
  overrides: {} as Record<string, unknown>,
}));

const ZONES = [
  {
    id: "rdc",
    label: "RDC",
    defaultMode: "fro",
    cftTemp: 190,
    ecoTemp: 150,
    devices: [
      { did: "salon", name: "Salon", defaultMode: "fro" },
      { did: "ver", name: "Véranda G", defaultMode: "fro", preheatIgnore: true },
    ],
  },
  { id: "1er", label: "1er", defaultMode: "fro", cftTemp: 190, ecoTemp: 150, staggerMinutes: 15, devices: [{ did: "c5", name: "Chambre 5", defaultMode: "fro" }] },
  { id: "dernier", label: "Dernier", defaultMode: "fro", cftTemp: 200, ecoTemp: 150, staggerMinutes: -15, devices: [{ did: "c9", name: "Chambre 9", defaultMode: "fro", preheatIgnore: true }] },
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
  getLockedDevices: async () => new Set<string>(h.locked),
  getLockUntil: async () => null,
  getOverrides: async () => h.overrides,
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
  readRadiators: async () => {
    if (h.offline) throw new Error("Heatzy indisponible");
    return ZONES.flatMap((z) =>
      z.devices.map((d) => ({
        did: d.did,
        name: d.name,
        zoneId: z.id,
        online: true,
        attrs: { cur_temp: Math.round((h.temps[d.did] ?? 18) * 10), mode: h.modes[d.did] ?? "eco", derog_mode: 3, cft_temp: z.cftTemp, eco_temp: 150 },
      })),
    );
  },
}));
vi.mock("@/lib/heating-evening", async () => {
  const actual = await vi.importActual<typeof import("@/lib/heating-evening")>("@/lib/heating-evening");
  return {
    ...actual,
    get EVENING_CFT_MODE() {
      return h.evMode;
    },
  };
});
vi.mock("@/lib/heating-evening-state", () => ({
  readEveningMemo: async () => (h.evMemo === null ? null : JSON.parse(JSON.stringify(h.evMemo))),
  saveEveningMemo: async (_d: string, m: Record<string, unknown>) => {
    if (h.evRefuse) throw new Error("Redis indisponible");
    h.evMemo = JSON.parse(JSON.stringify(m));
  },
}));
vi.mock("@/lib/heating-state", () => ({
  readOnlineRadiators: async () => ["Salon", "Chambre 5", "Chambre 9"],
  readPowerCut: async () => null,
  readHeatingLoad: async () => null,
  readShedState: async () => h.shedState,
  saveHeatingLoad: async (l: unknown) => {
    h.savedLoads.push(l);
  },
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
vi.mock("@/lib/power-reading-state", () => ({ readPowerReadings: async () => h.power }));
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

const run = async (hhmm: string) => {
  vi.setSystemTime(at(hhmm));
  h.modesSent = [];
  h.savedLoads = [];
  const res = await automation(new NextRequest("https://example.test/api/cron/heating-automation", { headers: { authorization: "Bearer x" } }));
  return res.json();
};
const sent = (did: string) => h.modesSent.filter(([d]) => d === did).map(([, m]) => m);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  h.mode = "observe";
  h.evMode = "active";
  h.temps = { salon: 18.5, c5: 15.1, c9: 12.4, ver: 10 };
  h.modes = {};
  h.memo = {};
  h.memoDate = "2030-12-25";
  h.refuseSave = false;
  h.evMemo = { kept: [], released: [], high: {} };
  h.evRefuse = false;
  h.locked = new Set();
  h.offline = false;
  h.power = [];
  h.shedState = null;
  h.overrides = {};
  h.bookings = [{ arrival: "2030-12-25", departure: "2030-12-27", status: "confirmed" }];
  h.shedRuns = 0;
});

describe("heating-automation — confort du soir d'arrivée (mode active)", () => {
  it("17 h 02 : chambre 5 (15,1 °C) en confort, salon (18,5 °C) en présence ; chambre 9 et véranda écartées", async () => {
    const body = await run("17:02");
    expect(sent("c5")).toEqual(["cft"]);
    expect(sent("salon")).toEqual(["presence"]);
    expect(sent("c9")).toEqual(["presence"]);
    expect(sent("ver")).toEqual(["presence"]);
    expect(body.actions).toContain("Chambre 5: confort du soir d'arrivée (15,1 °C < 18 °C)");
    expect(body.eveningCft).toEqual({ mode: "active", kept: 1, released: 0 });
    expect(h.evMemo).toMatchObject({ kept: ["c5"] });
  });

  it("libérée après deux passages à 18 °C ou plus, puis présence même redescendue", async () => {
    await run("17:02");
    h.temps.c5 = 18.1;
    await run("17:17");
    expect(sent("c5")).toEqual(["cft"]);
    h.temps.c5 = 18.3;
    const body = await run("17:32");
    expect(sent("c5")).toEqual(["presence"]);
    expect(body.actions).toContain("Soir d'arrivée : Chambre 5 (18,3 °C) à 18 °C, repassent en présence");
    h.temps.c5 = 16;
    await run("17:47");
    expect(sent("c5")).toEqual(["presence"]);
  });

  it("20 h 02 : RDC en confort comme avant ; la chambre 5 gardée reste en confort sans trou (1er en présence jusqu'à 20 h 15)", async () => {
    await run("17:02");
    await run("20:02");
    expect(sent("salon")).toEqual(["cft"]);
    expect(sent("c5")).toEqual(["cft"]);
    await run("20:17");
    expect(sent("c5")).toEqual(["cft"]);
    expect(sent("salon")).toEqual(["cft"]);
  });

  it("estimation de charge : la pièce gardée compte en confort", async () => {
    h.evMode = "observe";
    await run("17:02");
    const observed = JSON.stringify(h.savedLoads);
    const observedW = (JSON.parse(observed) as Array<{ totalW: number }>)[0].totalW;
    h.evMode = "active";
    h.evMemo = { kept: [], released: [], high: {} };
    await run("17:02");
    // Chambre 5 en confort (18 °C visés) au lieu de la présence (cft, pire cas avant le palier lu) :
    // la charge comptée ne baisse jamais, et l'estimation suit le mode posé.
    const activeW = (h.savedLoads as Array<{ totalW: number }>)[0].totalW;
    expect(activeW).toBeGreaterThanOrEqual(observedW);
  });

  it("radiateurs illisibles : la pièce gardée reste en confort, mémoire intacte", async () => {
    await run("17:02");
    const before = JSON.stringify(h.evMemo);
    h.offline = true;
    const body = await run("17:17");
    expect(JSON.stringify(h.evMemo)).toBe(before);
    expect(body.eveningCft.kept).toBe(1);
    expect(sent("c5")).toEqual(["cft"]);
  });

  it("libération non enregistrée : la pièce reste en confort", async () => {
    h.evMemo = { kept: ["c5"], released: [], high: { c5: 1 } };
    h.temps.c5 = 18.4;
    h.evRefuse = true;
    const body = await run("17:32");
    expect(sent("c5")).toEqual(["cft"]);
    expect(body.actions.some((a: string) => a.startsWith("Soir d'arrivée : mémoire non enregistrée"))).toBe(true);
  });

  it("délestage mesuré du 1er : la chambre gardée passe en éco (le délestage passe avant)", async () => {
    const now = at("17:02").getTime();
    h.power = [1, 2, 3].map((m) => ({ at: new Date(now - m * 60_000).toISOString(), a: 48, b: 0, c: 0, peakA: 48, shed: true }));
    // Tour de rôle repris au 1er (dernier état ancien : pas « venant d'être délesté »).
    h.shedState = { zones: ["dernier"], next: 1, at: "2030-12-25T10:00:00Z", source: "measured", totalW: 0, remainingW: 0, capW: 0 };
    const body = await run("17:02");
    expect(sent("c5")).toEqual(["eco"]);
    expect(body.actions).toContain("Chambre 5: eco (délesté, au lieu de presence)");
    expect(sent("salon")).toEqual(["presence"]);
  });

  it("mémoire illisible : présence partout", async () => {
    h.evMemo = null;
    await run("17:02");
    expect(sent("c5")).toEqual(["presence"]);
  });

  it("override posé sur une pièce gardée : son mode, et elle sort de la règle", async () => {
    await run("17:02");
    h.overrides = { c5: { mode: "presence", until: "2030-12-26T08:00:00Z", setAt: "2030-12-25T16:10:00Z" } };
    const body = await run("17:17");
    expect(sent("c5")).toEqual(["presence"]);
    expect(h.evMemo).toMatchObject({ kept: [] });
    expect(body.eveningCft.kept).toBe(0);
  });

  it("libellé au premier relevé à 18 °C : pas de « 18,1 °C < 18 °C »", async () => {
    h.evMemo = { kept: ["c5"], released: [], high: {} };
    h.temps.c5 = 18.1;
    const body = await run("17:17");
    expect(sent("c5")).toEqual(["cft"]);
    expect(body.actions).toContain("Chambre 5: confort du soir d'arrivée (18,1 °C, libérée au prochain relevé à 18 °C ou plus)");
  });

  it("verrouillée : écartée", async () => {
    h.locked = new Set(["c5"]);
    await run("17:02");
    expect(sent("c5")).toEqual([]);
  });

  it("réservation annulée après l'arrivée : plus rien d'imposé", async () => {
    await run("17:02");
    h.bookings = [];
    await run("17:17");
    expect(sent("c5")).toEqual([]);
  });

  it("lendemain de l'arrivée : présence, la règle ne joue pas", async () => {
    h.bookings = [{ arrival: "2030-12-24", departure: "2030-12-27", status: "confirmed" }];
    await run("17:02");
    expect(sent("c5")).toEqual(["presence"]);
  });
});

describe("heating-automation — confort du soir d'arrivée (mode observe)", () => {
  it("sur toute la soirée : modes envoyés et charge enregistrée identiques aux heures fixes", async () => {
    h.evMode = "observe";
    const times = ["17:02", "17:17", "18:02", "19:47", "20:02", "20:17"];
    const withRule: string[] = [];
    for (const t of times) {
      const body = await run(t);
      withRule.push(JSON.stringify([h.modesSent, h.savedLoads]));
      if (t === "17:02") {
        expect(body.actions).toContain("Soir d'arrivée (observation, non appliqué) : resteraient en confort sous 18 °C : Chambre 5 (15,1 °C)");
      }
    }
    // Référence : mémoire illisible = la règle ne calcule rien.
    h.evMemo = null;
    const reference: string[] = [];
    for (const t of times) {
      await run(t);
      reference.push(JSON.stringify([h.modesSent, h.savedLoads]));
    }
    expect(withRule).toEqual(reference);
  }, 30_000);
});
