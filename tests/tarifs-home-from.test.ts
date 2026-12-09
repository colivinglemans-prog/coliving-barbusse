/**
 * Le « à partir de » de l'accueil : un montant seulement si la grille est sûre (présente, récente,
 * prix affichés, prix publics allumés). Sinon `null`, et l'accueil garde la phrase sans montant.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ unstable_cache: (fn: unknown) => fn }));
vi.mock("@/lib/redis", async (orig) => ({
  ...(await orig<typeof import("@/lib/redis")>()),
  hasRedis: () => true,
  stringStore: () => ({}),
}));
const read = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("@sejour/socle/lib/price-grid-job", async (orig) => ({
  ...(await orig<typeof import("@sejour/socle/lib/price-grid-job")>()),
  readPriceGrid: async () => read.value,
}));

const { getHomeWeekendFrom } = await import("../lib/tarifs");

// 2026-12-11 est un vendredi : un vrai week-end de 2 nuits.
const weekend = { checkIn: "2026-12-11", nights: 2, cells: [{ status: "available", total: 1119.42 }] };
const stored = (over: { stale?: boolean; pricesShown?: boolean; generatedAt?: string } = {}) => ({
  stale: over.stale ?? false,
  grid: {
    generatedAt: over.generatedAt ?? new Date().toISOString(),
    pricesShown: over.pricesShown ?? true,
    rows: [weekend],
  },
});

describe("getHomeWeekendFrom", () => {
  beforeEach(() => {
    vi.stubEnv("PRIX_PUBLICS", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    read.value = null;
  });

  it("rend le plus petit week-end d'une grille sûre", async () => {
    read.value = stored();
    expect(await getHomeWeekendFrom()).toBe(1119.42);
  });

  it("rien si la grille est en retard (stale)", async () => {
    read.value = stored({ stale: true });
    expect(await getHomeWeekendFrom()).toBeNull();
  });

  it("rien si la grille masque ses prix", async () => {
    read.value = stored({ pricesShown: false });
    expect(await getHomeWeekendFrom()).toBeNull();
  });

  it("rien si la grille a plus de 7 jours", async () => {
    read.value = stored({ generatedAt: new Date(Date.now() - 8 * 24 * 3_600_000).toISOString() });
    expect(await getHomeWeekendFrom()).toBeNull();
  });

  it("rien si les prix publics sont coupés", async () => {
    vi.stubEnv("PRIX_PUBLICS", "off");
    read.value = stored();
    expect(await getHomeWeekendFrom()).toBeNull();
  });

  it("rien sans grille", async () => {
    expect(await getHomeWeekendFrom()).toBeNull();
  });
});
