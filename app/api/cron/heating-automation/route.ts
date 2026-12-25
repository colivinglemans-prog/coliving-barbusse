import { NextRequest, NextResponse } from "next/server";
import { verifyCronAuth } from "@sejour/socle/lib/cron-auth";
import {
  alertIgnoredDids,
  getFullZoneConfig,
  getLockedDevices,
  getLockUntil,
  getOverrides,
  clearOverride,
  getBoosts,
  clearBoost,
  saveLockedDevices,
  setLockUntil,
  setDeviceMode,
  setDeviceTemperatures,
  getSummerMode,
  readRadiators,
} from "@/lib/heatzy";
import { expectedHeatingMode, preheatHours, resetTarget, type HeatingSituation } from "@/lib/heating-schedule";
import { alreadyInComfort, minuteLabel, PREHEAT_GAP_MODE, PREHEAT_GAP_SITUATIONS, preheatDecision } from "@/lib/heating-preheat";
import { readPreheatMemo, savePreheatMemo, savePreheatReport, type PreheatReportLine } from "@/lib/heating-preheat-state";
import { appendTempsEntry, tempsEntry } from "@/lib/heating-temps";
import {
  deviceMode,
  EVENING_CFT,
  EVENING_CFT_MODE,
  eveningComfortDecision,
  inEveningWindow,
  type EveningRoom,
} from "@/lib/heating-evening";
import { readEveningMemo, saveEveningMemo } from "@/lib/heating-evening-state";
import { readCachedOutdoorTemperature } from "@/lib/weather";
import { activeOverrides, overrideEndLabel, overridesToRelease } from "@/lib/heating-overrides";
import { boostNotApplied, zoneWithBoost } from "@/lib/heating-boosts";
import { countGuests, getActiveBookings } from "@/lib/bookings";
import {
  countComfortOverrides,
  fallbackRiskReasons,
  nextPowerRisk,
  riskSetpointAction,
  ROOM_ZONES,
  zoneForRisk,
} from "@/lib/power-risk";
import { readLoweredDevices, readPowerRisk, saveLoweredDevices, savePowerRisk } from "@/lib/power-risk-state";
import { measuredFloorShed, measuredRiskReasons, summarizeReadings } from "@/lib/power-reading";
import { readPowerReadings } from "@/lib/power-reading-state";
import { appendPowerEvent } from "@/lib/power-journal-state";
import { locksToRelease } from "@/lib/heating-locks";
import { withStayHours } from "@/lib/stay-hours";
import { runDepartureLockCheck, runDepartureLockCheckSummer } from "@/lib/departure-lock";
import { recordDoorCheck, runDepartureObservation } from "@/lib/departure-observation";
import { sendHeatingAlert } from "@/lib/alerts";
import { reportAlerts, reportCronRun } from "@/lib/alert-memory";
import { beat } from "@/lib/heartbeat";
import { getRedis, redisKey } from "@/lib/redis";
import { todayParis, nowParis } from "@sejour/socle/lib/time";
import {
  estimateRadiatorLoad,
  expectedSetpoint,
  setpointsAboveZone,
  type RadiatorReading,
} from "@/lib/radiator-load";
import { ELECTRICAL_BUDGET, LOAD_SHEDDING_MODE } from "@/lib/electrical-budget";
import { measuredShedActive, pickMeasuredShedZone, planShedding, type ShedState } from "@/lib/load-shedding";
import { powerCutTransition } from "@/lib/power-cut";
import {
  readOnlineRadiators,
  readPowerCut,
  readHeatingLoad,
  readShedState,
  saveHeatingLoad,
  recordLoadDay,
  saveOnlineRadiators,
  savePowerCut,
  saveShedState,
} from "@/lib/heating-state";
import type { HeatzyMode, HeatzyZone } from "@/lib/types";

