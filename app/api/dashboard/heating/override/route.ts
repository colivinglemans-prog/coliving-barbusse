import { NextRequest, NextResponse } from "next/server";
import {
  clearOverride,
  getFullZoneConfig,
  getLockedDevices,
  getSummerMode,
  resetTarget,
  setDeviceMode,
  setOverride,
} from "@/lib/heatzy";
import { newOverride } from "@/lib/heating-overrides";
import { getActiveBookings } from "@/lib/bookings";
import { withStayHours } from "@/lib/stay-hours";
import { nowParis, todayParis } from "@sejour/socle/lib/time";
import { guard } from "@/lib/auth";

/**
 * Override temporaire d'un radiateur (`lib/heating-overrides.ts`) : admin seul, comme le verrou.
 * POST `{ deviceId, mode, hours }` le pose ; DELETE `?deviceId=` l'annule et remet aussitôt le
 * mode attendu du moment.
 */

async function findDevice(deviceId: string) {
  const config = await getFullZoneConfig();
  for (const zone of config.zones) {
    const device = zone.devices.find((d) => d.did === deviceId);
    if (device) return { zone, device };
  }
  return null;
}

export async function POST(request: NextRequest) {
  const refus = await guard.denyNonAdmin(request);
  if (refus) return refus;

  try {
    const body = (await request.json()) as { deviceId?: unknown; mode?: unknown; hours?: unknown };
    const deviceId = typeof body.deviceId === "string" ? body.deviceId : "";
    if (!deviceId || !(await findDevice(deviceId))) {
      return NextResponse.json({ error: "Radiateur inconnu" }, { status: 400 });
    }
    const override = newOverride(body.mode, body.hours, new Date());
    if (!override) {
      return NextResponse.json({ error: "Mode ou durée non proposés" }, { status: 400 });
    }
    if ((await getLockedDevices({ fresh: true })).has(deviceId)) {
      return NextResponse.json({ error: "Radiateur verrouillé en hors-gel : le déverrouiller d'abord" }, { status: 409 });
    }

    // L'override d'abord (persiste même si Heatzy refuse : le passage suivant réessaiera).
    await setOverride(deviceId, override);

    let modeSet = false;
    // Mode été : tout est à l'arrêt, l'automatisation suspendue ; l'override attend sa fin.
    if (!(await getSummerMode())) {
      try {
        await setDeviceMode(deviceId, override.mode);
        modeSet = true;
      } catch (e) {
        console.error("Override: failed to set mode on", deviceId, e);
      }
    }

    return NextResponse.json({ success: true, override, modeSet });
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
    const deviceId = request.nextUrl.searchParams.get("deviceId") ?? "";
    const found = deviceId ? await findDevice(deviceId) : null;
    if (!found) {
      return NextResponse.json({ error: "Radiateur inconnu" }, { status: 400 });
    }

    await clearOverride(deviceId);

    // Rendu tout de suite à l'automatisation : le mode du moment, sans attendre 15 min.
    let mode: string | null = null;
    if (!(await getSummerMode()) && !(await getLockedDevices({ fresh: true })).has(deviceId)) {
      try {
        const paris = nowParis();
        const bookings = await withStayHours(getActiveBookings());
        const target = resetTarget(bookings, todayParis(), paris.getHours(), found.zone, found.device, paris.getMinutes());
        await setDeviceMode(deviceId, target.mode);
        mode = target.mode;
      } catch (e) {
        console.error("Override cancel: expected mode not set on", deviceId, e);
      }
    }

    return NextResponse.json({ success: true, mode });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("Override route error:", error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
