import { NextRequest, NextResponse } from "next/server";
import { getBoosts, getDevices, getDeviceStatus, getFullZoneConfig, getLockedDevices, getLockUntil, getOverrides, getSummerMode } from "@/lib/heatzy";
import { activeOverrides } from "@/lib/heating-overrides";
import { expectedHeatingMode, getHeatingRules, heatingSituation, todayAgreedHours } from "@/lib/heating-schedule";
import { earlyComfortZones, readPreheatMemo, readPreheatReport } from "@/lib/heating-preheat-state";
import { PREHEAT_GAP, PREHEAT_GAP_MODE } from "@/lib/heating-preheat";
import { readZoneRatesCached } from "@/lib/heating-temps";
import { EVENING_CFT, EVENING_CFT_MODE } from "@/lib/heating-evening";
import { readEveningMemo } from "@/lib/heating-evening-state";
import { withStayHours } from "@/lib/stay-hours";
import { getBookingsWithArchive } from "@/lib/bookings";
import type { HeatzyDevice, HeatzyDeviceAlert } from "@/lib/types";
import { todayParis, nowParis } from "@sejour/socle/lib/time";
import { isExcludedStatus } from "@sejour/socle/lib/booking-status";
import { guard } from "@/lib/auth";
import { freshLoad, readHeatingLoad, readLoadDays } from "@/lib/heating-state";
import { ELECTRICAL_BUDGET } from "@/lib/electrical-budget";

/** Returns the target temperature (°C) for the current mode */
function getTargetTemp(
  mode: string,
  deviceCftTemp?: number,
  deviceEcoTemp?: number,
): number | undefined {
  if (mode.startsWith("cft")) return deviceCftTemp;
  if (mode === "eco") return deviceEcoTemp;
  if (mode === "fro") return 7;
  if (mode === "stop") return undefined;
  return undefined;
}

