import { NextRequest, NextResponse } from "next/server";
import { verifyCronAuth } from "@sejour/socle/lib/cron-auth";
import { getWaterHeaterStatus, getWaterHeaterProfile, keepManualBoost } from "@/lib/cozytouch";
import { readBoostSince } from "@/lib/water-heater-log";
import { boostIsPlanned, plannedActive } from "@/lib/water-heater-planned";
import { readHeaterKick, readPlannedBoost } from "@/lib/water-heater-planned-state";
import { kickInProgress } from "@/lib/water-heater-kick";
import { getBookingsAround, waterHeaterGuests } from "@/lib/bookings";
import { withStayHours } from "@/lib/stay-hours";
import { sendWaterHeaterAlert } from "@/lib/alerts";
import { reportAlerts, reportCronRun } from "@/lib/alert-memory";
import { waterHeaterIssues } from "@/lib/water-heater-health";
import { todayParis, currentHourParis, nowParis, tomorrowParis } from "@sejour/socle/lib/time";
import { beat } from "@/lib/heartbeat";

/**
 * Contrôle du ballon, toutes les 2 h. Les constats viennent de `waterHeaterIssues` et passent par
 * la règle commune des alertes (`reportAlerts`, état `barbusse:alert:water-heater-health`) :
 * - un constat ne part que s'il était déjà là au contrôle précédent — une bascule que
 *   l'automation, lancée à la même minute, est en train d'appliquer ne survit pas ;
 * - une seule fois tant qu'il dure (il repartait toutes les 2 h jusqu'au 2026-11-10) ;
 * - le retour à la normale part en priorité 1.
 *
 * La chauffe (PAC à l'arrêt, thermo arrêté) n'est plus contrôlée ici : `water-heater-automation`
 * la surveille toutes les 15 min depuis le 06/12/2026.
 */
const LABEL = "Contrôle du ballon";

// Trois lectures (réservations, ballon, date du boost) : < 8 s mesurés.
export const maxDuration = 30;

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const today = todayParis();
    const currentHour = currentHourParis();

    const now = new Date();
    const [bookings, status, boostSince, planned, kick] = await Promise.all([
      // Mêmes voyageurs que l'automation, préchauffe dès 12 h la veille comprise (`waterHeaterGuests`).
      withStayHours(getBookingsAround(today, tomorrowParis())),
      getWaterHeaterStatus(),
      readBoostSince(),
      readPlannedBoost(),
      readHeaterKick(),
    ]);

    const guests = waterHeaterGuests(bookings, today, tomorrowParis(), currentHour);
    const profile = getWaterHeaterProfile(guests);
    // Marche forcée planifiée en cours (recharge de l'après-midi) : boost, mode et consigne figés par
    // l'automation, excusés comme une marche forcée lancée à la main ; de même pendant une relance
    // automatique (`manualEcoInactive` puis marche forcée, `lib/water-heater-kick.ts`).
    const manualBoost =
      plannedActive(planned) ||
      kickInProgress(kick ?? null) || (!boostIsPlanned(planned, boostSince) && keepManualBoost(status, boostSince, now));
    const issues = waterHeaterIssues(guests, currentHour, nowParis().getMinutes(), status, { manualBoost });

    const alert = await reportAlerts(
      "water-heater-health",
      issues.map((i) => ({ id: i.id, priority: 4, line: i.message })),
      sendWaterHeaterAlert,
      {
        title: (c) => `${c.length} alerte(s) ballon thermodynamique`,
        intro: `Constaté à deux contrôles de suite, le dernier le ${today} à ${nowParis().toLocaleTimeString("fr-FR")}. Profil attendu : ${profile} (${guests} personne(s)).`,
        recoveredTitle: "Ballon thermodynamique : retour à la normale",
        recoveredBody: "Plus aucun écart constaté sur le ballon.",
      },
    );
    await beat("water-heater-health", "ok");
    await reportCronRun("water-heater-health", LABEL, sendWaterHeaterAlert, null).catch(() => {});

    return NextResponse.json({
      success: true,
      profile,
      guests,
      status: {
        middleTemperature: status.middleTemperature,
        mode: status.mode,
        targetTemperature: status.targetTemperature,
        boostActive: status.boostActive,
        bottomTemperature: status.bottomTemperature,
        isAvailable: status.isAvailable,
      },
      issues: issues.map((i) => i.id),
      alert,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    await beat("water-heater-health", "error");
    await reportCronRun("water-heater-health", LABEL, sendWaterHeaterAlert, message).catch(() => {});
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
