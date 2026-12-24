import { NextRequest, NextResponse } from "next/server";
import { verifyCronAuth } from "@sejour/socle/lib/cron-auth";
import {
  getConnectivity,
  isUnreachable,
  getWaterHeaterStatus,
  getExpectedSettings,
  heatPumpStalled,
  heaterDead,
  heaterIdle,
  waterTemperature,
  keepManualBoost,
  HEATER_DEAD,
  HEATER_IDLE,
  PAC_STALL,
  setAbsenceMode,
  setDHWMode,
  setBoostMode,
  setTargetTemperature,
} from "@/lib/cozytouch";
import {
  arrivalWithinHours,
  getBookingsAround,
  guestsAround,
  nextDay,
  preheatOnlyGuests,
  waterHeaterGuests,
} from "@/lib/bookings";
import { withStayHours } from "@/lib/stay-hours";
import { sendWaterHeaterAlert } from "@/lib/alerts";
import { beat } from "@/lib/heartbeat";
import { runVacantCut } from "@/lib/vacant-cut-run";
import { applyWaterHeaterCommands } from "@/lib/water-heater-commands";
import { confirmedIds, reportAlerts, reportCronRun } from "@/lib/alert-memory";
import { todayParis, nowParis, tomorrowParis } from "@sejour/socle/lib/time";
import { freshLoad, readHeatingLoad, recordLoadDay } from "@/lib/heating-state";
import {
  absenceSince,
  appendWaterHeaterLog,
  claimHourlyLogSlot,
  entryOlderThan,
  logEntry,
  readWaterHeaterLog,
  thermoPowerW,
  resetBoostSince,
  targetRaisedWithin,
  trackBoostSince,
} from "@/lib/water-heater-log";
import { heatingFindings } from "@/lib/water-heater-heating";
import { getOutdoorTemperature } from "@/lib/weather";
import {
  boostIsPlanned,
  eveningCold,
  isArrivalDay,
  plannedActive,
  plannedRecent,
  plannedStopReason,
  rechargeDecision,
  type PlannedBoost,
} from "@/lib/water-heater-planned";
import { readHeaterKick, readPlannedBoost, saveHeaterKick, savePlannedBoost } from "@/lib/water-heater-planned-state";
import { kickDecision, kickInProgress, kickLoadStop, type HeaterKick, type KickDecision } from "@/lib/water-heater-kick";
import { readLatestReading } from "@/lib/power-reading-state";
import { READING_FRESH_MS } from "@/lib/power-reading";

/**
 * Pilotage du ballon thermo, toutes les 15 min (cron-job.org).
 *
 * Éco 60 °C en séjour, dès 12 h la veille de l'arrivée (50 °C maison vide), jamais de boost automatique. **Absence aux heures de pic**
 * (`PEAK_WINDOWS`, `lib/cozytouch.ts` : 4 h 38-7 h et 16 h 38-22 h) à 9 kVA seulement
 * (`PEAK_ABSENCE`) : plus d'Absence depuis le passage à 12 kVA (06/12/2026).
 *
 * Depuis la panne du 5-6/12/2026, ce passage surveille aussi la chauffe (alerte
 * `water-heater-heating`, deux passages de suite) : **thermo arrêté** (`heaterDead`, voyageurs
 * là, eau sous 30 °C, compteur d'énergie figé depuis 1 h) et **PAC à l'arrêt** (`heatPumpStalled`,
 * compteur d'heures figé depuis 2 h). Et il laisse tourner une **marche forcée lancée à la main**
 * tant que l'eau est froide (`keepManualBoost`, 3 h au plus).
 *
 * Depuis le 23/12, aussi **thermo bloqué** (`heaterIdle` : compteur d'énergie figé depuis 2 h,
 * eau du milieu à 10 °C ou plus sous la consigne, souvent après une coupure de courant ; gravité 4
 * avec des voyageurs ou une arrivée dans les 48 h, 3 sinon).
 *
 * Thermo arrêté ou bloqué confirmé, voyageurs là, hors de la fenêtre du soir : **relance automatique**
 * (`lib/water-heater-kick.ts`, lot 1.3) — `manualEcoInactive`, retour en Éco, puis marche forcée
 * si le compteur d'énergie reste figé ; priorité 4 à la relance, 5 si elle échoue.
 *
 * Ordre des commandes : boost coupé d'abord ; mode et consigne ensuite ; **l'Absence en dernier**,
 * qu'on la pose ou qu'on la lève — on ne sait pas si un changement de mode ou de consigne la fait
 * sortir d'Absence sur l'ÉGÉO, elle doit donc être la dernière commande reçue. Chaque commande a
 * son `try` : un refus du mode n'empêche plus l'Absence (`lib/water-heater-commands.ts`). Une
 * commande refusée : alerte `water-heater-commands` (deux passages) et réponse 502.
 */
