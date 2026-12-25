/**
 * Consigne confort temporaire (`lib/heating-boosts.ts`) dans les crons `heating-automation` et
 * `heating-reset` : tenue à la place de celle de la zone, rendue à l'échéance, et effacée
 * seulement une fois la remise acceptée (sinon un override la laisserait montée jusqu'à sa fin).
 * Heatzy, Redis, réservations et ntfy simulés ; données inventées.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SetpointBoost } from "@/lib/heating-boosts";

const NOW = new Date("2026-12-08T11:00:00Z");
const LATER = new Date(NOW.getTime() + 3_600_000).toISOString();
const EARLIER = new Date(NOW.getTime() - 60_000).toISOString();

const h = vi.hoisted(() => ({
  boosts: {} as Record<string, SetpointBoost>,
  overrides: {} as Record<string, { mode: string; until: string; setAt: string }>,
  attrs: {} as Record<string, Record<string, unknown>>,
  situation: "occupied" as string,
  zoneMode: "cft" as string | null,
  occupied: true,
  refuseTemps: false,
  locked: new Set<string>(),
  /** Appelé à chaque lecture des consignes : simule le dashboard qui agit pendant le passage. */
  onBoostRead: null as null | ((read: number) => void),
  boostReads: 0,
  setDeviceMode: vi.fn(async (_did: string, _mode: string) => {}),
  setDeviceTemperatures: vi.fn(async (_did: string, _cft: number, _eco: number) => {}),
  sendHeatingAlert: vi.fn(async (_t: string, _b: string, _p: number) => {}),
}));

const ZONE = {
  id: "z1",
  name: "Zone test",
  cftTemp: 190,
  ecoTemp: 150,
  devices: [
    { did: "d1", name: "Radiateur A" },
    { did: "d2", name: "Radiateur B" },
  ],
};

