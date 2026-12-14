/**
 * Annulation des réglages temporaires depuis le dashboard : consigne temporaire (DELETE), verrou
 * qui l'arrête, annulation d'override par zone, confirmation d'un forçage confort étendu. L'autorisation (403 viewer) est testée dans
 * `tests/security/routes.test.ts` : ici l'admin passe. Heatzy et Redis simulés ; données inventées.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SetpointBoost } from "@/lib/heating-boosts";

const NOW = new Date("2026-12-08T11:00:00Z");
const LATER = new Date(NOW.getTime() + 3_600_000).toISOString();

const h = vi.hoisted(() => ({
  boosts: {} as Record<string, SetpointBoost>,
  overrides: {} as Record<string, { mode: string; until: string; setAt: string }>,
  refuseTemps: false,
  guests: 0,
  setDeviceTemperatures: vi.fn(async (_did: string, _cft: number, _eco: number) => {}),
  setDeviceMode: vi.fn(async (_did: string, _mode: string) => {}),
  clearOverride: vi.fn(async (_did: string) => {}),
}));

const ZONE = {
  id: "z1",
  name: "Zone test",
  cftTemp: 190,
  ecoTemp: 150,
  devices: [
    { did: "d1", name: "Radiateur A" },
    { did: "d2", name: "Radiateur B" },
    { did: "d3", name: "Radiateur C" },
  ],
};

vi.mock("@/lib/auth", () => ({ guard: { denyNonAdmin: async () => null } }));
vi.mock("@/lib/heatzy", () => ({
  getFullZoneConfig: async () => ({ zones: [ZONE] }),
  getLockedDevices: async () => new Set<string>(),
  saveLockedDevices: async () => {},
  getLockUntil: async () => null,
  setLockUntil: async () => {},
  getSummerMode: async () => false,
  getOverrides: async () => ({ ...h.overrides }),
  setOverride: async () => {},
  clearOverride: h.clearOverride,
  getBoosts: async () => ({ ...h.boosts }),
  setBoost: async (did: string, b: SetpointBoost) => {
    h.boosts[did] = { ...b };
  },
  clearBoost: async (did: string) => {
    delete h.boosts[did];
  },
  setDeviceMode: h.setDeviceMode,
  setDeviceTemperatures: async (did: string, cft: number, eco: number) => {
    await h.setDeviceTemperatures(did, cft, eco);
    if (h.refuseTemps) throw new Error("Heatzy API error: 500");
  },
  resetTarget: () => ({ mode: "cft", occupied: true }),
}));
vi.mock("@/lib/bookings", () => ({
  getActiveBookings: async () => [],
  countGuests: () => h.guests,
  getBookingsWithArchive: async () => [],
}));
vi.mock("@/lib/stay-hours", () => ({ withStayHours: async <T,>(p: Promise<T>) => p }));

import { DELETE as deleteBoost } from "@/app/api/dashboard/heating/setpoint-boost/route";
import { DELETE as deleteOverride, POST as postOverride } from "@/app/api/dashboard/heating/override/route";
import { POST as postLock } from "@/app/api/dashboard/heating/lock/route";

const del = (path: string) => new NextRequest(`https://example.test${path}`, { method: "DELETE" });
const boost = (): SetpointBoost => ({ cftTemp: 200, until: LATER, setAt: NOW.toISOString() });
const sentTo = (did: string) => h.setDeviceTemperatures.mock.calls.filter(([d]) => d === did).map(([, c, e]) => [c, e]);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  h.boosts = {};
  h.overrides = {};
  h.refuseTemps = false;
  h.guests = 0;
  h.setDeviceTemperatures.mockClear();
  h.setDeviceMode.mockClear();
  h.clearOverride.mockClear();
});

describe("DELETE setpoint-boost", () => {
  it("zone : seuls les radiateurs qui ont une consigne sont remis, puis effacés", async () => {
    h.boosts.d1 = boost();
    const res = await deleteBoost(del("/api/dashboard/heating/setpoint-boost?zoneId=z1"));
    expect(res.status).toBe(200);
    expect(sentTo("d1")).toEqual([[190, 150]]);
    expect(sentTo("d2")).toEqual([]);
    expect(sentTo("d3")).toEqual([]);
    expect(h.boosts.d1).toBeUndefined();
  });

  it("remise refusée : consigne gardée mais échue, pour que le cron la remette", async () => {
    h.boosts.d1 = boost();
    h.refuseTemps = true;
    const res = await deleteBoost(del("/api/dashboard/heating/setpoint-boost?deviceId=d1"));
    expect(await res.json()).toMatchObject({ success: true, refused: ["Radiateur A"] });
    expect(h.boosts.d1).toBeDefined();
    expect(h.boosts.d1.until).toBe(NOW.toISOString());
  });
});

describe("POST lock — verrou sur un radiateur à consigne temporaire", () => {
  const lock = () =>
    postLock(
      new NextRequest("https://example.test/api/dashboard/heating/lock", {
        method: "POST",
        body: JSON.stringify({ deviceId: "d1", lock: true }),
      }),
    );

  it("consigne arrêtée, zone remise, effacée", async () => {
    h.boosts.d1 = boost();
    await lock();
    expect(sentTo("d1")).toEqual([[190, 150]]);
    expect(h.boosts.d1).toBeUndefined();
  });

  it("remise refusée : consigne échue, laissée au cron", async () => {
    h.boosts.d1 = boost();
    h.refuseTemps = true;
    await lock();
    expect(h.boosts.d1?.until).toBe(NOW.toISOString());
  });
});

describe("DELETE override par zone", () => {
  it("seuls les radiateurs forcés sont annulés et remis au mode du moment", async () => {
    h.overrides.d2 = { mode: "cft", until: LATER, setAt: NOW.toISOString() };
    const res = await deleteOverride(del("/api/dashboard/heating/override?zoneId=z1"));
    expect(res.status).toBe(200);
    expect(h.clearOverride.mock.calls.map(([d]) => d)).toEqual(["d2"]);
    expect(h.setDeviceMode.mock.calls.map(([d]) => d)).toEqual(["d2"]);
  });
});

describe("POST override — forçage confort sur 5 radiateurs ou plus (lot 1.4)", () => {
  const post = (body: Record<string, unknown>) =>
    postOverride(
      new NextRequest("https://example.test/api/dashboard/heating/override", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    );
  const twoOthers = () => {
    h.overrides.x1 = { mode: "cft", until: LATER, setAt: NOW.toISOString() };
    h.overrides.x2 = { mode: "cft", until: LATER, setAt: NOW.toISOString() };
  };

  it("voyageurs là, 5 au total : 409 avec l'avertissement, rien de posé", async () => {
    h.guests = 12;
    twoOthers();
    const res = await post({ zoneId: "z1", mode: "cft", hours: 2 });
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json).toMatchObject({ needsConfirm: true, count: 5 });
    expect(json.error).toContain("Risque de disjonction");
    expect(h.setDeviceMode).not.toHaveBeenCalled();
  });

  it("confirmé : posé", async () => {
    h.guests = 12;
    twoOthers();
    const res = await post({ zoneId: "z1", mode: "cft", hours: 2, confirm: true });
    expect(res.status).toBe(200);
    expect(h.setDeviceMode).toHaveBeenCalledTimes(3);
  });

  it("maison vide, ou éco : pas de confirmation", async () => {
    twoOthers();
    expect((await post({ zoneId: "z1", mode: "cft", hours: 2 })).status).toBe(200);
    h.guests = 12;
    expect((await post({ zoneId: "z1", mode: "eco", hours: 2 })).status).toBe(200);
  });
});