/** Nom d'un radiateur pour la notification, ou son identifiant s'il n'est plus configuré. */
function radiatorName(config: { zones: Array<{ devices: Array<{ did: string; name: string }> }> }, did: string): string {
  for (const z of config.zones) for (const d of z.devices) if (d.did === did) return d.name;
  return did;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Libellé de l'action, par situation — ceux d'avant la fonction unique. */
const LABEL: Record<Exclude<HeatingSituation, "vacant">, string> = {
  "preheat-cft": "pré-chauffage confort (arrivée aujourd'hui)",
  "preheat-eco": "pré-chauffage éco (montée progressive)",
  "arrival-morning": "hors-gel (arrivée aujourd'hui, avant pré-chauffage)",
  occupied: "(occupé)",
  turnaround: "(entre deux réservations)",
  checkout: "hors-gel (départ)",
};

/** Situations où les radiateurs chauffent pour des voyageurs : délestage et consignes ramenées. */
const HEATED: ReadonlySet<HeatingSituation> = new Set(["occupied", "preheat-eco", "preheat-cft", "turnaround"]);

/** Modes délestables : ceux qui visent le confort. Une zone en éco ou hors-gel l'est déjà. */
const SHEDDABLE_MODES: ReadonlySet<string> = new Set(["cft", "presence"]);

const SHED_NOTICE_TTL_SECONDS = 24 * 3600;

async function claimDailyShedNotice(today: string): Promise<boolean> {
  try {
    const res = await getRedis().set(redisKey("heating", "shed-notified", today), "1", {
      nx: true,
      ex: SHED_NOTICE_TTL_SECONDS,
    });
    return res === "OK";
  } catch {
    return false;
  }
}

// 15 radiateurs pilotés un par un (commande + 100 ms), ~13 s mesurés le 2026-11-15 ; 60 s, le plafond du plan Hobby, laisse passer des appels Heatzy lents (10 s chacun au plus).
export const maxDuration = 60;

/**
 * Pilotage du chauffage, toutes les 15 min (cron-job.org) et à 7 h (Vercel).
 *
 * 1. **Mode** de chaque zone : `expectedHeatingMode` (`lib/heating-schedule.ts`), décalage de la
 *    zone compris (dernier étage −15 min, RDC à l'heure, 1er +15 min).
 * 2. **Délestage** (coupures des 7-9/11/2026 à 9 kVA) : charge estimée des radiateurs après ce
 *    passage (`lib/radiator-load.ts`) ; au-delà de `ELECTRICAL_BUDGET.radiatorCapW`, des étages
 *    passent en éco pour le quart d'heure, à tour de rôle (`lib/load-shedding.ts`), jamais le RDC.
 *    **En observation** tant que `LOAD_SHEDDING_MODE` vaut `"observe"` : calculé, journalisé et
 *    affiché, sans toucher aux radiateurs.
 * 3. **Consignes** montées par les voyageurs : ramenées à celles de la zone à chaque passage.
 * 4. **Coupure de courant** : 3 radiateurs ou plus tombés d'un coup → alerte prioritaire
 *    (`lib/power-cut.ts`), puis « courant revenu ».
 * 5. **Porte au départ** (2026-11-16) : le jour d'un départ, après l'heure de départ (11 h ou
 *    convenue), une serrure non verrouillée alerte en priorité 4 au 2e relevé, sauf si le ménage
 *    ou les voyageurs suivants ont ouvert depuis (`lib/departure-lock.ts`). Aussi en mode été.
 * 6. **Détection du départ, en observation** (2026-11-20, `lib/departure-observation.ts`) : le
 *    jour d'un départ, de 5 h à l'heure de départ + 30 min, présence des radiateurs (lectures de
 *    ce passage), serrure et message du voyageur, journalisés ; notification « Départ estimé ».
 *    Lancée **après** la pose des modes : **le chauffage ne change jamais** en observation
 *    (`DEPARTURE_DETECTION`, défaut `observe`). Pas en mode été (aucune présence remontée).
 *
 * Horaires convenus (arrivée anticipée, départ tardif) joints aux réservations
 * (`lib/stay-hours.ts`) : occupé dès l'arrivée convenue, jusqu'au départ convenu.
 *
 * La charge estimée est mémorisée pour l'automation du ballon (`lib/heating-state.ts`). Si les
 * radiateurs sont illisibles (API Heatzy en panne), les modes sont posés quand même, sans
 * délestage ni contrôle des consignes.
 *
 * Les radiateurs qui refusent leur mode (`failures`) déclenchent une alerte ntfy, une fois par
 * changement d'état (`barbusse:alert:heating-automation`).
 */
export async function GET(request: NextRequest) {
  // Début du passage : l'observation du départ se saute au-delà de 35 s (plafond Hobby de 60 s).
  const startedAt = Date.now();
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    if (await getSummerMode()) {
      // La porte n'a rien à voir avec les radiateurs : le relevé du départ tourne aussi l'été.
      // Rien avant 11 h 30, rien une fois la journée close ; Beds24 lu une fois par jour au plus.
      // Ne lève jamais : le passage d'été reste un succès comme avant.
      const summerParis = nowParis();
      const doorCheck = await runDepartureLockCheckSummer(
        todayParis(),
        summerParis.getHours() * 60 + summerParis.getMinutes(),
        () => getActiveBookings(),
      );
      await beat("heating-automation", "ok");
      await reportCronRun("heating-automation", "Automation du chauffage", sendHeatingAlert, null).catch(() => {});
      return NextResponse.json({
        success: true,
        skipped: "summer-mode",
        departureLock: doorCheck && { status: doorCheck.status, detail: doorCheck.detail },
        actions: [],
        failures: [],
        timestamp: new Date().toISOString(),
      });
    }

    const now = new Date();
    const paris = nowParis();
    const config = await getFullZoneConfig();
    const today = todayParis();
    const currentHour = paris.getHours();
    const minute = paris.getMinutes();

    // Horaires convenus joints (arrivée anticipée, départ tardif) : `lib/stay-hours.ts`.
    const allBookings = await withStayHours(getActiveBookings());

    const actions: string[] = [];
    // Sans le cache mémoire : la liste peut être réécrite juste après (verrou posé il y a 1 min).
    const lockedDevices = await getLockedDevices({ fresh: true });

    const hasCheckOutToday = allBookings.some((b) => b.departure === today);
    const situation = expectedHeatingMode(allBookings, today, currentHour, {}, minute).situation;
    // Préchauffe selon l'écart (`lib/heating-preheat.ts`) : zones déjà parties en confort aujourd'hui.
    // `null` : Redis illisible. Appliquée aux radiateurs en mode `active` seulement.
    const preheatMemo = await readPreheatMemo(today);
    const applyPreheat = PREHEAT_GAP_MODE === "active";

    // Fin de réservation : les verrous arrivés à leur date (ou sans date, le jour d'un départ)
    // sont rendus à l'automatisation (`lib/heating-locks.ts`).
    if (lockedDevices.size > 0) {
      const release = locksToRelease({
        locked: lockedDevices,
        until: await getLockUntil(),
        today,
        hasCheckOutToday,
        occupied: situation === "occupied",
      });
      if (release.length > 0) {
        for (const did of release) lockedDevices.delete(did);
        await saveLockedDevices(lockedDevices);
        await Promise.all(release.map((did) => setLockUntil(did, null).catch(() => {})));
        actions.push(`Déverrouillage de ${release.length} device(s) (fin de réservation)`);
        const names = release.map((did) => radiatorName(config, did));
        await sendHeatingAlert(
          `${release.length} radiateur${release.length > 1 ? "s" : ""} déverrouillé${release.length > 1 ? "s" : ""}`,
          `Fin de réservation : ${names.join(", ")} rendu${release.length > 1 ? "s" : ""} à l'automatisation.`,
          2,
        ).catch((e) => console.error("[heating-automation] notification de déverrouillage:", e));
      }
    }

    // Overrides temporaires (`lib/heating-overrides.ts`) : les échus sont rendus à
    // l'automatisation avec le mode attendu du moment (hors-gel si la maison est vide, sinon
    // la boucle ci-dessous le repose), les autres sont tenus dans la boucle.
    const allOverrides = await getOverrides();
    const overrides = activeOverrides(allOverrides, now);
    const expiredOverrides = overridesToRelease(allOverrides, now);
    if (expiredOverrides.length > 0) {
      for (const did of expiredOverrides) {
        await clearOverride(did).catch((e) => console.error("[heating-automation] override non effacé:", did, e));
        const zone = config.zones.find((z) => z.devices.some((d) => d.did === did));
        const device = zone?.devices.find((d) => d.did === did);
        if (!zone || !device || lockedDevices.has(did)) continue;
        try {
          const early = applyPreheat && preheatMemo?.[zone.id] !== undefined;
          const target = resetTarget(allBookings, today, currentHour, zone, device, minute, early);
          await setDeviceMode(did, target.mode);
          actions.push(`${device.name}: override terminé, ${target.mode}`);
        } catch (e) {
          actions.push(`${device.name}: override terminé, mode non repris (${e instanceof Error ? e.message : "erreur"})`);
        }
      }
      const names = expiredOverrides.map((did) => radiatorName(config, did));
      const plural = names.length > 1;
      await sendHeatingAlert(
        `Override terminé : ${names.length} radiateur${plural ? "s" : ""}`,
        `${names.join(", ")} rendu${plural ? "s" : ""} à l'automatisation.`,
        2,
      ).catch((e) => console.error("[heating-automation] notification de fin d'override:", e));
    }

    // Consignes temporaires (`lib/heating-boosts.ts`) : les échues (ou annulées) sont rendues aux
    // consignes de la zone, quel que soit le mode ; les autres sont tenues dans la boucle. Une
    // échue n'est effacée qu'une fois la remise acceptée : sous un override, rien d'autre ne
    // ferait redescendre le radiateur. Refusée : gardée, réessayée au passage suivant, et
    // notifiée seulement une fois rendue (jamais d'alerte répétée).
    const allBoosts = await getBoosts();
    const boosts = activeOverrides(allBoosts, now);
    const expiredBoosts = overridesToRelease(allBoosts, now);
    const endedBoosts: string[] = [];
    /**
     * La consigne lue en début de passage est-elle toujours celle de Redis ? Le dashboard a pu
     * l'annuler ou en poser une neuve entre-temps : n'y toucher que si elle n'a pas changé.
     */
    const boostUnchanged = async (did: string, until: string) => (await getBoosts())[did]?.until === until;
    for (const did of expiredBoosts) {
      if (!(await boostUnchanged(did, allBoosts[did].until))) continue;
      const zone = config.zones.find((z) => z.devices.some((d) => d.did === did));
      const device = zone?.devices.find((d) => d.did === did);
      await sleep(100);
      if (zone && device && zone.cftTemp !== undefined && zone.ecoTemp !== undefined) {
        try {
          await setDeviceTemperatures(did, zone.cftTemp, zone.ecoTemp);
          actions.push(`${device.name}: consigne temporaire terminée, ${zone.cftTemp / 10} °C`);
        } catch (e) {
          actions.push(`${device.name}: consigne temporaire terminée, consigne de la zone refusée, réessayée au prochain passage (${e instanceof Error ? e.message : "erreur"})`);
          continue;
        }
      }
      // Radiateur ou zone disparus de la config : rien à remettre, la consigne est seulement effacée.
      try {
        // Une consigne neuve posée pendant la remise : gardée (le passage suivant la repose).
        if (!(await boostUnchanged(did, allBoosts[did].until))) continue;
        await clearBoost(did);
        if (device) endedBoosts.push(did);
      } catch (e) {
        console.error("[heating-automation] consigne temporaire non effacée:", did, e);
      }
    }
    if (endedBoosts.length > 0) {
      const names = endedBoosts.map((did) => radiatorName(config, did));
      const plural = names.length > 1;
      await sendHeatingAlert(
        `Consigne temporaire terminée : ${names.length} radiateur${plural ? "s" : ""}`,
        `${names.join(", ")} rendu${plural ? "s" : ""} aux consignes de leur zone.`,
        2,
      ).catch((e) => console.error("[heating-automation] notification de fin de consigne temporaire:", e));
    }

    // ─── Risque de dépassement des 12 kVA (`lib/power-risk.ts`) ───
    // Mesure du Shelly de moins de 3 min (`lib/power-reading.ts`) : risque dès 43 A sur le dernier
    // quart d'heure ou 300 L délesté, fin sous 40 A. Sans mesure, mode de repli : le soir
    // (21 h 23 - 1 h 23), 10 voyageurs ou plus, ou 5 radiateurs forcés en confort. Pendant le
    // risque, les chambres passent à leur consigne confort moins 1 °C, rendue à la sortie.
    const guests = countGuests(allBookings, today, currentHour);
    const comfortOverrides = countComfortOverrides(overrides);
    const prevRisk = await readPowerRisk();
    const measure = summarizeReadings(await readPowerReadings(), now);
    const { risk, changed: riskChanged } = measure
      ? nextPowerRisk(
          prevRisk,
          measuredRiskReasons(measure, prevRisk?.active === true && prevRisk.source === "measured"),
          now,
          "measured",
        )
      : nextPowerRisk(
          prevRisk,
          fallbackRiskReasons({ guests, comfortOverrides, minuteOfDay: currentHour * 60 + minute }),
          now,
        );
    await savePowerRisk(risk);
    if (riskChanged) {
      const detail = measure
        ? `pointe ${measure.peakA} A${measure.shed ? ", 300 L délesté par le Shelly" : ""}`
        : `sans mesure, ${guests} voyageur(s), ${comfortOverrides} forçage(s) confort`;
      // Journal du délestage (lot 1.5) : seulement un vrai changement, pas le premier calcul.
      if (prevRisk) {
        await appendPowerEvent({ at: now.toISOString(), kind: risk.active ? "risk-on" : "risk-off", detail });
      }
      actions.push(
        risk.active
          ? `Risque de dépassement (${risk.reasons.join(", ")}, ${detail}) : chambres à −1 °C`
          : `Fin du risque de dépassement (${detail}) : consignes des chambres rendues`,
      );
    }
    const lowered = await readLoweredDevices();
    // Liste des radiateurs baissés illisible (Redis) : on ne baisse rien, faute de pouvoir les rendre.
    const lowerRooms = risk.active && lowered !== null;
    /** La zone vue par les crons pour ce radiateur : consigne temporaire, puis baisse du risque. */
    const effectiveZone = (zone: HeatzyZone, did: string) => zoneForRisk(zoneWithBoost(zone, boosts[did]), lowerRooms);

    let readings: RadiatorReading[] | null = null;
    try {
      readings = await readRadiators(config);
    } catch (e) {
      console.error("[heating-automation] lecture des radiateurs:", e instanceof Error ? e.message : e);
    }

    // ─── Coupure de courant ───
    let powerCut: "suspected" | "cut" | "restored" | null = null;
    let cutOngoing = false;
    if (readings) {
      // Un radiateur tenu hors des alertes ne compte pas dans la détection de coupure.
      const ignored = alertIgnoredDids(config);
      const online = readings.filter((r) => r.online && !ignored.has(r.did)).map((r) => r.name);
      const [previousOnline, cut] = await Promise.all([readOnlineRadiators(), readPowerCut()]);
      const t = powerCutTransition(previousOnline, online, cut, now);
      await Promise.all([saveOnlineRadiators(online), savePowerCut(t.cut)]);
      cutOngoing = t.cut !== null;
      if (t.action === "suspected") {
        // Vue à un seul passage : on attend le suivant avant d'alerter (box ou cloud qui décroche).
        powerCut = "suspected";
      } else if (t.action === "cut") {
        powerCut = "cut";
        // Tout est tombé : coupure générale, mais aussi box Internet ou cloud Heatzy en panne
        // (indiscernables d'ici). Une partie encore en ligne : disjoncteur divisionnaire.
        await sendHeatingAlert(
          t.allOffline ? "Coupure de courant ou box Internet" : "Coupure de courant probable",
          [
            `${t.newlyOffline.length} radiateurs hors ligne, constaté depuis ${new Date(t.cut!.since).toLocaleTimeString("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" })} :`,
            ...t.newlyOffline.map((n) => `  - ${n}`),
            "",
            t.allOffline
              ? "Plus aucun radiateur en ligne : disjoncteur général, ou box Internet / cloud Heatzy en panne. Appeler les voyageurs."
              : "Une partie de la maison reste en ligne : un disjoncteur divisionnaire a probablement sauté. Appeler les voyageurs.",
          ].join("\n"),
          5,
        ).catch(() => {});
      } else if (t.action === "restored") {
        powerCut = "restored";
        await sendHeatingAlert(
          "Courant revenu",
          "Tous les radiateurs de la coupure sont de nouveau en ligne. Modes et consignes réappliqués.",
          1,
        ).catch(() => {});
      }
    }

    // ─── Préchauffe selon l'écart (décision de l'hôte du 25/12/2026, `lib/heating-preheat.ts`) ───
    // Chaque zone part en confort entre arrivée − 6 h et arrivée − 2 h selon l'écart entre sa pièce
    // la plus froide et sa consigne ; une fois partie, elle y reste jusqu'à l'arrivée (mémoire).
    // En `observe` : calculé et journalisé, rien n'est appliqué.
    const earlyZones = new Set<string>();
    const preheatReport: PreheatReportLine[] = [];
    const frC = (n: number) => String(n).replace(".", ",");
    // Isolé du pilotage : une erreur inattendue ici (mémoire mal formée…) ne fait jamais échouer
    // le passage ; les zones déjà reconnues comme parties le restent (relecture Fable).
    try {
      const checkInHour = preheatHours(allBookings, today).checkIn;
      const minuteOfDay = currentHour * 60 + minute;
      const excludedForPreheat = new Set<string>([...lockedDevices, ...Object.keys(overrides)]);
      const zoneSituation = (zone: HeatzyZone) => expectedHeatingMode(allBookings, today, currentHour, zone, minute).situation;
      if (preheatMemo === null) {
        // Mémoire illisible : une zone dont un radiateur retenu est déjà en confort y reste.
        for (const zone of config.zones) {
          if (!PREHEAT_GAP_SITUATIONS.has(zoneSituation(zone))) continue;
          if (alreadyInComfort(zone, readings ?? [], excludedForPreheat)) earlyZones.add(zone.id);
        }
      } else {
        const next = { ...preheatMemo };
        const starting: Array<{ zone: HeatzyZone; text: string }> = [];
        for (const zone of config.zones) {
          const d = preheatDecision({
            situation: zoneSituation(zone),
            zone,
            readings: readings ?? [],
            excluded: excludedForPreheat,
            checkInHour,
            minuteOfDay,
            started: preheatMemo[zone.id] !== undefined,
            now,
          });
          if (d.kind === "keep") {
            earlyZones.add(zone.id);
            preheatReport.push({ zone: zone.id, kind: "keep" });
          } else if (d.kind === "wait") {
            preheatReport.push({ zone: zone.id, kind: "wait", startAt: minuteLabel(d.startMinute), coldest: `${d.coldest.name} ${frC(d.coldest.c)} °C`, gapC: d.gapC });
          } else if (d.kind === "start") {
            next[zone.id] = d.entry;
            starting.push({ zone, text: `${d.coldest.name} à ${frC(d.coldest.c)} °C, écart ${frC(d.entry.gapC)} °C` });
            preheatReport.push({ zone: zone.id, kind: "start", coldest: `${d.coldest.name} ${frC(d.coldest.c)} °C`, gapC: d.entry.gapC });
          }
        }
        if (starting.length > 0) {
          try {
            await savePreheatMemo(today, next);
            for (const { zone, text } of starting) {
              earlyZones.add(zone.id);
              actions.push(
                applyPreheat
                  ? `Préchauffe selon l'écart : ${zone.label} en confort (${text})`
                  : `Préchauffe selon l'écart (observation, non appliquée) : ${zone.label} partirait en confort (${text})`,
              );
            }
          } catch (e) {
            // Non enregistrée : pas lancée, sinon la zone oscillerait entre confort et éco.
            actions.push(`Préchauffe selon l'écart non enregistrée, rien n'est lancé (${e instanceof Error ? e.message : "erreur"})`);
          }
        }
      }
    } catch (e) {
      console.error("[heating-automation] préchauffe selon l'écart:", e);
      actions.push(`Préchauffe selon l'écart en erreur, les zones non traitées gardent les heures fixes (${e instanceof Error ? e.message : "erreur"})`);
    }
    if (preheatReport.length > 0) await savePreheatReport(today, preheatReport);
    /** Zones tenues en confort par la préchauffe selon l'écart à ce passage (mode `active`). */
    const earlyApplied = applyPreheat ? earlyZones : new Set<string>();
    // Radiateurs qui chauffent pour des voyageurs : situation de la maison, ou une zone partie tôt.
    const heated = HEATED.has(situation) || earlyApplied.size > 0;

    // ─── Modes attendus, puis délestage ───
    const zoneModes = new Map<string, HeatzyMode | null>(
      config.zones.map((zone) => [
        zone.id,
        expectedHeatingMode(allBookings, today, currentHour, zone, minute, earlyApplied.has(zone.id)).mode,
      ]),
    );
    const zonesById = new Map<string, HeatzyZone>(config.zones.map((z) => [z.id, z]));

    // ─── Confort du soir d'arrivée (décision de l'hôte du 25/12/2026, `lib/heating-evening.ts`) ───
    // Le jour d'une arrivée, une pièce encore sous 18 °C reste en confort au lieu de la présence
    // (15 °C tant que personne n'y entre), jusqu'à deux passages à 18 °C ou plus. En `observe` :
    // calculé et mémorisé, rien n'est appliqué. Isolé : une erreur laisse la présence partout.
    let eveningKept = new Set<string>();
    let eveningReleasedNames: string[] = [];
    try {
      const arrivalToday = allBookings.some((b) => b.arrival === today && b.departure > today);
      const checkInHour = preheatHours(allBookings, today).checkIn;
      const zonesInWindow = config.zones.filter((zone) =>
        inEveningWindow({
          zoneSituation: expectedHeatingMode(allBookings, today, currentHour, zone, minute).situation,
          zoneMode: zoneModes.get(zone.id) ?? null,
          arrivalToday,
          checkInHour,
          hour: currentHour,
        }),
      );
      if (zonesInWindow.length > 0) {
        const memo = await readEveningMemo(today);
        if (memo !== null) {
          const excluded = new Set<string>([...lockedDevices, ...Object.keys(overrides)]);
          if (readings === null) {
            // Radiateurs illisibles : rien de nouveau, les pièces gardées le restent (mémoire intacte).
            const allowed = new Set(zonesInWindow.flatMap((z) => z.devices.map((d) => d.did)));
            eveningKept = new Set(memo.kept.filter((did) => allowed.has(did) && !excluded.has(did)));
          } else {
            const d = eveningComfortDecision({ zonesInWindow, readings, excluded, memo });
            eveningKept = d.kept;
            const fr = (r: EveningRoom) => `${r.name} (${String(r.c).replace(".", ",")} °C)`;
            const observing = EVENING_CFT_MODE !== "active";
            let saved = true;
            if (d.changed) {
              try {
                await saveEveningMemo(today, d.memo);
              } catch (e) {
                saved = false;
                // Libération non enregistrée : la pièce reste en confort, retentée au passage suivant.
                for (const r of d.newlyReleased) eveningKept.add(r.did);
                actions.push(`Soir d'arrivée : mémoire non enregistrée (${e instanceof Error ? e.message : "erreur"})`);
              }
            }
            if (d.newlyKept.length > 0) {
              actions.push(
                observing
                  ? `Soir d'arrivée (observation, non appliqué) : resteraient en confort sous ${EVENING_CFT.thresholdC} °C : ${d.newlyKept.map(fr).join(", ")}`
                  : `Soir d'arrivée : gardées en confort sous ${EVENING_CFT.thresholdC} °C : ${d.newlyKept.map(fr).join(", ")}`,
              );
            }
            if (saved && d.newlyReleased.length > 0) {
              actions.push(
                `Soir d'arrivée${observing ? " (observation)" : ""} : ${d.newlyReleased.map(fr).join(", ")} à ${EVENING_CFT.thresholdC} °C, ${observing ? "repasseraient" : "repassent"} en présence`,
              );
            }
            const nameOf = new Map(config.zones.flatMap((z) => z.devices.map((dv) => [dv.did, dv.name] as const)));
            eveningReleasedNames = (saved ? d.memo.released : memo.released).map((did) => nameOf.get(did) ?? did);
          }
        }
      }
    } catch (e) {
      console.error("[heating-automation] soir d'arrivée:", e);
      eveningKept = new Set();
      actions.push(`Soir d'arrivée en erreur, présence partout (${e instanceof Error ? e.message : "erreur"})`);
    }
    /** Pièces tenues en confort le soir d'arrivée à ce passage (mode `active` seulement). */
    const eveningApplied = EVENING_CFT_MODE === "active" ? eveningKept : new Set<string>();

    const sheddingActive = LOAD_SHEDDING_MODE === "active";
    let shed: ShedState | null = null;
    let observedShed: string[] = [];
    let estimatedW: number | null = null;
    if (readings && heated) {
      const load = estimateRadiatorLoad(readings, (r) =>
        {
          const zone = zonesById.get(r.zoneId);
          // Un radiateur forcé (override du dashboard) chauffe selon le mode forcé, pas celui de sa
          // zone : un forçage confort pendant l'éco de la zone compte en confort (lot 1.4).
          const mode = overrides[r.did]?.mode ?? deviceMode(zoneModes.get(r.zoneId) ?? null, r.did, eveningApplied);
          return expectedSetpoint(mode, r, zone ? effectiveZone(zone, r.did) : {});
        },
      );
      // Seules les zones qui visent le confort peuvent céder quelque chose.
      const sheddable: Record<string, number> = {};
      for (const [zoneId, w] of Object.entries(load.byZone)) {
        if (SHEDDABLE_MODES.has(zoneModes.get(zoneId) ?? "")) sheddable[zoneId] = w;
      }
      const plan = planShedding(
        load.totalW,
        sheddable,
        ELECTRICAL_BUDGET.radiatorCapW,
        sheddingActive ? await readShedState() : null,
        now,
      );
      if (!sheddingActive) {
        // Observation : on note ce que le délestage ferait, rien n'est appliqué.
        observedShed = plan.zones;
        estimatedW = load.totalW;
        if (plan.zones.length > 0) {
          actions.push(
            `Délestage (observation, non appliqué) : mettrait ${plan.zones.join(", ")} en éco (charge estimée ${load.totalW} W > ${plan.capW} W)`,
          );
        }
        await recordLoadDay(today, { radiatorsW: load.totalW, capW: plan.capW }, now);
        await saveHeatingLoad({
          totalW: load.totalW,
          capW: plan.capW,
          shedZones: [],
          observedShedZones: plan.zones,
          unknown: load.unknown,
          at: now.toISOString(),
        });
      } else {
        shed = plan;
        estimatedW = shed.remainingW;
        if (shed.zones.length > 0) {
          actions.push(
            `Délestage : ${shed.zones.join(", ")} en éco (charge estimée ${load.totalW} W > ${shed.capW} W, reste ${shed.remainingW} W)`,
          );
          if (await claimDailyShedNotice(today)) {
            await sendHeatingAlert(
              "Délestage des radiateurs",
              `Charge estimée ${load.totalW} W pour un plafond de ${shed.capW} W (${ELECTRICAL_BUDGET.kva} kVA).\nZones en éco ce quart d'heure : ${shed.zones.join(", ")}. Rotation toutes les 15 min, jamais le RDC.\nUne notification par jour au plus.`,
              3,
            ).catch(() => {});
          }
        }
        await Promise.all([
          recordLoadDay(today, { radiatorsW: load.totalW, capW: shed.capW }, now),
          saveShedState(shed),
          saveHeatingLoad({
            totalW: shed.remainingW,
            capW: shed.capW,
            shedZones: shed.zones,
            unknown: load.unknown,
            at: now.toISOString(),
          }),
        ]);
      }
    } else if (readings) {
      const load = estimateRadiatorLoad(readings);
      estimatedW = load.totalW;
      await saveHeatingLoad({
        totalW: load.totalW,
        capW: ELECTRICAL_BUDGET.radiatorCapW,
        shedZones: [],
        unknown: load.unknown,
        at: now.toISOString(),
      });
    }
    // ─── Un étage en éco sur la mesure du Shelly (lot 1.2, `lib/power-reading.ts`) ───
    // La maison reste à 47 A ou plus malgré le 300 L coupé : un étage (jamais le RDC) en éco pour
    // le quart d'heure, à tour de rôle, jusqu'à un quart d'heure resté sous 40 A. Indépendant de
    // `LOAD_SHEDDING_MODE` (l'estimation reste en observation) ; respecté par `heating-reset`.
    let measuredShedZone: string | null = null;
    if (measure && heated) {
      const prevShed = await readShedState();
      const wasMeasured = measuredShedActive(prevShed, now);
      if (measuredFloorShed(measure, wasMeasured)) {
        const sheddableZones = new Set(
          config.zones.filter((z) => SHEDDABLE_MODES.has(zoneModes.get(z.id) ?? "")).map((z) => z.id),
        );
        const pick = pickMeasuredShedZone(sheddableZones, prevShed, now);
        if (pick) {
          measuredShedZone = pick.zone;
          shed = {
            zones: [pick.zone],
            next: pick.next,
            at: now.toISOString(),
            totalW: estimatedW ?? 0,
            remainingW: estimatedW ?? 0,
            capW: ELECTRICAL_BUDGET.radiatorCapW,
            source: "measured",
          };
          actions.push(
            `Délestage mesuré : ${pick.zone} en éco (${measure.floorMinutes} relevé(s) à 47 A ou plus, pointe ${measure.peakA} A)`,
          );
          await saveShedState(shed);
          await appendPowerEvent({ at: now.toISOString(), kind: "floor-on", detail: pick.zone });
          const memo = await readHeatingLoad();
          if (memo) await saveHeatingLoad({ ...memo, shedZones: [pick.zone], at: now.toISOString() });
          if (!wasMeasured && (await claimDailyShedNotice(today))) {
            await sendHeatingAlert(
              "Délestage d'un étage",
              `La maison reste à ${measure.last.a} A (pointe ${measure.peakA} A) malgré le ballon de 300 L coupé.\n${pick.zone} en éco ce quart d'heure, puis un autre étage à tour de rôle, jusqu'à un quart d'heure sous 40 A. Jamais le RDC.\nUne notification par jour au plus.`,
              3,
            ).catch(() => {});
          }
        }
      } else if (wasMeasured && !sheddingActive) {
        // Fin du délestage mesuré : l'état est vidé, sinon `heating-reset` tiendrait encore l'étage
        // en éco jusqu'à 30 min. (Délestage estimé actif : son plan vient d'être écrit plus haut.)
        await saveShedState({ ...prevShed!, zones: [], at: now.toISOString() });
        await appendPowerEvent({ at: now.toISOString(), kind: "floor-off" });
        actions.push("Fin du délestage mesuré : étages rendus");
      }
    }
    const shedZones = new Set(shed?.zones ?? []);
    const readingByDid = new Map((readings ?? []).map((r) => [r.did, r]));

    const failures: string[] = [];
    /** Radiateurs dont les consignes ont été posées à ce passage : l'étape du risque les saute. */
    const setThisPass = new Set<string>();
    /** Les échecs montrés dans l'alerte : sans les radiateurs tenus hors des alertes. */
    const alertFailures: string[] = [];
    const failedDevices: string[] = [];

    /**
     * Repose une consigne temporaire que le radiateur n'applique pas (ou plus) ; un échec est noté,
     * sans alerte. Relue juste avant : annulée depuis le dashboard pendant ce passage, elle n'est
     * pas reposée (sous un override, rien ne la ferait redescendre). Une consigne de zone relevée
     * au-dessus l'emporte (`zoneWithBoost`).
     */
    const holdBoost = async (did: string, name: string, zone: HeatzyZone, read: (typeof boosts)[string]) => {
      // Pendant le risque, une chambre est tenue à sa consigne baissée (étape du risque, plus bas).
      if (lowerRooms && ROOM_ZONES.has(zone.id)) return;
      if (zone.ecoTemp === undefined || zoneWithBoost(zone, read) === zone) return;
      if (!boostNotApplied(readingByDid.get(did)?.attrs, read)) return;
      const boost = (await getBoosts())[did];
      if (!boost || Date.parse(boost.until) <= Date.now() || zoneWithBoost(zone, boost) === zone) return;
      try {
        await setDeviceTemperatures(did, boost.cftTemp, zone.ecoTemp);
        actions.push(`${name}: consigne temporaire ${boost.cftTemp / 10} °C (jusqu'à ${overrideEndLabel(boost.until, now)})`);
      } catch (e) {
        actions.push(`${name}: consigne temporaire non posée (${e instanceof Error ? e.message : "erreur"})`);
      }
    };

    for (const zone of config.zones) {
      const expected = zoneModes.get(zone.id) ?? null;
      const zoneMode: HeatzyMode | null =
        expected !== null && shedZones.has(zone.id) && SHEDDABLE_MODES.has(expected) ? "eco" : expected;
      for (const device of zone.devices) {
        const did = device.did;
        // Le délestage passe avant le confort du soir d'arrivée.
        const shedNow = zoneMode !== expected;
        const mode = shedNow ? zoneMode : deviceMode(zoneMode, did, eveningApplied);

        if (lockedDevices.has(did)) {
          actions.push(`${device.name}: ignoré (verrouillé)`);
          continue;
        }
        // Override en cours : son mode, réappliqué à chaque passage (un bouton du Heatzy ne le
        // défait pas), même maison vide ; ni consignes ramenées ni délestage.
        const override = overrides[did];
        const boost = boosts[did];
        if (override) {
          try {
            await setDeviceMode(did, override.mode);
            actions.push(`${device.name}: ${override.mode} (override jusqu'à ${overrideEndLabel(override.until, now)})`);
          } catch (e) {
            const msg = e instanceof Error ? e.message : "Unknown error";
            failures.push(`${device.name}: ${msg}`);
            if (readingByDid.get(did)?.online !== false && device.alerts !== false) {
              failedDevices.push(device.name);
              alertFailures.push(`${device.name}: ${msg}`);
            }
          }
          // La consigne temporaire est tenue même si le mode vient d'être refusé.
          if (boost) await holdBoost(did, device.name, zone, boost);
          await sleep(100);
          continue;
        }
        // Aucune réservation autour : rien d'imposé, sauf la consigne temporaire posée à la main.
        if (mode === null || situation === "vacant") {
          if (boost) await holdBoost(did, device.name, zone, boost);
          continue;
        }

        try {
          await setDeviceMode(did, mode);
          if (shedNow) {
            actions.push(`${device.name}: eco (délesté, au lieu de ${expected})`);
          } else if (earlyApplied.has(zone.id) && PREHEAT_GAP_SITUATIONS.has(situation)) {
            actions.push(`${device.name}: pré-chauffage confort anticipé (selon l'écart)`);
          } else if (mode === "cft" && expected === "presence") {
            const raw = readingByDid.get(did)?.attrs?.cur_temp;
            const c = typeof raw === "number" ? raw / 10 : null;
            const shown =
              c === null
                ? `sous ${EVENING_CFT.thresholdC} °C`
                : c < EVENING_CFT.thresholdC
                  ? `${String(c).replace(".", ",")} °C < ${EVENING_CFT.thresholdC} °C`
                  : `${String(c).replace(".", ",")} °C, libérée au prochain relevé à ${EVENING_CFT.thresholdC} °C ou plus`;
            actions.push(`${device.name}: confort du soir d'arrivée (${shown})`);
          } else {
            const label = LABEL[situation];
            actions.push(label.startsWith("(") ? `${device.name}: ${mode} ${label}` : `${device.name}: ${label}`);
          }
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Unknown error";
          failures.push(`${device.name}: ${msg}`);
          // Un radiateur vu hors ligne à ce passage refuse forcément son mode : c'est
          // `heating-health` qui le signale (2 contrôles de suite), pas cette alerte.
          if (readingByDid.get(did)?.online !== false && device.alerts !== false) {
            failedDevices.push(device.name);
            alertFailures.push(`${device.name}: ${msg}`);
          }
          console.error(`Heating automation error for ${device.name}:`, e);
        }
        // Consignes montées par un voyageur : ramenées à celles de la zone. Un échec ici n'est
        // pas un mode refusé : il est noté à part, sans alerte (le passage suivant réessaie).
        const reading = readingByDid.get(did);
        if (boost) {
          // Consigne temporaire en cours : tenue à la place de celle de la zone, jamais ramenée.
          await holdBoost(did, device.name, zone, boost);
        } else if (heated && reading && setpointsAboveZone(reading.attrs, effectiveZone(zone, did))) {
          const target = effectiveZone(zone, did);
          try {
            await setDeviceTemperatures(did, target.cftTemp!, target.ecoTemp!);
            setThisPass.add(did);
            actions.push(
              `${device.name}: consignes ramenées (${Number(reading.attrs!.cft_temp) / 10}/${Number(reading.attrs!.eco_temp) / 10} → ${target.cftTemp! / 10}/${target.ecoTemp! / 10} °C)`,
            );
          } catch (e) {
            actions.push(`${device.name}: consignes non ramenées (${e instanceof Error ? e.message : "erreur"})`);
          }
        }
        await sleep(100);
      }
    }

    // ─── Consignes des chambres pendant le risque, et leur remise ───
    // Après la boucle : un radiateur sous override ou en consigne temporaire est baissé aussi. Une
    // remise n'est effacée de la liste qu'une fois acceptée ; Redis illisible : rien n'est fait.
    if (lowered) {
      const before = lowered.size;
      let loweredChanged = false;
      for (const zone of config.zones) {
        for (const device of zone.devices) {
          const did = device.did;
          if (lockedDevices.has(did)) continue;
          if (setThisPass.has(did)) {
            // Ramené à la consigne baissée par la boucle : suivi pour la remise, sans 2e commande.
            if (risk.active && ROOM_ZONES.has(zone.id) && !lowered.has(did)) {
              lowered.add(did);
              loweredChanged = true;
            }
            continue;
          }
          const target = effectiveZone(zone, did);
          if (target.cftTemp === undefined || target.ecoTemp === undefined) continue;
          const attrs = readingByDid.get(did)?.attrs;
          const actualCft = attrs && typeof attrs.cft_temp === "number" ? attrs.cft_temp : undefined;
          const action = riskSetpointAction({
            risk: risk.active,
            roomZone: ROOM_ZONES.has(zone.id),
            lowered: lowered.has(did),
            actualCft,
            loweredCft: target.cftTemp,
          });
          if (action === "none") {
            // Déjà à la consigne baissée (posée par un passage précédent) : suivi pour la remise.
            if (risk.active && ROOM_ZONES.has(zone.id) && !lowered.has(did)) {
              lowered.add(did);
              loweredChanged = true;
            }
            continue;
          }
          try {
            await setDeviceTemperatures(did, target.cftTemp, target.ecoTemp);
            if (action === "lower") {
              lowered.add(did);
              actions.push(`${device.name}: consigne confort ${target.cftTemp / 10} °C (risque de dépassement)`);
            } else {
              lowered.delete(did);
              actions.push(`${device.name}: consigne confort rendue, ${target.cftTemp / 10} °C`);
            }
            loweredChanged = true;
          } catch (e) {
            actions.push(
              `${device.name}: consigne ${action === "lower" ? "baissée" : "rendue"} refusée, réessayée au prochain passage (${e instanceof Error ? e.message : "erreur"})`,
            );
          }
          await sleep(100);
        }
      }
      if (loweredChanged || lowered.size !== before) await saveLoweredDevices(lowered);
    }

    // Alerte sur les radiateurs qui n'ont pas pris leur mode — règle commune (`reportAlerts`) :
    // deux passages de suite, jamais répétée, rétablissement en priorité 1. Un envoi raté remet
    // l'état tel qu'avant (l'ancien `alertTransition` + `send().catch()` le laissait « ouvert » :
    // l'alerte était perdue). Pendant une coupure, ils sont hors ligne par force : l'alerte de
    // coupure suffit, l'état n'avance pas.
    if (!cutOngoing) {
      await reportAlerts(
        "heating-automation",
        failedDevices.map((name, i) => ({ id: name, priority: 4, line: `  - ${alertFailures[i]}` })),
        sendHeatingAlert,
        {
          title: (c) => `${c.length} radiateur(s) n'ont pas pris leur mode`,
          intro: `Situation : ${situation}`,
          recoveredTitle: "Tous les radiateurs ont repris leur mode",
          recoveredBody: "Plus aucun échec de commande.",
          confirmAfter: 2,
          now,
        },
      ).catch((e) => console.error("[heating-automation] alerte:", e instanceof Error ? e.message : e));
    }

    // Journal des températures des pièces (`lib/heating-temps.ts`), pour mesurer la vitesse de
    // montée : radiateurs tenus à la main ou zone délestée, hors mesure. Ne lève jamais.
    if (readings) {
      const held = new Set<string>([...lockedDevices, ...Object.keys(overrides), ...eveningApplied]);
      for (const r of readings) if (shedZones.has(r.zoneId)) held.add(r.did);
      await appendTempsEntry(
        tempsEntry({ at: now, situation, outdoorC: await readCachedOutdoorTemperature(), readings, held }),
      );
    }

    // Détection du départ, en observation : après la pose des modes, rien n'en revient vers le
    // chauffage. Fenêtre de 5 h à D + 30 min, disjointe de celle du relevé de la porte.
    const departure = await runDepartureObservation({
      bookings: allBookings,
      today,
      now,
      readings,
      lockedDids: lockedDevices,
      ignoredDids: alertIgnoredDids(config),
      startedAt,
    });

    // Serrure non verrouillée après le départ (`lib/departure-detection.ts`) : alerte au 2e relevé.
    const doorCheck = await runDepartureLockCheck(allBookings, today, now);
    // Son relevé est reporté sur l'état du départ (icône « partis sans verrouiller »), sans relire.
    await recordDoorCheck(allBookings, today, doorCheck, now);

    await beat("heating-automation", "ok");
    await reportCronRun("heating-automation", "Automation du chauffage", sendHeatingAlert, null).catch(() => {});
    return NextResponse.json({
      success: true,
      situation,
      powerRisk: {
        active: risk.active,
        source: risk.source,
        reasons: risk.reasons,
        since: risk.since,
        guests,
        comfortOverrides,
        ...(measure && {
          measure: { lastA: measure.last.a, peakA: measure.peakA, shed: measure.shed, at: measure.last.at, count: measure.count },
        }),
      },
      departureLock: { status: doorCheck.status, detail: doorCheck.detail },
      departure: departure && { mode: departure.mode, detail: departure.detail },
      estimatedLoadW: estimatedW,
      capW: ELECTRICAL_BUDGET.radiatorCapW,
      sheddingMode: LOAD_SHEDDING_MODE,
      preheatGap: { mode: PREHEAT_GAP_MODE, zones: preheatReport },
      eveningCft: { mode: EVENING_CFT_MODE, kept: eveningKept.size, released: eveningReleasedNames.length },
      shedZones: [...shedZones],
      measuredShedZone,
      observedShedZones: observedShed,
      powerCut,
      actions,
      failures,
      timestamp: now.toISOString(),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    await beat("heating-automation", "error");
    await reportCronRun("heating-automation", "Automation du chauffage", sendHeatingAlert, message).catch(() => {});
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