vi.mock("@sejour/socle/lib/cron-auth", () => ({ verifyCronAuth: () => true }));
vi.mock("@/lib/heatzy", () => ({
  alertIgnoredDids: () => new Set<string>(),
  getFullZoneConfig: async () => ({ zones: [ZONE] }),
  getLockedDevices: async () => new Set(h.locked),
  getLockUntil: async () => null,
  getOverrides: async () => ({ ...h.overrides }),
  clearOverride: async () => {},
  getBoosts: async () => {
    h.boostReads += 1;
    if (h.onBoostRead) h.onBoostRead(h.boostReads);
    return { ...h.boosts };
  },
  clearBoost: async (did: string) => {
    delete h.boosts[did];
  },
  saveLockedDevices: async () => {},
  setLockUntil: async () => {},
  setDeviceMode: h.setDeviceMode,
  setDeviceTemperatures: async (did: string, cft: number, eco: number) => {
    await h.setDeviceTemperatures(did, cft, eco);
    if (h.refuseTemps) throw new Error("Heatzy API error: 500");
    h.attrs[did] = { ...h.attrs[did], cft_temp: cft, eco_temp: eco };
  },
  getDeviceStatus: async (did: string) => ({ ...h.attrs[did] }),
  getSummerMode: async () => false,
  readRadiators: async () =>
    ZONE.devices.map((d) => ({ did: d.did, name: d.name, zoneId: ZONE.id, online: true, attrs: { ...h.attrs[d.did] } })),
}));
vi.mock("@/lib/heating-schedule", () => ({
  expectedHeatingMode: () => ({ situation: h.situation, mode: h.zoneMode }),
  resetTarget: () => ({ mode: h.zoneMode ?? "fro", occupied: h.occupied }),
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
vi.mock("@/lib/bookings", () => ({ getActiveBookings: async () => [], countGuests: () => 0 }));
vi.mock("@/lib/power-risk-state", () => ({
  readPowerRisk: async () => null,
  savePowerRisk: async () => {},
  riskActive: () => false,
  readLoweredDevices: async () => new Set<string>(),
  saveLoweredDevices: async () => {},
}));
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
vi.mock("@/lib/alerts", () => ({ sendHeatingAlert: h.sendHeatingAlert }));
vi.mock("@/lib/alert-memory", () => ({ reportAlerts: async () => {}, reportCronRun: async () => {} }));
vi.mock("@/lib/heartbeat", () => ({ beat: async () => {} }));
vi.mock("@/lib/redis", () => ({
  getRedis: () => ({ set: async () => "OK" }),
  redisKey: (...p: Array<string | number>) => ["barbusse", ...p].join(":"),
}));
vi.mock("@/lib/heating-state", () => ({
  readOnlineRadiators: async () => ["Radiateur A", "Radiateur B"],
  readPowerCut: async () => null,
  readShedState: async () => null,
  saveHeatingLoad: async () => {},
  recordLoadDay: async () => {},
  saveOnlineRadiators: async () => {},
  savePowerCut: async () => {},
  saveShedState: async () => {},
}));

import { GET as automation } from "@/app/api/cron/heating-automation/route";
import { GET as reset } from "@/app/api/cron/heating-reset/route";

const req = (path: string) => new NextRequest(`https://example.test${path}`, { headers: { authorization: "Bearer x" } });
const runAutomation = () => automation(req("/api/cron/heating-automation"));
const runReset = () => reset(req("/api/cron/heating-reset"));

/** Consignes envoyées à un radiateur pendant le passage. */
const tempsSentTo = (did: string) =>
  h.setDeviceTemperatures.mock.calls.filter(([d]) => d === did).map(([, cft, eco]) => [cft, eco]);

const boost = (until: string): SetpointBoost => ({ cftTemp: 200, until, setAt: EARLIER });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  h.boosts = {};
  h.overrides = {};
  h.attrs = { d1: { cft_temp: 190, eco_temp: 150 }, d2: { cft_temp: 190, eco_temp: 150 } };
  h.situation = "occupied";
  h.zoneMode = "cft";
  h.occupied = true;
  h.refuseTemps = false;
  h.locked = new Set();
  h.onBoostRead = null;
  h.boostReads = 0;
  h.setDeviceMode.mockClear();
  h.setDeviceTemperatures.mockClear();
  h.sendHeatingAlert.mockClear();
});

describe("heating-automation — consigne temporaire en cours", () => {
  it("tenue au lieu d'être ramenée à la zone, l'autre radiateur intact", async () => {
    h.boosts.d1 = boost(LATER);
    h.attrs.d1 = { cft_temp: 200, eco_temp: 150 };
    await runAutomation();
    expect(tempsSentTo("d1")).toEqual([]); // déjà appliquée : rien à reposer, surtout pas 19 °C
    expect(tempsSentTo("d2")).toEqual([]);
    expect(h.boosts.d1).toBeDefined();
  });

  it("reposée si un voyageur l'a baissée", async () => {
    h.boosts.d1 = boost(LATER);
    h.attrs.d1 = { cft_temp: 185, eco_temp: 150 };
    await runAutomation();
    expect(tempsSentTo("d1")).toEqual([[200, 150]]);
  });

  it("cumulée avec un override : le mode forcé et la consigne sont tenus tous les deux", async () => {
    h.overrides.d1 = { mode: "cft", until: LATER, setAt: EARLIER };
    h.boosts.d1 = boost(LATER);
    h.zoneMode = "eco";
    await runAutomation();
    expect(h.setDeviceMode).toHaveBeenCalledWith("d1", "cft");
    expect(tempsSentTo("d1")).toEqual([[200, 150]]);
  });

  it("tenue même si le mode forcé est refusé", async () => {
    h.overrides.d1 = { mode: "cft", until: LATER, setAt: EARLIER };
    h.boosts.d1 = boost(LATER);
    h.setDeviceMode.mockRejectedValueOnce(new Error("Heatzy API error: 500"));
    await runAutomation();
    expect(tempsSentTo("d1")).toEqual([[200, 150]]);
  });

  it("tenue maison vide", async () => {
    h.situation = "vacant";
    h.zoneMode = null;
    h.boosts.d1 = boost(LATER);
    await runAutomation();
    expect(tempsSentTo("d1")).toEqual([[200, 150]]);
  });
});

describe("heating-automation — fin de la consigne temporaire", () => {
  it("échue : zone remise, consigne effacée, une notification", async () => {
    h.boosts.d1 = boost(EARLIER);
    h.attrs.d1 = { cft_temp: 200, eco_temp: 150 };
    await runAutomation();
    expect(tempsSentTo("d1")[0]).toEqual([190, 150]);
    expect(h.boosts.d1).toBeUndefined();
    const ends = h.sendHeatingAlert.mock.calls.filter(([t]) => t.startsWith("Consigne temporaire terminée"));
    expect(ends).toHaveLength(1);
  });

  it("remise refusée sous override : gardée, réessayée au passage suivant, notifiée une fois rendue", async () => {
    h.overrides.d1 = { mode: "cft", until: LATER, setAt: EARLIER };
    h.boosts.d1 = boost(EARLIER);
    h.attrs.d1 = { cft_temp: 200, eco_temp: 150 };
    h.refuseTemps = true;
    await runAutomation();
    expect(h.boosts.d1).toBeDefined(); // pas effacée : sinon plus rien ne la ferait redescendre
    expect(h.sendHeatingAlert.mock.calls.some(([t]) => t.startsWith("Consigne temporaire terminée"))).toBe(false);

    h.refuseTemps = false;
    h.setDeviceTemperatures.mockClear();
    await runAutomation();
    expect(tempsSentTo("d1")[0]).toEqual([190, 150]);
    expect(h.boosts.d1).toBeUndefined();
    expect(h.sendHeatingAlert.mock.calls.filter(([t]) => t.startsWith("Consigne temporaire terminée"))).toHaveLength(1);
  });

  it("échue sous override : n'est plus tenue (pas de 20 °C reposé après la remise)", async () => {
    h.overrides.d1 = { mode: "cft", until: LATER, setAt: EARLIER };
    h.boosts.d1 = boost(EARLIER);
    await runAutomation();
    expect(tempsSentTo("d1")).toEqual([[190, 150]]);
  });
});

describe("heating-automation — le dashboard agit pendant le passage", () => {
  it("consigne annulée après la lecture : pas reposée (sous override, rien ne la redescendrait)", async () => {
    h.overrides.d1 = { mode: "cft", until: LATER, setAt: EARLIER };
    h.boosts.d1 = boost(LATER);
    h.onBoostRead = (n) => {
      if (n === 1) return;
      delete h.boosts.d1; // « Annuler » cliqué après la 1re lecture
    };
    await runAutomation();
    expect(tempsSentTo("d1")).toEqual([]);
  });

  it("consigne neuve posée pendant la remise d'une échue : gardée, pas de « terminée »", async () => {
    h.boosts.d1 = boost(EARLIER);
    h.onBoostRead = (n) => {
      if (n === 3) h.boosts.d1 = boost(LATER); // reposée entre la remise et l'effacement
    };
    await runAutomation();
    expect(h.boosts.d1?.until).toBe(LATER);
    expect(h.sendHeatingAlert.mock.calls.some(([t]) => t.startsWith("Consigne temporaire terminée"))).toBe(false);
  });

  it("radiateur verrouillé, consigne échue : consignes de la zone remises, puis effacée", async () => {
    h.locked = new Set(["d1"]);
    h.boosts.d1 = boost(EARLIER);
    await runAutomation();
    expect(tempsSentTo("d1")).toEqual([[190, 150]]);
    expect(h.boosts.d1).toBeUndefined();
  });
});

describe("heating-reset — consigne temporaire", () => {
  it("séjour : repose une consigne temporaire baissée, ne touche pas un radiateur à la consigne", async () => {
    h.boosts.d1 = boost(LATER);
    h.attrs.d1 = { cft_temp: 190, eco_temp: 150 };
    await runReset();
    expect(tempsSentTo("d1")).toEqual([[200, 150]]);
    expect(tempsSentTo("d2")).toEqual([]);
  });

  it("séjour : laisse une consigne temporaire appliquée", async () => {
    h.boosts.d1 = boost(LATER);
    h.attrs.d1 = { cft_temp: 200, eco_temp: 150 };
    await runReset();
    expect(tempsSentTo("d1")).toEqual([]);
  });

  it("hors séjour : remet la consigne temporaire, pas celle de la zone", async () => {
    h.occupied = false;
    h.boosts.d1 = boost(LATER);
    await runReset();
    expect(tempsSentTo("d1")).toEqual([[200, 150]]);
    expect(tempsSentTo("d2")).toEqual([[190, 150]]);
  });
});
