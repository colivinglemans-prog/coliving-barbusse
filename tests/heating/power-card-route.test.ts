/**
 * `GET /api/dashboard/heating/power` (lot 1.5) : intensité en direct, fraîcheur, délestage d'étage
 * seulement s'il est mesuré, journal du jour. Redis simulé ; données inventées.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { PowerReading } from "@/lib/power-reading";
import type { ShedState } from "@/lib/load-shedding";

const NOW = new Date("2030-01-15T20:30:00Z"); // 21 h 30 à Paris
const h = vi.hoisted(() => ({
  deny: null as Response | null,
  readings: [] as PowerReading[],
  shed: null as ShedState | null,
  dates: [] as string[],
}));

vi.mock("@/lib/auth", () => ({ guard: { deny: async () => h.deny } }));
vi.mock("@/lib/power-reading-state", () => ({ readPowerReadings: async () => h.readings }));
vi.mock("@/lib/power-risk-state", () => ({ readPowerRisk: async () => null, riskActive: () => false }));
vi.mock("@/lib/vacant-cut-state", () => ({ readVacantDecision: async () => null }));
vi.mock("@/lib/heating-state", () => ({ readShedState: async () => h.shed }));
vi.mock("@/lib/power-journal-state", () => ({
  readPowerDays: async (dates: string[]) => {
    h.dates = dates;
    return [{ date: "2030-01-15", maxA: 46.2, maxAt: "2030-01-15T19:14:00Z", shedMinutes: 6, readings: 1290 }];
  },
  readPowerEvents: async () => [{ at: "2030-01-15T19:14:00Z", kind: "shed-on", detail: "46,2 A" }],
}));

import { GET } from "@/app/api/dashboard/heating/power/route";

const call = async () => (await GET(new NextRequest("https://example.test/api/dashboard/heating/power"))).json();
const reading = (minAgo: number, a: number, b = 0, c = 0, shed = false): PowerReading => ({
  at: new Date(NOW.getTime() - minAgo * 60_000).toISOString(),
  a,
  b,
  c,
  peakA: a,
  shed,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  h.deny = null;
  h.readings = [];
  h.shed = null;
});

describe("GET /api/dashboard/heating/power", () => {
  it("refus de la garde rendu tel quel", async () => {
    h.deny = new Response(null, { status: 401 });
    expect((await GET(new NextRequest("https://example.test/api/dashboard/heating/power"))).status).toBe(401);
  });

  it("mesure fraîche : la plus récente, le thermo = B − C, la pointe du quart d'heure", async () => {
    h.readings = [reading(3, 40), reading(0, 38.5, 13.2, 11.9, true)];
    const body = await call();
    expect(body.live).toMatchObject({ a: 38.5, thermoA: 1.3, c: 11.9, shed: true, fresh: true });
    expect(body.peak15A).toBe(40);
    expect(body.today).toMatchObject({ maxA: 46.2, shedMinutes: 6 });
    expect(body.events).toHaveLength(1);
    expect(h.dates).toEqual(["2030-01-15", "2030-01-14", "2030-01-13", "2030-01-12", "2030-01-11", "2030-01-10", "2030-01-09"]);
  });

  it("Shelly muet : la dernière mesure est rendue, marquée non fraîche", async () => {
    h.readings = [reading(10, 20)];
    const body = await call();
    expect(body.live).toMatchObject({ a: 20, fresh: false });
    expect(body.peak15A).toBeNull();
  });

  it("étage délesté : seulement un délestage mesuré en cours", async () => {
    const at = new Date(NOW.getTime() - 5 * 60_000).toISOString();
    h.shed = { zones: ["1er"], next: 2, at, totalW: 0, remainingW: 0, capW: 9000, source: "measured" };
    expect((await call()).floorShed).toEqual(["1er"]);
    h.shed = { ...h.shed, source: undefined };
    expect((await call()).floorShed).toEqual([]);
  });
});
