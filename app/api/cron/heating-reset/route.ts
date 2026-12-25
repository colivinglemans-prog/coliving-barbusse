import { activeOverrides } from "@/lib/heating-overrides";
import { zoneWithBoost } from "@/lib/heating-boosts";
import { NextRequest, NextResponse } from "next/server";
import { verifyCronAuth } from "@sejour/socle/lib/cron-auth";
import {
  getFullZoneConfig,
  getLockedDevices,
  getOverrides,
  getBoosts,
  setDeviceMode,
  setDeviceTemperatures,
  getDeviceStatus,
  getSummerMode,
} from "@/lib/heatzy";
import { resetTarget } from "@/lib/heating-schedule";
import { earlyComfortZones } from "@/lib/heating-preheat-state";
import { getActiveBookings } from "@/lib/bookings";
import { withStayHours } from "@/lib/stay-hours";
import { sendHeatingAlert } from "@/lib/alerts";
import { reportCronRun } from "@/lib/alert-memory";
import { todayParis, nowParis } from "@sejour/socle/lib/time";
import { readPowerCut, readShedState } from "@/lib/heating-state";
import { activeShedZones } from "@/lib/load-shedding";
import { beat } from "@/lib/heartbeat";
import { zoneForRisk } from "@/lib/power-risk";
import { readPowerRisk, riskActive } from "@/lib/power-risk-state";

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Même boucle que l'automation sur 15 radiateurs, ~13 s mesurés le 2026-11-15.
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    if (await getSummerMode()) {
      await beat("heating-reset", "ok");
      await reportCronRun("heating-reset", "Reset du chauffage", sendHeatingAlert, null).catch(() => {});
      return NextResponse.json({
        success: true,
        skipped: "summer-mode",
        actions: [],
        failures: [],
        timestamp: new Date().toISOString(),
      });
    }

    const config = await getFullZoneConfig();
    const today = todayParis();
    const paris = nowParis();
    const currentHour = paris.getHours();
    const minute = paris.getMinutes();

    const [activeBookings, lockedDevices, shedState, allOverrides, allBoosts, powerRisk] = await Promise.all([
      withStayHours(getActiveBookings()),
      getLockedDevices(),
      readShedState(),
      getOverrides(),
      getBoosts(),
      readPowerRisk(),
    ]);
    // Risque de dépassement décidé par `heating-automation` (`lib/power-risk.ts`) : le passage de
    // 0 h 12 tombe dans la fenêtre du soir et ne doit pas défaire la baisse d'1 °C des chambres.
    const risk = riskActive(powerRisk, new Date());
    // Overrides en cours (`lib/heating-overrides.ts`) : ignorés comme les verrouillés. Un
    // override échu est levé par `heating-automation`, pas ici : le reset reprend le radiateur.
    const overrides = activeOverrides(allOverrides, new Date());
    // Consignes temporaires en cours (`lib/heating-boosts.ts`) : elles valent consigne de la zone
    // pour leur radiateur, le reset les repose au lieu de les ramener. Les échues sont levées par
    // `heating-automation`.
    const boosts = activeOverrides(allBoosts, new Date());
    // Zones délestées par `heating-automation` ce quart d'heure : le reset ne les rallume pas.
    const shedZones = new Set(activeShedZones(shedState, new Date()));
    // Zones parties en confort par la préchauffe selon l'écart (mode `active`) : le reset de 12 h 12
    // ne les remet pas en éco.
    const earlyZones = await earlyComfortZones(today);

    // Le mode et le statut « occupé » de chaque radiateur viennent de `resetTarget` : un jour
    // d'arrivée compte comme occupé dès 12 h, pour ne plus couper le préchauffage aux passages
    // de 12 h et 16 h. (L'ancienne boucle sur `roomMapping` testait la même condition pour
    // toutes les entrées : l'occupation était déjà globale à la maison.)
    const actions: string[] = [];

    const failures: string[] = [];

    // Process all devices: set mode + temperatures
    for (const zone of config.zones) {
      for (const device of zone.devices) {
        if (lockedDevices.has(device.did)) {
          actions.push(`${device.name}: ignoré (verrouillé)`);
          continue;
        }
        if (overrides[device.did]) {
          actions.push(`${device.name}: ignoré (override)`);
          continue;
        }

        try {
          const target = resetTarget(activeBookings, today, currentHour, zone, device, minute, earlyZones.has(zone.id));
          const isOccupied = target.occupied;
          const targetMode =
            shedZones.has(zone.id) && (target.mode === "cft" || target.mode === "presence") ? "eco" : target.mode;

          // Set mode
          await setDeviceMode(device.did, targetMode);

          // Reset temperatures (consigne temporaire comprise)
          const temps = zoneForRisk(zoneWithBoost(zone, boosts[device.did]), risk);
          if (temps.cftTemp && temps.ecoTemp) {
            if (isOccupied) {
              // Occupé, ou jour d'arrivée après 12 h : on ne remet les consignes que si
              // elles ont été montées, ou si une consigne temporaire n'est pas (plus) appliquée.
              try {
                const status = await getDeviceStatus(device.did);
                const actualCft = status.cft_temp as number | undefined;
                const actualEco = status.eco_temp as number | undefined;
                const boost = boosts[device.did];
                if (
                  (actualCft !== undefined && actualCft > temps.cftTemp) ||
                  (actualEco !== undefined && actualEco > temps.ecoTemp) ||
                  (boost !== undefined && actualCft !== temps.cftTemp)
                ) {
                  await setDeviceTemperatures(device.did, temps.cftTemp, temps.ecoTemp);
                  actions.push(`${device.name}: ${targetMode} (temp reset)`);
                } else {
                  actions.push(`${device.name}: ${targetMode}`);
                }
              } catch {
                actions.push(`${device.name}: ${targetMode}`);
              }
            } else {
              // Not occupied: always reset
              await setDeviceTemperatures(device.did, temps.cftTemp, temps.ecoTemp);
              actions.push(`${device.name}: ${targetMode} (temp reset)`);
            }
          } else {
            actions.push(`${device.name}: ${targetMode}`);
          }
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Unknown error";
          failures.push(`${device.name}: ${msg}`);
          console.error(`Heating reset error for ${device.name}:`, e);
        }

        await sleep(100);
      }
    }

    // Tous les radiateurs pilotés ont refusé : le passage n'a rien fait. Il répondait pourtant
    // « succès » et remettait l'erreur suivie à zéro (2026-11-16). Partiel : `heating-health`
    // et l'automation signalent les radiateurs en cause.
    const attempted =
      actions.filter((a) => !a.endsWith("(verrouillé)") && !a.endsWith("(override)")).length + failures.length;
    if (attempted > 0 && failures.length === attempted) {
      // Coupure de courant soupçonnée ou signalée (`lib/power-cut.ts`, comme `heating-health`) : les
      // radiateurs refusent par force et l'alerte de coupure les nomme déjà. Pas de 502 (cron-job.org
      // écrirait à l'hôte), pas d'alerte, battement `ok`.
      const cut = await readPowerCut().catch(() => null);
      if (cut) {
        await beat("heating-reset", "ok");
        return NextResponse.json({ success: true, skipped: "power-cut", failures, timestamp: new Date().toISOString() });
      }
      const message = `Les ${attempted} radiateurs ont refusé le reset (${failures[0]})`;
      await beat("heating-reset", "error");
      await reportCronRun("heating-reset", "Reset du chauffage", sendHeatingAlert, message).catch(() => {});
      return NextResponse.json({ success: false, error: message, failures, timestamp: new Date().toISOString() }, { status: 502 });
    }

    await beat("heating-reset", "ok");
    await reportCronRun("heating-reset", "Reset du chauffage", sendHeatingAlert, null).catch(() => {});
    return NextResponse.json({
      success: true,
      actions,
      failures,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    await beat("heating-reset", "error");
    await reportCronRun("heating-reset", "Reset du chauffage", sendHeatingAlert, message).catch(() => {});
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