export async function GET(request: NextRequest) {
  const refus = await guard.deny(request, ["admin", "viewer"]);
  if (refus) return refus;

  try {
    const config = await getFullZoneConfig();
    const allDeviceConfigs = config.zones.flatMap((z) =>
      z.devices.map((d) => ({ ...d, zone: z })),
    );

    // Fetch device list and active bookings in parallel
    const [rawDevices, fetchedBookings] = await Promise.all([
      getDevices(),
      // Horaires convenus joints, comme dans l'automatisation (`lib/stay-hours.ts`).
      withStayHours(
        getBookingsWithArchive({
          arrivalTo: todayParis(),
          departureFrom: todayParis(),
        }).catch(() => []),
      ),
    ]);
    // Mêmes réservations que l'automatisation : sans les statuts exclus (bloquées, annulées).
    const activeBookings = fetchedBookings.filter((b) => !isExcludedStatus(b.status));

    const rawDeviceMap = new Map(rawDevices.map((d) => [d.did, d]));
    const paris = nowParis();
    const currentHour = paris.getHours();
    const minute = paris.getMinutes();
    const today = todayParis();

    // Le mode attendu et la règle affichée viennent de la même fonction que l'automatisation.
    const situation = heatingSituation(activeBookings, today, currentHour);
    // Zones parties en confort par la préchauffe selon l'écart (mode `active`) : mode attendu cft.
    const earlyZones = await earlyComfortZones(today);
    const occupied = situation === "occupied";
    const nextCheckIn = activeBookings
      .filter((b) => b.arrival > today)
      .sort((a, b) => a.arrival.localeCompare(b.arrival))[0]?.arrival;
    const rules = getHeatingRules(situation, currentHour, nextCheckIn, todayAgreedHours(activeBookings, today));
    const [lockedDevices, lockUntil, summerMode, allOverrides, allBoosts] = await Promise.all([
      getLockedDevices(),
      getLockUntil(),
      getSummerMode(),
      getOverrides(),
      getBoosts(),
    ]);
    const overrides = activeOverrides(allOverrides, new Date());
    const boosts = activeOverrides(allBoosts, new Date());

    // Fetch detailed status for each configured device in parallel
    const statusPromises = allDeviceConfigs.map(async (deviceConfig) => {
      try {
        const status = await getDeviceStatus(deviceConfig.did);
        const rawDevice = rawDeviceMap.get(deviceConfig.did);
        const isOnline = rawDevice?.is_online ?? false;

        // Parse device attributes
        const derogMode = status.derog_mode as number | undefined;
        const baseMode = (status.mode as string) ?? "unknown";
        const mode = derogMode === 3 ? "presence" : baseMode;
        const isHeating = (status.Heating_state as number) === 1;
        const isLocked = lockedDevices.has(deviceConfig.did);
        const override = overrides[deviceConfig.did];
        // Presence detection: only available when derog_mode=3
        const presenceDetected = derogMode === 3 ? baseMode.startsWith("cft") : undefined;
        const pilotLocked = (status.lock_switch as number) === 1;
        const curTemp = typeof status.cur_temp === "number" ? Math.round(status.cur_temp / 10) : undefined;
        const deviceCftTemp = typeof status.cft_temp === "number" ? (status.cft_temp as number) / 10 : undefined;
        const deviceEcoTemp = typeof status.eco_temp === "number" ? (status.eco_temp as number) / 10 : undefined;

        // Target temp is based on the actual base mode (what the radiator is doing)
        const targetTemp = getTargetTemp(baseMode, deviceCftTemp, deviceEcoTemp);

        // ─── Alert detection ──────────────────────────────────
        // Only 3 types of alerts = actionable issues requiring on-site intervention:
        // 1. Radiateur non connecté
        // 2. Radiateur qui chauffe alors qu'il ne devrait pas
        // 3. Radiateur qui ne chauffe pas alors qu'il devrait
        const alerts: HeatzyDeviceAlert[] = [];
        // Mode que l'automatisation veut pour ce radiateur à cette minute (préchauffage compris).
        // Les alertes de chauffe se comparent à lui, pas au seul « occupé » : le jour d'une
        // arrivée, de 12 h à 17 h, la maison n'est pas « occupée » mais doit chauffer (2026-11-16 :
        // « Chauffe sans réservation » affiché sur tous les radiateurs en préchauffage confort).
        const expectedMode = isLocked
          ? "fro"
          : override
            ? override.mode
            : (expectedHeatingMode(activeBookings, today, currentHour, deviceConfig.zone, minute, earlyZones.has(deviceConfig.zone.id)).mode ??
            deviceConfig.defaultMode);
        const shouldHeat = expectedMode !== "fro" && expectedMode !== "stop";

        if (!isOnline) {
          alerts.push({
            level: "error",
            message: "Hors ligne — vérifier branchement / WiFi",
          });
        }

        // Skip heating alerts for locked devices (intentionally in hors-gel) or summer mode (everything stopped)
        // Ni pour un override (mode choisi à la main, chauffe hors séjour voulue).
        if (isOnline && !isLocked && !override && !summerMode) {
          if (!shouldHeat) {
            // Hors-gel ou arrêt attendu : ne devrait PAS chauffer (sauf si temp < 7°C hors-gel)
            if (isHeating && curTemp !== undefined && curTemp > 10) {
              alerts.push({
                level: "error",
                message: occupied
                  ? `Chauffe alors qu'il devrait être en hors-gel (${curTemp}°C) — vérifier le radiateur`
                  : `Chauffe sans réservation (${curTemp}°C) — vérifier le radiateur`,
              });
            }
          } else {
            // Chauffe attendue (séjour ou préchauffage) : devrait chauffer si la température est basse
            if (!isHeating && curTemp !== undefined && targetTemp !== undefined && curTemp < targetTemp - 3 && baseMode !== "stop" && baseMode !== "fro") {
              alerts.push({
                level: "error",
                message: `Ne chauffe pas alors que la pièce est froide (${curTemp}°C pour ${targetTemp}°C) — vérifier le radiateur`,
              });
            }
          }
        }

        return {
          did: deviceConfig.did,
          name: deviceConfig.name,
          zone: deviceConfig.zone.id,
          mode,
          isOnline,
          isHeating,
          isLocked,
          // Date de fin du verrou ; rien en mode été (automatisation suspendue, rien ne le lèvera).
          lockedUntil: isLocked && !summerMode ? lockUntil[deviceConfig.did] : undefined,
          override: override ? { mode: override.mode, until: override.until } : undefined,
          boost: boosts[deviceConfig.did]
            ? { cftTemp: boosts[deviceConfig.did].cftTemp / 10, until: boosts[deviceConfig.did].until }
            : undefined,
          pilotLocked,
          presenceDetected,
          temperature: curTemp,
          cftTemp: deviceCftTemp,
          ecoTemp: deviceEcoTemp,
          expectedMode,
          targetTemp,
          alerts,
        } as HeatzyDevice;
      } catch {
        return {
          did: deviceConfig.did,
          name: deviceConfig.name,
          zone: deviceConfig.zone.id,
          mode: "unknown",
          isOnline: false,
          isHeating: false,
          isLocked: lockedDevices.has(deviceConfig.did),
          pilotLocked: false,
          alerts: [{
            level: "error" as const,
            message: "Impossible de récupérer le statut — vérifier la connexion",
          }],
        } as HeatzyDevice;
      }
    });

    const deviceStatuses = await Promise.all(statusPromises);
    const statusMap = new Map(deviceStatuses.map((d) => [d.did, d]));

    // Build zones
    let alertCount = 0;
    const zones = config.zones.map((zone) => {
      const devices: HeatzyDevice[] = zone.devices
        .map((dc) => statusMap.get(dc.did))
        .filter((d): d is HeatzyDevice => d !== null && d !== undefined)
        .sort((a, b) => {
          const aLevel = a.alerts.some((al) => al.level === "error") ? 0 : a.alerts.length > 0 ? 1 : 2;
          const bLevel = b.alerts.some((al) => al.level === "error") ? 0 : b.alerts.length > 0 ? 1 : 2;
          if (aLevel !== bLevel) return aLevel - bLevel;
          return a.name.localeCompare(b.name, "fr", { numeric: true });
        });

      alertCount += devices.filter((d) => d.alerts.length > 0).length;

      return {
        id: zone.id,
        label: zone.label,
        defaultMode: zone.defaultMode,
        cftTemp: zone.cftTemp ? zone.cftTemp / 10 : undefined,
        ecoTemp: zone.ecoTemp ? zone.ecoTemp / 10 : undefined,
        devices,
      };
    });

    const finalRules = summerMode
      ? {
          currentRule: "Mode été activé — automatisation suspendue, radiateurs en stop",
          nextRule: "Réactiver le chauffage avant les premiers froids",
        }
      : rules;

    // Charge estimée et délestage du dernier passage de l'automatisation (15 min au plus).
    const memo = freshLoad(await readHeatingLoad(), new Date());
    const load = memo
      ? {
          totalW: memo.totalW,
          capW: memo.capW,
          shedZones: memo.shedZones,
          observedShedZones: memo.observedShedZones ?? [],
          at: memo.at,
          kva: ELECTRICAL_BUDGET.kva,
        }
      : null;

    // Charge maximale estimée des 14 derniers jours (06/12/2026), pour calibrer le délestage.
    const base = new Date(`${todayParis()}T12:00:00Z`);
    const dates = Array.from({ length: 14 }, (_, i) =>
      new Date(base.getTime() - i * 24 * 3600 * 1000).toISOString().slice(0, 10),
    );
    const loadHistory = await readLoadDays(dates);

    // Préchauffe selon l'écart (25/12/2026) : zones parties ou en attente au dernier passage, et la
    // vitesse de montée mesurée par zone (journal des températures), à comparer aux 1 °C/h retenus.
    const [preheatMemo, preheatReport, rates] = await Promise.all([
      readPreheatMemo(today),
      readPreheatReport(today),
      readZoneRatesCached(),
    ]);
    const labelOf = new Map(config.zones.map((z) => [z.id, z.label]));
    const observing = PREHEAT_GAP_MODE !== "active";
    const fr = (n: number) => String(n).replace(".", ",");
    // Lignes affichées seulement avant l'arrivée : le compte rendu (24 h) n'a plus d'objet ensuite.
    const beforeArrival = situation === "arrival-morning" || situation === "preheat-eco" || situation === "preheat-cft";
    const preheatGap = {
      mode: PREHEAT_GAP_MODE,
      defaultRateCPerH: PREHEAT_GAP.rateCPerH,
      lines: (beforeArrival ? (preheatReport?.lines ?? []) : []).map((l) => {
        const label = labelOf.get(l.zone) ?? l.zone;
        const started = preheatMemo?.[l.zone];
        if (started) {
          const at = new Date(started.startedAt).toLocaleTimeString("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" });
          const why = `${started.coldest} à ${fr(started.coldestC)} °C, écart ${fr(started.gapC)} °C`;
          return observing ? `${label} : serait en confort depuis ${at} (${why})` : `${label} : confort depuis ${at} (${why})`;
        }
        if (l.kind === "wait") {
          return `${label} : ${observing ? "passerait" : "passe"} en confort à ${l.startAt} (${l.coldest ?? "?"}, écart ${l.gapC !== undefined ? fr(l.gapC) : "?"} °C)`;
        }
        return `${label} : départ en confort non enregistré`;
      }),
      rates: Object.entries(rates).map(([zone, r]) => `${labelOf.get(zone) ?? zone} : ${fr(r.rateCPerH)} °C/h (${r.runs} montée(s))`),
    };

    // Confort du soir d'arrivée (25/12/2026) : pièces gardées et libérées, le soir d'une arrivée.
    let eveningCft: { mode: "observe" | "active"; thresholdC: number; kept: string[]; released: string[] } | null = null;
    if (occupied && activeBookings.some((b) => b.arrival === today && b.departure > today)) {
      const memo = await readEveningMemo(today);
      // Seulement les zones encore attendues en présence : après 20 h (20 h 15 au 1er), tout est en
      // confort et la mémoire, plus réécrite, garderait sa dernière liste (relecture Fable).
      const inPresence = config.zones.filter(
        (z) => expectedHeatingMode(activeBookings, today, currentHour, z, minute).mode === "presence",
      );
      const live = new Set(inPresence.flatMap((z) => z.devices.map((d) => d.did)));
      const kept = memo ? memo.kept.filter((did) => live.has(did)) : [];
      const released = memo ? memo.released.filter((did) => live.has(did)) : [];
      if (kept.length > 0 || released.length > 0) {
        const nameOf = new Map(config.zones.flatMap((z) => z.devices.map((d) => [d.did, d.name] as const)));
        eveningCft = {
          mode: EVENING_CFT_MODE,
          thresholdC: EVENING_CFT.thresholdC,
          kept: kept.map((did) => nameOf.get(did) ?? did),
          released: released.map((did) => nameOf.get(did) ?? did),
        };
      }
    }

    return NextResponse.json({ zones, alertCount, occupied, summerMode, load, loadHistory, preheatGap, eveningCft, ...finalRules, serverTime: `${todayParis()} ${currentHour}h (Paris)` });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