// Lectures en parallèle puis jusqu'à quatre commandes Overkiz, 10 s chacune au pire
// (`AbortSignal.timeout`). L'Absence de pic est la **dernière** : 30 s pouvaient la couper
// derrière trois commandes lentes. 60 s, le plafond du plan Hobby.
export const maxDuration = 60;
export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const now = new Date();
    const paris = nowParis();
    const today = todayParis();
    const hour = paris.getHours();

    // 300 L coupé maison vide (lot 1.6, `lib/vacant-cut.ts`) : la décision pour le Shelly, avant
    // tout le reste (un thermo injoignable ne doit pas la bloquer). Ne lève jamais.
    const vacant = await runVacantCut(today, now);
    const vacantCut = vacant && {
      mode: vacant.mode,
      cut: vacant.cut,
      from: vacant.from,
      until: vacant.until,
      nextArrival: vacant.nextArrival,
      gapNights: vacant.gapNights,
    };

    const [bookings, status, log, connectivity] = await Promise.all([
      // Arrivées jusqu'à après-demain : préchauffe dès 12 h la veille (`waterHeaterGuests`, qui
      // ne lit qu'aujourd'hui et demain) et gravité du thermo bloqué (arrivée dans les 48 h).
      withStayHours(getBookingsAround(today, nextDay(tomorrowParis()))),
      getWaterHeaterStatus(),
      readWaterHeaterLog(24),
      getConnectivity().catch(() => null),
    ]);

    // Thermo injoignable (circuit du garage coupé le 10/11 au soir, maison vide) : alerte après
    // deux passages de suite, règle commune ; aucune commande envoyée dans le vide.
    const unreachable = connectivity !== null && isUnreachable(connectivity);
    // Voyageurs là ou arrivant d'ici demain → 5 (douches froides), sinon 3. Beds24 illisible :
    // gravité 3 (pas d'escalade pour une panne de Beds24), mais l'envoi part en 5.
    const reachGuests: boolean | null = unreachable
      ? await getBookingsAround(today, tomorrowParis())
          .then((b) => guestsAround(b, today, tomorrowParis()))
          .catch((e) => {
            console.error("[water-heater-automation] réservations illisibles:", e instanceof Error ? e.message : e);
            return null;
          })
      : false;
    await reportAlerts(
      "water-heater-reach",
      unreachable
        ? [
            {
              id: "unreachable",
              priority: reachGuests ? 5 : 3,
              line: `Le thermo ne répond plus à Cozytouch (appareil ${connectivity!.deviceAvailable === false ? "indisponible" : "?"}, passerelle ${connectivity!.gatewayStatus ?? "?"}). Les ballons sont dans le garage : circuit du garage coupé ? Il faut réarmer, sinon plus d'eau chaude.`,
            },
          ]
        : [],
      sendWaterHeaterAlert,
      {
        title: () => "Thermo injoignable — circuit du garage coupé ?",
        recoveredTitle: "Thermo de nouveau joignable",
        recoveredBody: "Cozytouch voit de nouveau le thermo.",
        priority: () => (reachGuests === false ? 3 : 5),
      },
    ).catch(() => {});
    if (unreachable) {
      await beat("water-heater-automation", "ok");
      await reportCronRun("water-heater-automation", "Automation de l'eau chaude", sendWaterHeaterAlert, null).catch(() => {});
      return NextResponse.json({ success: true, unreachable: true, connectivity, vacantCut, timestamp: now.toISOString() });
    }
    const tomorrow = tomorrowParis();
    const guests = waterHeaterGuests(bookings, today, tomorrow, hour);
    const { profile, peak, ...settings } = getExpectedSettings(guests, hour, paris.getMinutes());
    const earlier = entryOlderThan(log, now, PAC_STALL.afterMs, "heatPumpHours");
    const [planned, kick] = await Promise.all([readPlannedBoost(), readHeaterKick()]);
    // L'appoint d'une marche forcée planifiée (en cours ou finie depuis moins de 2 h), ou d'une
    // relance en cours, n'est pas une PAC à l'arrêt.
    const stalled = plannedRecent(planned, now) || kickInProgress(kick ?? null)
      ? null
      : heatPumpStalled(status, earlier, now, absenceSince(log, earlier?.at));
    const dead = heaterDead(status, entryOlderThan(log, now, HEATER_DEAD.afterMs, "energy"), now);
    // Thermo bloqué (23/12) : compteur d'énergie figé 2 h, eau du milieu loin de la consigne.
    const idleEarlier = entryOlderThan(log, now, HEATER_IDLE.afterMs, "energy");
    const idle = heaterIdle(
      status,
      idleEarlier,
      now,
      absenceSince(log, idleEarlier?.at),
      targetRaisedWithin(log, now, HEATER_IDLE.afterRaiseMs, status.targetTemperature),
    );

    // Marche forcée lancée à la main sur une eau froide : ni le boost ni le mode ne sont touchés.
    const boostSince = await trackBoostSince(status.boostActive, now, status.isAvailable);
    // Un boost allumé par la marche forcée planifiée n'est pas une marche forcée lancée à la main.
    const manualBoost = !boostIsPlanned(planned, boostSince) && keepManualBoost(status, boostSince, now);

    const water = waterTemperature(status);
    const minuteOfDay = hour * 60 + paris.getMinutes();
    const journal: string[] = [];

    // Relance automatique (`lib/water-heater-kick.ts`) : `dead` ou `idle` vrai à ce passage et déjà
    // confirmé.
    // État Redis illisible (`undefined`) : pas de relance sans savoir où l'on en est.
    const open = await confirmedIds("water-heater-heating");
    // Charge de la maison : radiateurs estimés (moins de 20 min) et mesure du Shelly (moins de 3 min).
    const radiators = freshLoad(await readHeatingLoad(), now);
    const reading = await readLatestReading();
    const houseA = reading && now.getTime() - Date.parse(reading.at) < READING_FRESH_MS ? reading.a : null;
    const radiatorsW = radiators ? radiators.totalW : null;
    // Pour démarrer, place pour l'appoint (32 A) ; une fois lancée, 40 A (`kickLoadStop`).
    const loadStart = kickLoadStop(radiatorsW, houseA, "start");
    const loadStop = kickLoadStop(radiatorsW, houseA, "run");
    let kickDec: KickDecision =
      kick === undefined || manualBoost
        ? { action: "none" }
        : kickDecision({
            current: kick,
            deadConfirmed: dead === true && open.has("dead"),
            idleConfirmed: idle === true && open.has("idle"),
            target: status.targetTemperature,
            guests,
            minuteOfDay,
            energy: status.energyConsumption,
            now,
          });
    // Garde de charge (décision du 23/12) : pas de relance qui finirait en marche forcée sur une
    // maison chargée ; au pas de la marche forcée, la relance s'arrête là.
    // Départ retenu : dans la réponse seulement (un journal toutes les 15 min serait du bruit).
    const kickHeldBy = loadStart && kickDec.action === "start" ? loadStart : null;
    if (kickHeldBy) kickDec = { action: "none" };
    let interruptedBy = kickDec.action === "interrupted" ? "soirée" : null;
    if (loadStart && kickDec.action === "boost" && kick) {
      kickDec = { action: "interrupted", kick: { ...kick, step: "done", outcome: "interrompu", endedAt: now.toISOString() } };
      interruptedBy = loadStart;
    }
    let kickNow: HeaterKick | null = kick ?? null;
    let plannedNow: PlannedBoost | null = planned;
    let kickMode = false;
    if (kickDec.action === "start") {
      // Non enregistrée : pas lancée, faute de pouvoir la suivre.
      if (await saveHeaterKick(kickDec.kick)) {
        kickNow = kickDec.kick;
        kickMode = true;
        journal.push("relance : mode manualEcoInactive");
        // Une recharge de l'après-midi en cours figerait le mode : elle s'arrête, la relance passe.
        if (plannedActive(plannedNow) && plannedNow.reason === "recharge") {
          plannedNow = { ...plannedNow, endedAt: now.toISOString(), endReason: "relance du thermo" };
          await savePlannedBoost(plannedNow);
          journal.push("recharge arrêtée (relance du thermo)");
        }
        // Nouvel essai après une interruption : déjà annoncé, journal seulement.
        if (kick?.outcome !== "interrompu") {
          await sendWaterHeaterAlert(
            dead === true ? "Ballon arrêté : relance automatique" : "Ballon bloqué : relance automatique",
            `Eau à ${water ?? "?"} °C pour une consigne de ${status.targetTemperature} °C, compteur d'énergie figé, ${guests} personne(s). Passage en manualEcoInactive, retour en Éco au passage suivant, puis marche forcée s'il ne repart pas et si la maison n'est pas trop chargée.`,
            4,
          ).catch((e) => console.error("[water-heater-automation] alerte relance:", e instanceof Error ? e.message : e));
        }
      }
    } else if (kickDec.action === "boost") {
      if (await savePlannedBoost(kickDec.boost)) {
        plannedNow = kickDec.boost;
        journal.push("relance : marche forcée");
      }
      // Enregistrée même si la marche forcée ne l'est pas : l'échec sera constaté dans 30 min.
      if (await saveHeaterKick(kickDec.kick)) kickNow = kickDec.kick;
    } else if (kickDec.action === "interrupted") {
      if (await saveHeaterKick(kickDec.kick)) kickNow = kickDec.kick;
      journal.push(`relance interrompue : ${interruptedBy ?? "soirée"}`);
    } else if (kickDec.action === "recovered" || kickDec.action === "failed") {
      if (await saveHeaterKick(kickDec.kick)) kickNow = kickDec.kick;
      journal.push(kickDec.action === "recovered" ? "relance : thermo reparti" : "relance : échec");
      if (kickDec.action === "failed") {
        await sendWaterHeaterAlert(
          "Ballon : la relance a échoué",
          `Le compteur d'énergie n'a pas bougé 30 min après la marche forcée (eau à ${water ?? "?"} °C, ${guests} personne(s)). Il faut aller voir le thermo : disjoncteur du garage, réarmement.`,
          5,
        ).catch((e) => console.error("[water-heater-automation] alerte relance:", e instanceof Error ? e.message : e));
      }
    }

    // Marche forcée de la relance : arrêtée à la consigne − 5 °C, à son échéance, sans voyageurs,
    // ou sur une maison chargée (la relance est alors interrompue, pas un échec).
    if (plannedActive(plannedNow) && plannedNow.reason === "kick" && kickDec.action !== "boost") {
      const ownStop = plannedStopReason(plannedNow, water, guests, now);
      const byLoad = ownStop === null && loadStop !== null;
      const stop = ownStop ?? loadStop;
      if (stop) {
        plannedNow = { ...plannedNow, endedAt: now.toISOString(), endReason: stop };
        await savePlannedBoost(plannedNow);
        journal.push(`marche forcée de la relance arrêtée (${stop})`);
        if (byLoad && kickNow && kickNow.step === "boost") {
          const interrupted: HeaterKick = { ...kickNow, step: "done", outcome: "interrompu", endedAt: now.toISOString() };
          if (await saveHeaterKick(interrupted)) kickNow = interrupted;
        }
      }
    }

    // Recharge de l'après-midi (`lib/water-heater-planned.ts`) : sous 50 °C, marche forcée jusqu'à
    // 55 °C, 3 h au plus, 14 h-18 h (10 h-14 h le jour d'une arrivée), radiateurs estimés sous 6 kW.
    // Jamais pendant une relance. La veille d'une arrivée, les arrivants de demain ne comptent pas :
    // la préchauffe dès 12 h se fait par la PAC, pas par la résistance (décision du 23/12).
    const rechargeGuests = guests - preheatOnlyGuests(bookings, tomorrow, hour);
    const recharge = manualBoost || kickInProgress(kickNow)
      ? ({ action: "none" } as const)
      : rechargeDecision({
          current: plannedNow,
          guests: rechargeGuests,
          arrivalDay: isArrivalDay(bookings, today),
          minuteOfDay,
          water,
          radiatorsW: radiators ? radiators.totalW : null,
          now,
        });
    // Maison trop chargée pour la relance (Shelly) : pas de recharge non plus.
    if (recharge.action === "start" && !loadStart) {
      // Non enregistrée (Redis) : pas lancée, faute de pouvoir l'arrêter proprement.
      if (await savePlannedBoost(recharge.boost)) plannedNow = recharge.boost;
    } else if (recharge.action === "stop" && plannedNow) {
      plannedNow = { ...plannedNow, endedAt: now.toISOString(), endReason: recharge.reason };
      await savePlannedBoost(plannedNow);
    }

    // Consigne comprise : le boost peut changer la consigne remontée (comportement non vérifié).
    // Marche forcée, à la main ou planifiée : mode et consigne figés.
    // Premier pas de la relance : `manualEcoInactive` pour ce passage seulement.
    const target =
      manualBoost || plannedActive(plannedNow)
        ? { ...settings, boost: true, mode: status.mode, targetTemperature: status.targetTemperature }
        : kickMode
          ? { ...settings, boost: false, mode: "manualEcoInactive" as const }
          : settings;

    // Ordre voulu, une commande par `try`, Absence toujours tentée en dernier
    // (`lib/water-heater-commands.ts`).
    const { applied, failures } = await applyWaterHeaterCommands(status, target, {
      setBoostMode,
      setDHWMode,
      setTargetTemperature,
      setAbsenceMode,
    });
    journal.push(...applied, ...failures.map((f) => `ÉCHEC ${f.label}`));
    // Boost coupé : la prochaine marche forcée repartira avec ses 3 h.
    if (applied.includes("boost on → off")) await resetBoostSince(null);

    // Charge du jour : radiateurs (estimés il y a moins de 20 min) + thermo, pour calibrer le
    // délestage (`recordLoadDay`, `lib/heating-state.ts`). Le thermo est mesuré par son compteur
    // d'énergie depuis la dernière entrée du journal (les états de puissance restent figés).
    const thermoW = thermoPowerW(log[0], status.energyConsumption, now);
    if (radiators && thermoW !== null) {
      await recordLoadDay(today, { totalW: radiators.totalW + thermoW }, now);
    }

    // Chauffe : thermo arrêté et PAC à l'arrêt (`heatingFindings`, `lib/water-heater-heating.ts`).
    // Règle commune : deux passages de suite, une seule fois, retour en 1. Une détection qui ne
    // sait pas reconduit un constat ouvert sans en ouvrir : pas de faux « la chauffe a repris ».
    const findings = heatingFindings({
      dead,
      stalled,
      idle,
      arrivalSoon: arrivalWithinHours(bookings, now, 48),
      open,
      guests,
      water: waterTemperature(status),
      target: status.targetTemperature,
      // L'extérieur ne sert qu'à qualifier un arrêt de la PAC (en cours ou déjà signalé, pour
      // que la gravité ne change pas d'un passage à l'autre) : pas d'appel sinon.
      outdoorC: stalled === true || open.has("pac-stalled") ? await getOutdoorTemperature() : null,
      error: status.error,
    });
    await reportAlerts("water-heater-heating", findings, sendWaterHeaterAlert, {
      title: (c) =>
        c.some((x) => x.id === "dead")
          ? "Ballon arrêté : plus d'eau chaude"
          : c.some((x) => x.id === "idle")
            ? "Ballon : thermo bloqué, il ne chauffe plus"
            : c.some((x) => x.id === "error")
              ? "Ballon : code d'erreur"
              : "Ballon : PAC à l'arrêt",
      intro: `Constaté à deux passages de suite (${guests} personne(s)).`,
      recoveredTitle: "Ballon : retour à la normale",
      recoveredBody: "Plus aucun constat : le thermo consomme de nouveau et ne signale plus d'erreur. S'il rechute dans les 12 h, l'alerte reviendra sans nouvelle relance automatique.",
    }).catch((e) => console.error("[water-heater-automation] alerte chauffe:", e instanceof Error ? e.message : e));

    if (recharge.action === "start" && plannedNow === recharge.boost) journal.push("recharge de l'après-midi lancée");
    if (recharge.action === "stop") journal.push(`recharge arrêtée (${recharge.reason})`);

    // Eau froide à 18 h malgré la recharge : priorité 4, deux passages de suite (règle commune).
    // Voyageurs présents seulement (`rechargeGuests`) : la veille d'une arrivée, maison vide, pas de
    // douches ce soir ni de recharge ; un thermo qui ne monte pas relève alors de « thermo bloqué »
    // (décision de l'hôte du 24/12/2026).
    await reportAlerts(
      "water-heater-evening",
      eveningCold({ hour, guests: rechargeGuests, water: waterTemperature(status) })
        ? [{ id: "cold-18", priority: 4, line: `Eau du thermo à ${waterTemperature(status)} °C à 18 h, ${rechargeGuests} personne(s).` }]
        : [],
      sendWaterHeaterAlert,
      {
        title: () => "Ballon : eau froide à 18 h",
        intro: "Malgré la recharge de l'après-midi : douches tièdes possibles ce soir.",
        recoveredTitle: "Ballon : contrôle de 18 h terminé",
        recoveredBody: "L'eau du thermo n'est plus signalée froide (remontée, ou contrôle de 18 h passé).",
      },
    ).catch((e) => console.error("[water-heater-automation] alerte eau froide:", e instanceof Error ? e.message : e));

    if (journal.length > 0 || (await claimHourlyLogSlot())) {
      await appendWaterHeaterLog(logEntry(now, guests, profile, peak, status, journal));
    }

    // Commandes refusées : règle commune (deux passages de suite, soit 15 min). Priorité 4 si
    // c'est l'Absence au pic (l'appoint reste actif : risque de coupure à 9 kVA), 3 sinon.
    await reportAlerts(
      "water-heater-commands",
      failures.map((f) => ({
        id: f.command,
        priority: f.command === "absence" && settings.absence ? 4 : 3,
        line: `  - ${f.label} : ${f.error.slice(0, 160)}`,
      })),
      sendWaterHeaterAlert,
      {
        title: (c) => (c.some((a) => a.id === "absence") ? "Ballon : Absence non posée" : "Ballon : commande refusée"),
        intro: `Refusé par Cozytouch à deux passages de suite (${guests} personne(s), ${peak ? "heure de pic" : "hors pic"}) :`,
        recoveredTitle: "Ballon : commandes de nouveau acceptées",
        recoveredBody: "Cozytouch accepte de nouveau les commandes de l'automation.",
      },
    ).catch((e) => console.error("[water-heater-automation] alerte commandes:", e instanceof Error ? e.message : e));

    // Le passage a tourné (battement `ok`, l'erreur de route n'est pas en cause) ; mais une commande
    // refusée n'est plus un « succès » : 502, que cron-job.org voit.
    await beat("water-heater-automation", "ok");
    if (failures.length === 0) {
      await reportCronRun("water-heater-automation", "Automation de l'eau chaude", sendWaterHeaterAlert, null).catch(() => {});
    }
    return NextResponse.json({
      success: failures.length === 0,
      failures: failures.map((f) => ({ command: f.command, error: f.error })),
      profile,
      guests,
      connectivity,
      peak,
      settings,
      vacantCut,
      heatPumpStalled: stalled,
      heaterDead: dead,
      heaterIdle: idle,
      manualBoost,
      kick: kickNow,
      kickHeldBy,
      recharge: recharge.action,
      plannedBoost: plannedNow,
      middleTemperature: status.middleTemperature,
      applied,
      timestamp: now.toISOString(),
    }, { status: failures.length === 0 ? 200 : 502 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    await beat("water-heater-automation", "error");
    await reportCronRun("water-heater-automation", "Automation de l'eau chaude", sendWaterHeaterAlert, message).catch(() => {});
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
