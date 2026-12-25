/**
 * Risque de dépassement, mode de repli (`lib/power-risk.ts`) dans `heating-automation` et
 * `heating-reset` : chambres baissées d'1 °C le soir avec un grand groupe, RDC intact, remise à la
 * sortie seulement une fois acceptée, et le reset de 0 h 12 qui ne défait pas la baisse.
 * Heatzy, Redis, réservations et ntfy simulés ; données inventées.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { PowerRisk } from "@/lib/power-risk";
import type { PowerReading } from "@/lib/power-reading";
import type { ShedState } from "@/lib/load-shedding";

// 23 h 17 à Paris (UTC+1 en hiver) : dans la fenêtre du soir.
const EVENING = new Date("2030-01-15T22:17:00Z");
// 12 h 02 à Paris : hors fenêtre.
const NOON = new Date("2030-01-16T11:02:00Z");

const h = vi.hoisted(() => ({
  attrs: {} as Record<string, Record<string, unknown>>,
  guests: 0,
  zoneMode: "cft",
  overrides: {} as Record<string, { mode: string; until: string; setAt: string }>,
  risk: null as PowerRisk | null,
  lowered: new Set<string>() as Set<string> | null,
  refuseTemps: false,
  readings: [] as PowerReading[],
  shed: null as ShedState | null,
  modesSent: [] as Array<[string, string]>,
  events: [] as Array<{ kind: string; detail?: string }>,
  setDeviceTemperatures: vi.fn(async (_did: string, _cft: number, _eco: number) => {}),
}));

const ZONES = [
  { id: "rdc", name: "RDC", cftTemp: 190, ecoTemp: 150, devices: [{ did: "r1", name: "Salon" }] },
  { id: "1er", name: "1er", cftTemp: 190, ecoTemp: 150, devices: [{ did: "c1", name: "Chambre 1" }] },
  { id: "dernier", name: "Dernier", cftTemp: 200, ecoTemp: 150, devices: [{ did: "c7", name: "Chambre 7" }] },
];

vi.mock("@sejour/socle/lib/cron-auth", () => ({ verifyCronAuth: () => true }));
vi.mock("@/lib/heatzy", () => ({
  alertIgnoredDids: () => new Set<string>(),
  getFullZoneConfig: async () => ({ zones: ZONES }),
  getLockedDevices: async () => new Set<string>(),
  getLockUntil: async () => null,
  getOverrides: async () => ({ ...h.overrides }),
  clearOverride: async () => {},
  getBoosts: async () => ({}),
  clearBoost: async () => {},
  saveLockedDevices: async () => {},
  setLockUntil: async () => {},
  setDeviceMode: async (did: string, mode: string) => {
    h.modesSent.push([did, mode]);
  },
  setDeviceTemperatures: async (did: string, cft: number, eco: number) => {
    await h.setDeviceTemperatures(did, cft, eco);
    if (h.refuseTemps) throw new Error("Heatzy API error: 500");
    h.attrs[did] = { ...h.attrs[did], cft_temp: cft, eco_temp: eco };
  },
  getDeviceStatus: async (did: string) => ({ ...h.attrs[did] }),
  getSummerMode: async () => false,
  readRadiators: async () =>
    ZONES.flatMap((z) =>
      z.devices.map((d) => ({ did: d.did, name: d.name, zoneId: z.id, online: true, attrs: { ...h.attrs[d.did] } })),
    ),
}));
vi.mock("@/lib/heating-schedule", () => ({
  expectedHeatingMode: () => ({ situation: h.guests > 0 ? "occupied" : "vacant", mode: h.guests > 0 ? h.zoneMode : null }),
  resetTarget: () => ({ mode: "cft", occupied: h.guests > 0 }),
  preheatHours: () => ({ eco: 12, cft: 15, checkIn: 17 }),
}));
vi.mock("@/lib/heating-preheat-state", () => ({
  readPreheatMemo: async () => ({}),
  savePreheatMemo: async () => {},
  savePreheatReport: async () => {},
  earlyComfortZones: async () => new Set<string>(),
}));
vi.mock("@/lib/heating-temps", () => ({ appendTempsEntry: async () => {}, tempsEntry: () => ({}) }));
vi.mock("@/lib/weather", () => ({ readCachedOutdoorTemperature: async () => null }));
vi.mock("@/lib/bookings", () => ({ getActiveBookings: async () => [], countGuests: () => h.guests }));
vi.mock("@/lib/power-risk-state", async () => {
  const actual = await vi.importActual<typeof import("@/lib/power-risk-state")>("@/lib/power-risk-state");
  return {
    riskActive: actual.riskActive,
    readPowerRisk: async () => h.risk,
    savePowerRisk: async (r: PowerRisk) => {
      h.risk = r;
    },
    readLoweredDevices: async () => (h.lowered ? new Set(h.lowered) : null),
    saveLoweredDevices: async (s: Set<string>) => {
      h.lowered = new Set(s);
    },
  };
});
vi.mock("@/lib/power-journal-state", () => ({
  appendPowerEvent: async (e: { kind: string; detail?: string }) => {
    h.events.push(e);
  },
}));
vi.mock("@/lib/power-reading-state", () => ({ readPowerReadings: async () => [...h.readings] }));
vi.mock("@/lib/stay-hours", () => ({ withStayHours: async <T,>(p: Promise<T>) => p }));
vi.mock("@/lib/heating-locks", () => ({ locksToRelease: () => [] }));
vi.mock("@/lib/departure-lock", () => ({
  runDepartureLockCheck: async () => ({ status: "none", detail: "" }),
  runDepartureLockCheckSummer: async () => null,
}));
vi.mock("@/lib/departure-observation", () => ({
  recordDoorCheck: async () => {},
  runDepartureObservation: async () => null,
}));
vi.mock("@/lib/alerts", () => ({ sendHeatingAlert: async () => {} }));
vi.mock("@/lib/alert-memory", () => ({ reportAlerts: async () => {}, reportCronRun: async () => {} }));
vi.mock("@/lib/heartbeat", () => ({ beat: async () => {} }));
vi.mock("@/lib/redis", () => ({
  getRedis: () => ({ set: async () => "OK" }),
  redisKey: (...p: Array<string | number>) => ["barbusse", ...p].join(":"),
}));
vi.mock("@/lib/heating-state", () => ({
  readOnlineRadiators: async () => ["Salon", "Chambre 1", "Chambre 7"],
  readPowerCut: async () => null,
  readHeatingLoad: async () => null,
  readShedState: async () => h.shed,
  saveHeatingLoad: async () => {},
  recordLoadDay: async () => {},
  saveOnlineRadiators: async () => {},
  savePowerCut: async () => {},
  saveShedState: async (st: ShedState) => {
    h.shed = st;
  },
}));

import { GET as automation } from "@/app/api/cron/heating-automation/route";
import { GET as reset } from "@/app/api/cron/heating-reset/route";

const req = (path: string) => new NextRequest(`https://example.test${path}`, { headers: { authorization: "Bearer x" } });
const runAutomation = async () => (await automation(req("/api/cron/heating-automation"))).json();
const runReset = () => reset(req("/api/cron/heating-reset"));
const tempsSentTo = (did: string) =>
  h.setDeviceTemperatures.mock.calls.filter(([d]) => d === did).map(([, cft, eco]) => [cft, eco]);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(EVENING);
  h.attrs = {
    r1: { cft_temp: 190, eco_temp: 150 },
    c1: { cft_temp: 190, eco_temp: 150 },
    c7: { cft_temp: 200, eco_temp: 150 },
  };
  h.guests = 0;
  h.zoneMode = "cft";
  h.overrides = {};
  h.risk = null;
  h.lowered = new Set();
  h.refuseTemps = false;
  h.readings = [];
  h.shed = null;
  h.modesSent = [];
  h.events = [];
  h.setDeviceTemperatures.mockClear();
});

describe("heating-automation — risque de dépassement sans mesure", () => {
  it("16 voyageurs à 23 h 17 : chambres à −1 °C, RDC intact, décision écrite", async () => {
    h.guests = 16;
    const body = await runAutomation();
    expect(body.powerRisk).toMatchObject({ active: true, reasons: ["guests"], guests: 16 });
    expect(tempsSentTo("c1")).toEqual([[180, 150]]);
    expect(tempsSentTo("c7")).toEqual([[190, 150]]);
    expect(tempsSentTo("r1")).toEqual([]);
    expect([...h.lowered!].sort()).toEqual(["c1", "c7"]);
    expect(h.risk?.active).toBe(true);
  });

  it("passage suivant, risque qui dure : rien de renvoyé", async () => {
    h.guests = 16;
    await runAutomation();
    h.setDeviceTemperatures.mockClear();
    vi.setSystemTime(new Date(EVENING.getTime() + 15 * 60_000));
    await runAutomation();
    expect(h.setDeviceTemperatures).not.toHaveBeenCalled();
  });

  it("un voyageur remonte sa chambre pendant le risque : ramenée à la consigne baissée", async () => {
    h.guests = 16;
    await runAutomation();
    h.attrs.c1 = { cft_temp: 220, eco_temp: 150 };
    h.setDeviceTemperatures.mockClear();
    await runAutomation();
    expect(tempsSentTo("c1")).toEqual([[180, 150]]);
  });

  it("5 radiateurs forcés en confort, petit groupe : risque aussi", async () => {
    h.guests = 3;
    const until = new Date(EVENING.getTime() + 3600_000).toISOString();
    for (const did of ["a", "b", "c", "d", "e"]) h.overrides[did] = { mode: "cft", until, setAt: until };
    const body = await runAutomation();
    expect(body.powerRisk).toMatchObject({ active: true, reasons: ["comfort-overrides"], comfortOverrides: 5 });
  });

  it("fin du risque (midi) : consignes rendues, liste vidée", async () => {
    h.guests = 16;
    await runAutomation();
    h.setDeviceTemperatures.mockClear();
    vi.setSystemTime(NOON);
    const body = await runAutomation();
    expect(body.powerRisk.active).toBe(false);
    expect(tempsSentTo("c1")).toEqual([[190, 150]]);
    expect(tempsSentTo("c7")).toEqual([[200, 150]]);
    expect(h.lowered!.size).toBe(0);
  });

  it("remise refusée : le radiateur reste suivi, réessayé au passage suivant", async () => {
    h.guests = 16;
    await runAutomation();
    vi.setSystemTime(NOON);
    h.refuseTemps = true;
    await runAutomation();
    expect([...h.lowered!].sort()).toEqual(["c1", "c7"]);
    h.refuseTemps = false;
    h.setDeviceTemperatures.mockClear();
    vi.setSystemTime(new Date(NOON.getTime() + 15 * 60_000));
    await runAutomation();
    expect(tempsSentTo("c1")).toEqual([[190, 150]]);
    expect(h.lowered!.size).toBe(0);
  });

  it("maison vidée pendant la baisse : consignes rendues quand même", async () => {
    h.guests = 16;
    await runAutomation();
    h.guests = 0;
    h.setDeviceTemperatures.mockClear();
    await runAutomation();
    expect(tempsSentTo("c1")).toEqual([[190, 150]]);
  });

  it("Redis illisible : aucune consigne baissée ni rendue", async () => {
    h.guests = 16;
    h.lowered = null;
    await runAutomation();
    expect(tempsSentTo("c1")).toEqual([]);
  });

  it("9 voyageurs : pas de risque, rien ne bouge", async () => {
    h.guests = 9;
    const body = await runAutomation();
    expect(body.powerRisk.active).toBe(false);
    expect(h.setDeviceTemperatures).not.toHaveBeenCalled();
  });
});

describe("heating-reset — le passage de 0 h 12 garde la baisse", () => {
  it("décision vieille de plus de 45 min (automation arrêtée) : le reset rend les consignes", async () => {
    h.guests = 16;
    await runAutomation();
    h.setDeviceTemperatures.mockClear();
    vi.setSystemTime(new Date("2030-01-15T23:12:00Z"));
    await runReset();
    // Seuls les radiateurs au-dessus de la consigne sont remis : 18 °C reste, l'automation le rendra.
    expect(tempsSentTo("c1")).toEqual([]);
  });

  it("risque en cours : la chambre baissée n'est pas remontée", async () => {
    h.guests = 16;
    await runAutomation();
    h.setDeviceTemperatures.mockClear();
    // Le passage de 0 h 02 a reconduit la décision ; le reset passe dix minutes plus tard.
    vi.setSystemTime(new Date("2030-01-15T23:02:00Z"));
    await runAutomation();
    h.setDeviceTemperatures.mockClear();
    vi.setSystemTime(new Date("2030-01-15T23:12:00Z"));
    await runReset();
    expect(tempsSentTo("c1")).toEqual([]);
    expect(tempsSentTo("c7")).toEqual([]);
  });

  it("risque en cours, un voyageur a monté sa chambre : remise à la consigne baissée", async () => {
    h.guests = 16;
    await runAutomation();
    // Le passage de 0 h 02 a reconduit la décision ; le voyageur monte sa chambre juste après.
    vi.setSystemTime(new Date("2030-01-15T23:02:00Z"));
    await runAutomation();
    h.attrs.c1 = { cft_temp: 220, eco_temp: 150 };
    h.setDeviceTemperatures.mockClear();
    vi.setSystemTime(new Date("2030-01-15T23:12:00Z"));
    await runReset();
    expect(tempsSentTo("c1")).toEqual([[180, 150]]);
  });
});

describe("heating-automation — forçage confort compté dans l'estimation (lot 1.4)", () => {
  it("zones en éco, une chambre forcée en confort : elle compte comme un radiateur qui chauffe", async () => {
    vi.setSystemTime(NOON);
    h.guests = 3;
    h.zoneMode = "eco";
    for (const did of ["r1", "c1", "c7"]) h.attrs[did] = { ...h.attrs[did], cur_temp: 170, Heating_state: 0 };
    const sans = (await runAutomation()).estimatedLoadW;
    const until = new Date(NOON.getTime() + 3600_000).toISOString();
    h.overrides.c1 = { mode: "cft", until, setAt: until };
    const avec = (await runAutomation()).estimatedLoadW;
    expect(sans).toBe(0);
    expect(avec).toBeGreaterThan(0);
  });
});

describe("heating-automation — risque mesuré par le Shelly (lot 1.B)", () => {
  const reading = (minAgo: number, peakA: number, shed = false): PowerReading => ({
    at: new Date(Date.now() - minAgo * 60_000).toISOString(),
    a: peakA,
    b: 0,
    c: 0,
    peakA,
    shed,
  });

  it("mesure fraîche à 44 A, à midi et avec 2 voyageurs : chambres à −1 °C", async () => {
    vi.setSystemTime(NOON);
    h.guests = 2;
    h.readings = [reading(0, 30), reading(6, 44)];
    const body = await runAutomation();
    expect(body.powerRisk).toMatchObject({ active: true, source: "measured", reasons: ["measured"] });
    expect(body.powerRisk.measure).toMatchObject({ lastA: 30, peakA: 44, shed: false });
    expect(tempsSentTo("c1")).toEqual([[180, 150]]);
  });

  it("mesure fraîche sous 43 A, 16 voyageurs le soir : la mesure l'emporte sur le repli", async () => {
    h.guests = 16;
    h.readings = [reading(1, 35)];
    const body = await runAutomation();
    expect(body.powerRisk).toMatchObject({ active: false, source: "measured" });
    expect(h.setDeviceTemperatures).not.toHaveBeenCalled();
  });

  it("hystérésis : reste à 41 A, rend les chambres sous 40 A", async () => {
    h.readings = [reading(0, 44)];
    await runAutomation();
    vi.setSystemTime(new Date(EVENING.getTime() + 15 * 60_000));
    h.readings = [reading(0, 41)];
    expect((await runAutomation()).powerRisk.active).toBe(true);
    vi.setSystemTime(new Date(EVENING.getTime() + 30 * 60_000));
    h.readings = [reading(0, 39)];
    h.setDeviceTemperatures.mockClear();
    expect((await runAutomation()).powerRisk.active).toBe(false);
    expect(tempsSentTo("c1")).toEqual([[190, 150]]);
  });

  it("300 L délesté par le Shelly : risque", async () => {
    h.readings = [reading(0, 25), reading(3, 46, true)];
    expect((await runAutomation()).powerRisk).toMatchObject({ active: true, reasons: ["shed", "measured"] });
  });

  it("Shelly muet depuis plus de 3 min : retour au mode de repli", async () => {
    h.guests = 16;
    h.readings = [reading(5, 20)];
    const body = await runAutomation();
    expect(body.powerRisk).toMatchObject({ active: true, source: "fallback", reasons: ["guests"] });
    expect(body.powerRisk.measure).toBeUndefined();
  });
});

describe("heating-automation — un étage en éco à 47 A mesurés (lot 1.2)", () => {
  const at = (minAgo: number, a: number, shed = true): PowerReading => ({
    at: new Date(Date.now() - minAgo * 60_000).toISOString(),
    a,
    b: 0,
    c: 0,
    peakA: a,
    shed,
  });
  const ecoSentTo = () => h.modesSent.filter(([, m]) => m === "eco").map(([d]) => d);

  it("deux relevés à 47 A malgré le 300 L coupé : le dernier étage en éco, le reste en confort", async () => {
    h.guests = 16;
    h.readings = [at(0, 48), at(1, 47.5), at(2, 44)];
    const body = await runAutomation();
    expect(body.measuredShedZone).toBe("dernier");
    expect(ecoSentTo()).toEqual(["c7"]);
    expect(h.shed).toMatchObject({ zones: ["dernier"], source: "measured" });
  });

  it("un seul relevé à 47 A (le pic avant la coupure) : aucun étage", async () => {
    h.guests = 16;
    h.readings = [at(0, 30), at(1, 49)];
    const body = await runAutomation();
    expect(body.measuredShedZone).toBeNull();
    expect(ecoSentTo()).toEqual([]);
  });

  it("quart d'heure suivant, toujours chargé au-dessus de 40 A : l'étage tourne (1er)", async () => {
    h.guests = 16;
    h.readings = [at(0, 48), at(1, 48)];
    await runAutomation();
    vi.setSystemTime(new Date(EVENING.getTime() + 15 * 60_000));
    h.readings = [at(0, 42)];
    h.modesSent = [];
    const body = await runAutomation();
    expect(body.measuredShedZone).toBe("1er");
    expect(ecoSentTo()).toEqual(["c1"]);
  });

  it("quart d'heure sous 40 A : fin, état vidé, aucun étage", async () => {
    h.guests = 16;
    h.readings = [at(0, 48), at(1, 48)];
    await runAutomation();
    vi.setSystemTime(new Date(EVENING.getTime() + 15 * 60_000));
    h.readings = [at(0, 35, false)];
    h.modesSent = [];
    const body = await runAutomation();
    expect(body.measuredShedZone).toBeNull();
    expect(h.shed?.zones).toEqual([]);
    expect(ecoSentTo()).toEqual([]);
  });

  it("maison vide : jamais de délestage mesuré", async () => {
    h.guests = 0;
    h.readings = [at(0, 50), at(1, 50)];
    expect((await runAutomation()).measuredShedZone).toBeNull();
  });
});

describe("heating-automation — journal du délestage (lot 1.5)", () => {
  const at = (minAgo: number, a: number, shed = true): PowerReading => ({
    at: new Date(Date.now() - minAgo * 60_000).toISOString(),
    a,
    b: 0,
    c: 0,
    peakA: a,
    shed,
  });

  it("premier calcul : rien au journal ; puis risque, étage, et leur fin", async () => {
    h.guests = 16;
    h.readings = [at(0, 20, false)];
    await runAutomation();
    expect(h.events).toEqual([]);

    vi.setSystemTime(new Date(EVENING.getTime() + 15 * 60_000));
    h.readings = [at(0, 48), at(1, 48)];
    await runAutomation();
    expect(h.events.map((e) => e.kind)).toEqual(["risk-on", "floor-on"]);
    expect(h.events[1].detail).toBe("dernier");

    vi.setSystemTime(new Date(EVENING.getTime() + 30 * 60_000));
    h.readings = [at(0, 30, false)];
    h.events = [];
    await runAutomation();
    expect(h.events.map((e) => e.kind).sort()).toEqual(["floor-off", "risk-off"]);
  });
});
