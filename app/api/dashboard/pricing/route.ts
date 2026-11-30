import { NextRequest, NextResponse } from "next/server";
import { addDays } from "@sejour/socle/lib/dates";
import { todayParis } from "@sejour/socle/lib/time";
import { guard } from "@/lib/auth";
import { getStays } from "@/lib/bookings";
import { LE_MANS_EVENTS } from "@/lib/events";
import { buildPricingPayload, referenceForDashboard, type TargetMap } from "@/lib/pricing/dashboard-payload";
import { CUTOVER_REF } from "@/lib/pricing/cutover-ref";
import { CUTOVER } from "@/lib/pricing/cutover";
import { getBeyondCalendarFromWitness } from "@/lib/pricing/beyond-witness";
import { buildTargets, lastPushRun, referenceProblems } from "@/lib/pricing/push";
import { computeEnginePrices } from "@/lib/pricing/engine";
import { compareEngine } from "@/lib/pricing/engine-comparison";
import { ENGINE_CONFIG } from "@/lib/pricing/engine-config";
import { loadShadows, loadSnapshots } from "@/lib/pricing/snapshot";
import { buildWeeklyReport } from "@/lib/pricing/weekly-report";

/**
 * Données de la page `/dashboard/pricing` — **administrateur seulement**, lecture seule.
 *
 * Trois portes, comme les autres routes financières : le proxy (la route n'est **pas** dans
 * `allowedPaths`, et ne doit jamais y être), `denyNonAdmin` ici, et une projection en liste
 * blanche des réservations (`PricingBookingItem`).
 *
 * Si la photo du jour manque (page ouverte avant le cron, ou cron en échec), on retombe sur la
 * dernière présente dans les 8 derniers jours ; la réponse dit laquelle (`snapshotDate`).
 *
 * `?today=YYYY-MM-DD` permet de relire la page à une date passée.
 */
const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: NextRequest) {
  const refus = await guard.denyNonAdmin(request);
  if (refus) return refus;

  const requested = request.nextUrl.searchParams.get("today");
  const today = requested && /^\d{4}-\d{2}-\d{2}$/.test(requested) ? requested : todayParis();

  try {
    const [snapshots, shadows, stays] = await Promise.all([
      loadSnapshots(today, 8),
      loadShadows(today, 8),
      getStays({
        departureFrom: `${Number(today.slice(0, 4)) - 1}-01-01`,
        arrivalTo: addDays(today, 400),
      }),
    ]);

    const latest = [...snapshots].reverse().find((s) => s.snapshot);
    if (!latest?.snapshot) {
      return NextResponse.json(
        { error: "Aucune photo des prix sur les 8 derniers jours." },
        { status: 404, headers: NO_STORE },
      );
    }
    const snapDate = latest.date;
    const shadow = shadows.find((s) => s.date === snapDate)?.shadow ?? null;

    const report = buildWeeklyReport({ today: snapDate, snapshots, stays, events: LE_MANS_EVENTS });
    const comparison = compareEngine({
      today: snapDate,
      snapshots,
      shadows,
      events: LE_MANS_EVENTS,
      config: ENGINE_CONFIG,
    });

    const engine = computeEnginePrices({
      today: snapDate,
      nights: Object.fromEntries(
        Object.entries(latest.snapshot.days).map(([d, v]) => [d, v[2] === 1]),
      ),
      events: LE_MANS_EVENTS,
      config: ENGINE_CONFIG,
    });
    const reasons = Object.fromEntries(Object.entries(engine).map(([d, n]) => [d, n.reasons]));

    // Ce que l'envoi écrira (prix forcés, baisses, rampe compris), reconstitué sur la photo du jour
    // avec la même règle de référence que l'envoi. Seulement pour la photo du jour, pas en relecture
    // d'une date passée ni sur une photo de repli (relecture Fable du 30/11).
    const lastRun = await lastPushRun().catch(() => null);
    const ref = referenceForDashboard(latest.snapshot, CUTOVER_REF);
    const showTargets = !requested && snapDate === todayParis();
    let targets: TargetMap | null = null;
    if (showTargets) {
      const calendar = Object.fromEntries(
        Object.entries(latest.snapshot.days).map(([d, [price, minStay, available]]) => [
          d,
          { price, minStay, available: available === 1 },
        ]),
      );
      targets = buildTargets(snapDate, calendar, Object.keys(calendar).length, {
        ref,
        markdownSteps: Object.fromEntries((lastRun?.markdown ?? []).map((b) => [b.id, b.step])),
      });
    }
    const suggested = await getBeyondCalendarFromWitness(snapDate).catch(() => ({}));

    const payload = buildPricingPayload({
      today,
      snapshot: latest.snapshot,
      shadow,
      stays,
      events: LE_MANS_EVENTS,
      config: ENGINE_CONFIG,
      report,
      comparison,
      reasons,
      trend: [],
      targets,
      suggested,
      quarantined: lastRun?.quarantined?.map((q) => q.date) ?? [],
      cutover: {
        lastOutcome: lastRun?.outcome ?? null,
        lastMode: lastRun?.mode ?? null,
        lastAt: lastRun?.at ?? null,
        reference: ref ? (ref.provisional ? `${ref.date} (provisoire)` : ref.date) : null,
        referenceProblems: snapDate >= CUTOVER.startedOn ? referenceProblems(ref, snapDate) : [],
      },
    });
    return NextResponse.json(payload, { headers: NO_STORE });
  } catch (err) {
    console.error("[dashboard/pricing]", err);
    return NextResponse.json(
      { error: "Les données de pricing sont indisponibles pour le moment." },
      { status: 500, headers: NO_STORE },
    );
  }
}
