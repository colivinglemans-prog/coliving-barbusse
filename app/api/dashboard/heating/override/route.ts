import { NextRequest, NextResponse } from "next/server";
import {
  clearOverride,
  getFullZoneConfig,
  getLockedDevices,
  getOverrides,
  getSummerMode,
  resetTarget,
  setDeviceMode,
  setOverride,
} from "@/lib/heatzy";
import { newOverride } from "@/lib/heating-overrides";
import { earlyComfortZones } from "@/lib/heating-preheat-state";
import { countGuests, getActiveBookings } from "@/lib/bookings";
import { comfortOverrideWarning } from "@/lib/power-risk";
import { withStayHours } from "@/lib/stay-hours";
import { nowParis, todayParis } from "@sejour/socle/lib/time";
import { guard } from "@/lib/auth";
import type { HeatzyZone } from "@/lib/types";

/**
 * Override temporaire (`lib/heating-overrides.ts`) : admin seul, comme le verrou.
 * POST `{ deviceId | zoneId, mode, hours }` le pose — sur un radiateur, ou sur tous ceux d'une
 * zone (2026-12-08) ; DELETE `?deviceId=` ou `?zoneId=` l'annule et remet aussitôt le mode
 * attendu du moment (sur une zone : seulement ses radiateurs forcés, les autres ne sont pas
 * touchés). Une zone saute ses radiateurs verrouillés en hors-gel (listés dans la
 * réponse) ; un radiateur verrouillé visé seul est refusé (409).
 *
 * Forçage confort sur 5 radiateurs ou plus au total, voyageurs là (lot 1.4 du plan de délestage) :
 * 409 `{ needsConfirm: true, error }` tant que le corps ne porte pas `confirm: true`. Le dashboard
 * affiche l'avertissement et renvoie la demande si l'hôte confirme.
 */

type Target = { zone: HeatzyZone; device: HeatzyZone["devices"][number] };

/** Le radiateur visé, ou tous ceux de la zone visée ; `null` si ni l'un ni l'autre n'existe. */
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
    const body = (await request.json()) as {
      deviceId?: unknown;
      zoneId?: unknown;
      mode?: unknown;
      hours?: unknown;
      confirm?: unknown;
    };
    const targets = await findTargets(body.deviceId, body.zoneId);
    if (!targets) {
      return NextResponse.json({ error: "Radiateur ou zone inconnus" }, { status: 400 });
    }
    const override = newOverride(body.mode, body.hours, new Date());
    if (!override) {
      return NextResponse.json({ error: "Mode ou durée non proposés" }, { status: 400 });
    }
    const locked = await getLockedDevices({ fresh: true });
    const free = targets.filter((t) => !locked.has(t.device.did));
    if (free.length === 0) {
      return NextResponse.json({ error: "Radiateur verrouillé en hors-gel : le déverrouiller d'abord" }, { status: 409 });
    }

    if (override.mode === "cft" && body.confirm !== true) {
      const paris = nowParis();
      const [existing, bookings] = await Promise.all([getOverrides(), withStayHours(getActiveBookings())]);
      const warning = comfortOverrideWarning({
        mode: override.mode,
        existing,
        dids: free.map((t) => t.device.did),
        guests: countGuests(bookings, todayParis(), paris.getHours()),
      });
      if (warning) {
        return NextResponse.json({ error: warning.message, needsConfirm: true, count: warning.count }, { status: 409 });
      }
    }

    // Mode été : tout est à l'arrêt, l'automatisation suspendue ; l'override attend sa fin.
    const summer = await getSummerMode();
    const refused: string[] = [];
    for (const { device } of free) {
      // L'override d'abord (persiste même si Heatzy refuse : le passage suivant réessaiera).
      await setOverride(device.did, override);
      if (summer) continue;
      try {
        await setDeviceMode(device.did, override.mode);
      } catch (e) {
        console.error("Override: failed to set mode on", device.did, e);
        refused.push(device.name);
      }
    }

    return NextResponse.json({
      success: true,
      override,
      modeSet: !summer && refused.length === 0,
      applied: free.map((t) => t.device.name),
      skippedLocked: targets.filter((t) => locked.has(t.device.did)).map((t) => t.device.name),
      refused,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("Override route error:", error);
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

    const [summer, locked, overrides] = await Promise.all([
      getSummerMode(),
      getLockedDevices({ fresh: true }),
      getOverrides(),
    ]);
    const paris = nowParis();
    const bookings = summer ? [] : await withStayHours(getActiveBookings());
    const modes: Record<string, string | null> = {};
    // Une zone : ses radiateurs forcés seulement. Un radiateur visé seul : toujours (réponse d'avant).
    const cancelled = targets.length === 1 ? targets : targets.filter((t) => overrides[t.device.did]);
    const earlyZones = summer ? new Set<string>() : await earlyComfortZones(todayParis());
    for (const { zone, device } of cancelled) {
      await clearOverride(device.did);
      modes[device.name] = null;
      // Rendu tout de suite à l'automatisation : le mode du moment, sans attendre 15 min.
      if (summer || locked.has(device.did)) continue;
      try {
        const target = resetTarget(bookings, todayParis(), paris.getHours(), zone, device, paris.getMinutes(), earlyZones.has(zone.id));
        await setDeviceMode(device.did, target.mode);
        modes[device.name] = target.mode;
      } catch (e) {
        console.error("Override cancel: expected mode not set on", device.did, e);
      }
    }

    // `mode` : réponse d'avant pour un radiateur seul.
    return NextResponse.json({ success: true, mode: targets.length === 1 ? modes[targets[0].device.name] : undefined, modes });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("Override route error:", error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
