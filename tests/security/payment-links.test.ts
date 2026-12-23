/**
 * Liens de paiement Stripe : admin seulement, même origine pour écrire, réservation de la maison,
 * et aucun appel Stripe sans la clé dédiée. Stripe, Beds24 et Redis simulés ; données inventées.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({
  hash: new Map<string, string>(),
  booking: { id: 1000001, propertyId: 303771, arrival: "2027-01-08", departure: "2027-01-10", status: "confirmed" } as Record<string, unknown>,
  stripeCalls: [] as string[],
  sessions: [] as Array<{ status: string; payment_status: string; created: number }>,
}));

vi.mock("@/lib/redis", () => ({
  hasRedis: () => true,
  redisKey: (...p: Array<string | number>) => ["barbusse", ...p].join(":"),
  getRedis: () => ({
    hgetall: async () => Object.fromEntries(h.hash),
    hset: async (_k: string, v: Record<string, string>) => {
      for (const [f, val] of Object.entries(v)) h.hash.set(f, val);
    },
  }),
}));
vi.mock("@/lib/beds24", () => ({ getBookingById: async () => h.booking }));
vi.mock("stripe", () => ({
  default: class {
    products = { create: async () => (h.stripeCalls.push("products.create"), { id: "prod_test" }) };
    prices = { create: async () => (h.stripeCalls.push("prices.create"), { id: "price_test" }) };
    paymentLinks = {
      create: async (p: { restrictions: unknown; metadata: unknown }) => {
        h.stripeCalls.push(`paymentLinks.create ${JSON.stringify(p.restrictions)} ${JSON.stringify(p.metadata)}`);
        return { id: "plink_test1", url: "https://buy.stripe.com/test_1" };
      },
      update: async (id: string, p: { active: boolean }) => (h.stripeCalls.push(`paymentLinks.update ${id} ${p.active}`), {}),
    };
    checkout = {
      sessions: { list: async () => (h.stripeCalls.push("sessions.list"), { data: h.sessions }) },
    };
  },
}));

import { auth, COOKIE_NAME } from "@/lib/auth";
import { DELETE, GET, POST } from "@/app/api/dashboard/bookings/[id]/payment-links/route";
import { validateLinkInput } from "@/lib/stripe-links";

const url = "/api/dashboard/bookings/1000001/payment-links";
const params = { params: Promise.resolve({ id: "1000001" }) };

async function req(
  path: string,
  role: "admin" | "viewer" | null,
  init: { method?: string; body?: unknown; origin?: string | null } = {},
) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.origin !== null) headers.origin = init.origin ?? "https://example.test";
  if (role) headers.cookie = `${COOKIE_NAME}=${await auth.createToken(role)}`;
  return new NextRequest(`https://example.test${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}
const body = { label: "Départ tardif — dimanche 10/01", amount: 200, kind: "late-checkout" };

beforeEach(() => {
  h.hash.clear();
  h.stripeCalls = [];
  h.sessions = [];
  h.booking = { ...h.booking, propertyId: 303771, status: "confirmed" };
  process.env.DASHBOARD_SECRET = "secret-de-test-assez-long-pour-hs256-0000";
  process.env.STRIPE_PAYMENT_LINKS_KEY = "rk_test_invente";
});

describe("portes", () => {
  it("viewer 403, anonyme 401, sans rien créer", async () => {
    expect((await GET(await req(url, "viewer"), params)).status).toBe(403);
    expect((await POST(await req(url, "viewer", { method: "POST", body }), params)).status).toBe(403);
    expect((await POST(await req(url, null, { method: "POST", body }), params)).status).toBe(401);
    expect((await DELETE(await req(`${url}?link=plink_x`, "viewer", { method: "DELETE" }), params)).status).toBe(403);
    expect(h.stripeCalls).toEqual([]);
  });

  it("écriture d'une autre origine ou sans origine : 403", async () => {
    expect((await POST(await req(url, "admin", { method: "POST", body, origin: "https://ailleurs.test" }), params)).status).toBe(403);
    expect((await POST(await req(url, "admin", { method: "POST", body, origin: null }), params)).status).toBe(403);
    expect(h.stripeCalls).toEqual([]);
  });

  it("sans la clé dédiée : 503 et aucun appel Stripe (pas de repli sur la clé de lecture)", async () => {
    delete process.env.STRIPE_PAYMENT_LINKS_KEY;
    process.env.STRIPE_SECRET_KEY = "rk_test_lecture";
    expect((await POST(await req(url, "admin", { method: "POST", body }), params)).status).toBe(503);
    expect((await GET(await req(url, "admin"), params)).status).toBe(503);
    expect(h.stripeCalls).toEqual([]);
  });

  it("autre propriété ou annulée : 404 sans appel Stripe", async () => {
    h.booking = { ...h.booking, propertyId: 310268 };
    expect((await POST(await req(url, "admin", { method: "POST", body }), params)).status).toBe(404);
    h.booking = { ...h.booking, propertyId: 303771, status: "cancelled" };
    expect((await POST(await req(url, "admin", { method: "POST", body }), params)).status).toBe(404);
    expect(h.stripeCalls).toEqual([]);
  });
});

describe("admin", () => {
  it("crée un lien à usage unique, le liste en attente puis payé, le désactive", async () => {
    const res = await POST(await req(url, "admin", { method: "POST", body }), params);
    expect(res.status).toBe(200);
    expect((await res.json()).link).toMatchObject({ id: "plink_test1", amountCents: 20000, kind: "late-checkout", status: "open" });
    expect(h.stripeCalls).toContain(
      'paymentLinks.create {"completed_sessions":{"limit":1}} {"bookingId":"1000001","kind":"late-checkout"}',
    );

    let list = await (await GET(await req(url, "admin", { origin: null }), params)).json();
    expect(list.links[0].status).toBe("open");

    h.sessions = [{ status: "complete", payment_status: "paid", created: 1798761600 }];
    list = await (await GET(await req(url, "admin", { origin: null }), params)).json();
    expect(list.links[0]).toMatchObject({ status: "paid", paidAt: "2027-01-01T00:00:00.000Z" });

    expect((await DELETE(await req(`${url}?link=plink_test1`, "admin", { method: "DELETE" }), params)).status).toBe(200);
    expect(h.stripeCalls).toContain("paymentLinks.update plink_test1 false");
    expect(JSON.parse(h.hash.get("plink_test1")!).active).toBe(false);
  });

  it("lien d'une autre réservation ou mal formé : 404 / 400", async () => {
    expect((await DELETE(await req(`${url}?link=plink_inconnu`, "admin", { method: "DELETE" }), params)).status).toBe(404);
    expect((await DELETE(await req(`${url}?link=x`, "admin", { method: "DELETE" }), params)).status).toBe(400);
  });
});

describe("validateLinkInput", () => {
  it("bornes du libellé et du montant", () => {
    expect(validateLinkInput({ label: "ab", amount: 10 }).ok).toBe(false);
    expect(validateLinkInput({ label: "x".repeat(81), amount: 10 }).ok).toBe(false);
    expect(validateLinkInput({ label: "Lit", amount: 0.5 }).ok).toBe(false);
    expect(validateLinkInput({ label: "Lit", amount: 2000.01 }).ok).toBe(false);
    expect(validateLinkInput({ label: "Lit", amount: 12.345 }).ok).toBe(false);
    expect(validateLinkInput({ label: "Lit", amount: "10" }).ok).toBe(false);
    expect(validateLinkInput({ label: "  Lit  bébé ", amount: 19.9 })).toEqual({
      ok: true,
      value: { label: "Lit bébé", amountCents: 1990, kind: "other" },
    });
  });
});
