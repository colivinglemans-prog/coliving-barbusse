import { NextRequest, NextResponse } from "next/server";
import {
  clearBoost,
  getBoosts,
  getFullZoneConfig,
  getLockedDevices,
  getSummerMode,
  setBoost,
  setDeviceTemperatures,
} from "@/lib/heatzy";
import { boostRaisesZone, endBoost, newBoost } from "@/lib/heating-boosts";
import { guard } from "@/lib/auth";
import type { HeatzyZone } from "@/lib/types";

/**
 * Consigne confort temporaire (`lib/heating-boosts.ts`, 2026-12-08) : admin seul, comme l'override.
 * POST `{ deviceId | zoneId, temp, hours }` la pose (temp en °C, parmi `BOOST_TEMPS_C`) et
 * l'envoie tout de suite aux radiateurs ; DELETE `?deviceId=` ou `?zoneId=` l'annule sur les
 * radiateurs qui en ont une et remet aussitôt les consignes de la zone (refusée : reprise par
 * `heating-automation` au passage suivant, `refused` les liste). Ne touche pas au mode : se cumule avec un override.
 *
 * Sont sautés (et listés) : les radiateurs verrouillés en hors-gel, et ceux dont la zone a déjà
 * une consigne confort égale ou plus haute. Personne de visé ⇒ 409. Mode été ⇒ 409 (tout est à
 * l'arrêt, une consigne n'y changerait rien).
 */

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type Target = { zone: HeatzyZone; device: HeatzyZone["devices"][number] };

async function findTargets(deviceId: unknown, zoneId: unknown): Promise<Target[] | null> {
  const config = await getFullZoneConfig();
  if (typeof deviceId === "string" && deviceId) {
    for (const zone of config.zones) {
      const device = zone.devices.find((d) => d.did === deviceId);
      if (device) return [{ zone, device }];
    }
    return null;
  }
  if (typeof zoneId === "string" && zoneId) {
    const zone = config.zones.find((z) => z.id === zoneId);
    return zone ? zone.devices.map((device) => ({ zone, device })) : null;
  }
  return null;
}

export async function POST(request: NextRequest) {
  const refus = await guard.denyNonAdmin(request);
  if (refus) return refus;

  try {
    const body = (await request.json()) as { deviceId?: unknown; zoneId?: unknown; temp?: unknown; hours?: unknown };
    const targets = await findTargets(body.deviceId, body.zoneId);
    if (!targets) {
      return NextResponse.json({ error: "Radiateur ou zone inconnus" }, { status: 400 });
    }
    const boost = newBoost(body.temp, body.hours, new Date());
    if (!boost) {
      return NextResponse.json({ error: "Température ou durée non proposées" }, { status: 400 });
    }
    if (await getSummerMode()) {
      return NextResponse.json({ error: "Mode été : le chauffage est à l'arrêt" }, { status: 409 });
    }

    const locked = await getLockedDevices({ fresh: true });
    const skippedLocked = targets.filter((t) => locked.has(t.device.did)).map((t) => t.device.name);
    const skippedNotHigher = targets
      .filter((t) => !locked.has(t.device.did) && !boostRaisesZone(boost, t.zone))
      .map((t) => t.device.name);
    const free = targets.filter((t) => !locked.has(t.device.did) && boostRaisesZone(boost, t.zone));
    if (free.length === 0) {
      return NextResponse.json(
        {
          error: skippedLocked.length > 0 && skippedNotHigher.length === 0
            ? "Radiateur verrouillé en hors-gel : le déverrouiller d'abord"
            : "La consigne de la zone est déjà à ce niveau ou plus haut",
        },
        { status: 409 },
      );
    }

    const refused: string[] = [];
    for (const { zone, device } of free) {
      // La consigne d'abord (persiste même si Heatzy refuse : le passage suivant la reposera).
      await setBoost(device.did, boost);
      try {
        await setDeviceTemperatures(device.did, boost.cftTemp, zone.ecoTemp!);
      } catch (e) {
        console.error("Setpoint boost: failed to set temperatures on", device.did, e);
        refused.push(device.name);
      }
      await sleep(100);
    }

    return NextResponse.json({
      success: true,
      boost,
      applied: free.map((t) => t.device.name),
      skippedLocked,
      skippedNotHigher,
      refused,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("Setpoint boost route error:", error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const refus = await guard.denyNonAdmin(request);
  if (refus) return refus;

  try {
    const params = request.nextUrl.searchParams;
    const targets = await findTargets(params.get("deviceId"), params.get("zoneId"));
    if (!targets) {
      return NextResponse.json({ error: "Radiateur ou zone inconnus" }, { status: 400 });
    }

    // Seuls les radiateurs qui ont une consigne temporaire : les autres ne sont pas touchés.
    const boosts = await getBoosts();
    const now = new Date();
    const refused: string[] = [];
    for (const { zone, device } of targets) {
      const boost = boosts[device.did];
      if (!boost) continue;
      if (zone.cftTemp === undefined || zone.ecoTemp === undefined) {
        await clearBoost(device.did);
        continue;
      }
      // Arrêtée d'abord (échue, plus tenue) ; effacée une fois la zone remise. Remise refusée :
      // `heating-automation` la réessaie au passage suivant.
      await setBoost(device.did, endBoost(boost, now));
      try {
        await setDeviceTemperatures(device.did, zone.cftTemp, zone.ecoTemp);
        await clearBoost(device.did);
      } catch (e) {
        console.error("Setpoint boost cancel: zone temperatures not set on", device.did, e);
        refused.push(device.name);
      }
      await sleep(100);
    }

    return NextResponse.json({ success: true, refused });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("Setpoint boost route error:", error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
