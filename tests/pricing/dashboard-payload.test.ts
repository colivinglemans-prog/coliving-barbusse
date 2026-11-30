import { describe, expect, it } from "vitest";
import { buildPricingPayload, referenceForDashboard, type TargetMap } from "@/lib/pricing/dashboard-payload";
import { buildTargets } from "@/lib/pricing/push";
import { ENGINE_CONFIG } from "@/lib/pricing/engine-config";
import type { PriceSnapshot } from "@/lib/pricing/snapshot";
import type { WeeklyReport } from "@/lib/pricing/weekly-report";

/** Page Pricing : l'envoi reconstitué, en price1, comparé au témoin Beyond. Données inventées. */

const snapshot = (date: string): PriceSnapshot => ({
  date,
  takenAt: `${date}T05:00:00Z`,
  days: {
    "2027-06-30": [2_195, 4, 1], // Classic, séjour minimum 4 : remise −8 % compensée
    "2027-07-01": [2_249, 4, 1],
    "2027-01-12": [420, 2, 1],
    "2027-01-13": [420, 2, 0],
  },
});

const report = { bookings: [], events: [], revenue: {}, sold: { nights: 0 }, activity: {} } as unknown as WeeklyReport;

function payload(snap: PriceSnapshot, targets: TargetMap | null, suggested: Record<string, number | null> = {}) {
  return buildPricingPayload({
    today: snap.date,
    snapshot: snap,
    shadow: null,
    stays: [],
    events: [],
    config: ENGINE_CONFIG,
    report,
    comparison: null,
    reasons: {},
    trend: [],
    targets,
    suggested,
    quarantined: ["2027-01-12"],
    cutover: { lastOutcome: "dry", lastMode: "dry", lastAt: null, reference: null, referenceProblems: [] },
  });
}

describe("page Pricing : envoi du moteur", () => {
  it("l'envoi s'affiche en price1 (÷ 0,92 dès 4 nuits), comme le prix publié", () => {
    const p = payload(snapshot("2026-11-30"), { "2027-06-30": { price: 2_019, minStay: 4, source: "override" } });
    const row = p.nights.find((n) => n[0] === "2027-06-30")!;
    expect(row[8]).toBe(2_195);
    expect(row[10]).toBe("override");
  });

  it("verdict contre le témoin Beyond, sinon contre le prix publié ; nuits vendues exclues", () => {
    const targets: TargetMap = {
      "2027-01-12": { price: 460, minStay: 2, source: "ramp" },
      "2027-01-13": { price: 900, minStay: 2, source: "engine" }, // vendue : ignorée
    };
    const withWitness = payload(snapshot("2026-11-30"), targets, { "2027-01-12": 450 }).cutover.verdict!;
    expect(withWitness).toMatchObject({ against: "beyond", nights: 1, within10Pct: 1 });
    const noWitness = payload(snapshot("2026-11-30"), targets).cutover.verdict!;
    expect(noWitness).toMatchObject({ against: "published", nights: 1, within10Pct: 1, bySource: { ramp: 1 } });
  });

  it("une nuit en quarantaine est marquée", () => {
    const p = payload(snapshot("2026-11-30"), { "2027-01-12": { price: 460, minStay: 2, source: "ramp" } });
    expect(p.nights.find((n) => n[0] === "2027-01-12")![12]).toBe(1);
  });

  it("sans cibles (photo de repli, relecture) : pas de courbe ni de verdict", () => {
    const p = payload(snapshot("2026-11-30"), null);
    expect(p.cutover).toMatchObject({ targetsShown: false, verdict: null });
  });

  it("référence : fichier rempli ; sinon photo provisoire avant le 01/12 seulement", () => {
    const empty = { date: null, nights: {} };
    expect(referenceForDashboard(snapshot("2026-11-30"), empty)?.provisional).toBe(true);
    expect(referenceForDashboard(snapshot("2026-12-01"), empty)).toBeNull();
    const file = { date: "2026-11-30", nights: { "2027-01-12": [420, 2] as [number, number] } };
    expect(referenceForDashboard(snapshot("2026-12-02"), file)).toBe(file);
  });

  it("bascule : started selon la date de la photo", () => {
    expect(payload(snapshot("2026-11-30"), null).cutover.started).toBe(false);
    expect(payload(snapshot("2026-12-01"), null).cutover.started).toBe(true);
  });

  it("équivalence : la photo vue comme calendrier donne les mêmes cibles que le calendrier", () => {
    const snap = snapshot("2026-11-30");
    const calendar = Object.fromEntries(
      Object.entries(snap.days).map(([d, [price, minStay, a]]) => [d, { price, minStay, available: a === 1 }]),
    );
    const a = buildTargets("2026-11-30", calendar, 30);
    const b = buildTargets("2026-11-30", { ...calendar }, 30);
    expect(a).toEqual(b);
  });
});
