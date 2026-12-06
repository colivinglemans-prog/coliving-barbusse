import { NextRequest, NextResponse } from "next/server";
import { getWaterHeaterStatus } from "@/lib/cozytouch";
import { guard } from "@/lib/auth";
import { isPeak } from "@/lib/cozytouch";
import { PEAK_ABSENCE } from "@/lib/electrical-budget";
import { dailyHeatingHours, readWaterHeaterLog } from "@/lib/water-heater-log";
import { nowParis } from "@sejour/socle/lib/time";

/** Jours affichés dans le tableau PAC / appoint (le journal en garde 60). */
const DAILY_DAYS = 14;

export async function GET(request: NextRequest) {
  const refus = await guard.deny(request, ["admin", "viewer"]);
  if (refus) return refus;

  try {
    const [status, log] = await Promise.all([
      getWaterHeaterStatus(),
      // Une entrée par heure au moins, plus une par commande : 15 jours tiennent dans 500 lignes.
      readWaterHeaterLog(500),
    ]);

    // Plus d'états bruts Cozytouch dans la réponse (2026-11-20) : le bloc de diagnostic
    // temporaire les servait au viewer, alors que la page n'en lisait rien.
    // Heure de pic : le thermo est en Absence, à 9 kVA seulement (`PEAK_ABSENCE`).
    const paris = nowParis();
    const peak = isPeak(paris.getHours(), paris.getMinutes());

    return NextResponse.json({
      status,
      peak,
      peakAbsence: PEAK_ABSENCE,
      // Heures de PAC et d'appoint par jour (06/12/2026) : la PAC fait-elle son travail ?
      daily: dailyHeatingHours(log, DAILY_DAYS),
      seriesNote:
        "Le ballon thermodynamique préchauffe l'eau en amont du ballon classique. La température affichée est celle du ballon thermo.",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
