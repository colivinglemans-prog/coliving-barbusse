/**
 * `POST /api/power/reading` (lot 1.B) : secret exigé, rien d'écrit sur un refus, corps validé,
 * jamais renvoyé. Redis simulé ; secret et mesures inventés.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const h = vi.hoisted(() => ({ saved: [] as unknown[], fail: false, redis: true }));

vi.mock("@/lib/redis", () => ({ hasRedis: () => h.redis }));
vi.mock("@/lib/power-reading-state", () => ({
  savePowerReading: async (r: unknown) => {
    if (h.fail) throw new Error("upstash down");
    h.saved.push(r);
  },
}));

import { POST } from "@/app/api/power/reading/route";

const SECRET = "secret-de-test-0123456789";
const BODY = { a: 31.2, b: 12.1, c: 11.9, peakA: 38, shed: false };

const call = (body: unknown, secret: string | null = SECRET) =>
  POST(
    new NextRequest("https://example.test/api/power/reading", {
      method: "POST",
      headers: { "content-type": "application/json", ...(secret === null ? {} : { "x-power-secret": secret }) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

beforeEach(() => {
  vi.stubEnv("SHELLY_PUSH_SECRET", SECRET);
  h.saved = [];
  h.fail = false;
  h.redis = true;
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/power/reading", () => {
  it("mesure valide : enregistrée, réponse sans le corps", async () => {
    const res = await call(BODY);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(h.saved).toHaveLength(1);
    expect(h.saved[0]).toMatchObject(BODY);
  });

  it("secret retiré des blancs de bord, comme le webhook Beds24", async () => {
    vi.stubEnv("SHELLY_PUSH_SECRET", `${SECRET}\n`);
    expect((await call(BODY)).status).toBe(200);
  });

  it.each([
    ["sans en-tête", null],
    ["mauvais secret", "nope"],
  ])("%s : 401, rien d'écrit", async (_l, secret) => {
    expect((await call(BODY, secret)).status).toBe(401);
    expect(h.saved).toHaveLength(0);
  });

  it("secret non configuré (preview) : 401, rien d'écrit", async () => {
    vi.stubEnv("SHELLY_PUSH_SECRET", "");
    expect((await call(BODY)).status).toBe(401);
    expect((await call(BODY, "")).status).toBe(401);
    expect(h.saved).toHaveLength(0);
  });

  it("JSON illisible ou mesure invalide : 400", async () => {
    expect((await call("{pas du json")).status).toBe(400);
    expect((await call({ ...BODY, a: -3 })).status).toBe(400);
    expect(h.saved).toHaveLength(0);
  });

  it("corps trop gros : 413", async () => {
    expect((await call({ ...BODY, pad: "x".repeat(3000) })).status).toBe(413);
  });

  it("Redis absent ou en panne : 503", async () => {
    h.redis = false;
    expect((await call(BODY)).status).toBe(503);
    h.redis = true;
    h.fail = true;
    expect((await call(BODY)).status).toBe(503);
  });
});
