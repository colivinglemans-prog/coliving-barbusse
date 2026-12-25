import { NextRequest, NextResponse } from "next/server";
import { guard } from "@/lib/auth";
import { summarizeReadings, MEASURED_RULES, FLOOR_SHED_RULES } from "@/lib/power-reading";
import { readPowerReadings } from "@/lib/power-reading-state";
import { parisDate } from "@/lib/power-journal";
import { readPowerDays, readPowerEvents } from "@/lib/power-journal-state";
import { readPowerRisk, riskActive } from "@/lib/power-risk-state";
import { readShedState } from "@/lib/heating-state";
import { measuredShedActive } from "@/lib/load-shedding";
import { vacantCutForShelly, vacantCutMode } from "@/lib/vacant-cut";
import { readVacantDecision } from "@/lib/vacant-cut-state";

/**
 * Carte « Délestage » de la page Chauffage (lot 1.5) : intensité en direct, état du délestage,
 * maximum du jour, événements du jour et 7 derniers jours. Lecture seule, **admin et viewer**
 * (préfixe `/api/dashboard/heating` dans `allowedPaths`) : aucune donnée de voyageur.
 */
export const dynamic = "force-dynamic";

/** Seuils affichés sur la jauge : ceux du script du Shelly et du site. */
const THRESHOLDS = {
  shellyCutA: 45,
  siteA: MEASURED_RULES.enterA,
  floorA: FLOOR_SHED_RULES.enterA,
  backA: MEASURED_RULES.stayA,
} as const;

/** Les `n` derniers jours de Paris, aujourd'hui en tête. */
function lastDays(today: string, n: number): string[] {
  const base = Date.parse(`${today}T12:00:00Z`);
  return Array.from({ length: n }, (_, i) => new Date(base - i * 86_400_000).toISOString().slice(0, 10));
}

export async function GET(request: NextRequest) {
  const refus = await guard.deny(request, ["admin", "viewer"]);
  if (refus) return refus;

  const now = new Date();
  const today = parisDate(now);
  const [readings, risk, shedState, days, events, vacantDecision] = await Promise.all([
    readPowerReadings(),
    readPowerRisk(),
    readShedState(),
    readPowerDays(lastDays(today, 7)),
    readPowerEvents(today),
    readVacantDecision(),
  ]);
  const vacantMode = vacantCutMode(process.env.VACANT_CUT_MODE);
  const summary = summarizeReadings(readings, now);
  const last = [...readings].sort((x, y) => Date.parse(y.at) - Date.parse(x.at))[0] ?? null;

  return NextResponse.json(
    {
      live: last && {
        a: last.a,
        // Rangée du bas hors 300 L : thermo, mais aussi entrée, box, lave-linge et sèche-linge
        // (précision de l'hôte du 25/12/2026) — jamais « le thermo » seul.
        rowA: Math.max(0, Math.round((last.b - last.c) * 100) / 100),
        c: last.c,
        shed: last.shed,
        vacant: last.vacant === true,
        at: last.at,
        fresh: summary !== null,
      },
      peak15A: summary?.peakA ?? null,
      risk: riskActive(risk, now) && risk ? { source: risk.source, reasons: risk.reasons, since: risk.since } : null,
      floorShed: measuredShedActive(shedState, now) ? shedState!.zones : [],
      thresholds: THRESHOLDS,
      // Coupure maison vide (lot 1.6) : ce que le site demande, et le mode. Le Shelly dit, lui,
      // s'il l'applique (`live.vacant`, script v3).
      vacant: {
        mode: vacantMode,
        planned: vacantMode !== "off" && vacantDecision?.cut === true,
        sent: vacantCutForShelly(vacantDecision, vacantMode, now),
        until: vacantDecision?.until ?? null,
        nextArrival: vacantDecision?.nextArrival ?? null,
      },
      today: days.find((d) => d.date === today) ?? null,
      events,
      days,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
