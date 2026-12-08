import type { HeatzyMode } from "./types";

/**
 * Override temporaire d'un radiateur, posé à la main depuis le dashboard (2026-11-30) : un mode
 * choisi (confort, éco, présence, hors-gel) tenu pendant une durée choisie, même hors séjour.
 * Logique pure, testée sans Redis (`tests/heating/overrides.test.ts`).
 *
 * Pendant l'override, `heating-automation` réapplique le mode forcé à chaque passage (un bouton
 * du Heatzy ne le défait pas) et `heating-reset` ignore le radiateur. À l'échéance, le passage
 * suivant de `heating-automation` le rend à l'automatisation avec le mode attendu du moment
 * (hors-gel si la maison est vide) et notifie en priorité 2.
 *
 * Distinct du verrou hors-gel (`lib/heating-locks.ts`) : le verrou est daté par les séjours,
 * l'override par l'heure. Les deux s'excluent (la route refuse un override sur un radiateur
 * verrouillé, poser un verrou efface l'override).
 */

/** Modes qu'un override peut tenir. `stop` exclu : le hors-gel suffit et protège du gel. */
export const OVERRIDE_MODES: readonly HeatzyMode[] = ["cft", "eco", "presence", "fro"];

/** Durées proposées au dashboard, en heures. */
export const OVERRIDE_HOURS: readonly number[] = [1, 2, 3, 4, 6, 8, 12, 24];

export interface HeatingOverride {
  mode: HeatzyMode;
  /** Fin de l'override, ISO 8601. */
  until: string;
  /** Pose de l'override, ISO 8601. */
  setAt: string;
}

export function isOverrideMode(mode: unknown): mode is HeatzyMode {
  return typeof mode === "string" && (OVERRIDE_MODES as readonly string[]).includes(mode);
}

export function isOverrideHours(hours: unknown): hours is number {
  return typeof hours === "number" && OVERRIDE_HOURS.includes(hours);
}

/** L'override posé maintenant, ou `null` si le mode ou la durée ne sont pas proposés. */
export function newOverride(mode: unknown, hours: unknown, now: Date): HeatingOverride | null {
  if (!isOverrideMode(mode) || !isOverrideHours(hours)) return null;
  return {
    mode,
    until: new Date(now.getTime() + hours * 3_600_000).toISOString(),
    setAt: now.toISOString(),
  };
}

/** Lecture tolérante d'une valeur Redis (objet déjà décodé ou chaîne JSON) ; illisible → `null`. */
export function parseOverride(raw: unknown): HeatingOverride | null {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;
  const o = value as Record<string, unknown>;
  if (!isOverrideMode(o.mode) || typeof o.until !== "string" || Number.isNaN(Date.parse(o.until))) return null;
  return { mode: o.mode, until: o.until, setAt: typeof o.setAt === "string" ? o.setAt : o.until };
}

/** Tout réglage daté par une échéance : override de mode, consigne temporaire (`lib/heating-boosts.ts`). */
interface Timed {
  until: string;
}

export function isOverrideActive(o: Timed, now: Date): boolean {
  return Date.parse(o.until) > now.getTime();
}

/** Les overrides (ou consignes temporaires) encore en cours à cet instant. */
export function activeOverrides<T extends Timed>(all: Readonly<Record<string, T>>, now: Date): Record<string, T> {
  return Object.fromEntries(Object.entries(all).filter(([, o]) => isOverrideActive(o, now)));
}

/** Les radiateurs dont l'override (ou la consigne temporaire) est arrivé à échéance (pile ou passé). */
export function overridesToRelease<T extends Timed>(all: Readonly<Record<string, T>>, now: Date): string[] {
  return Object.entries(all)
    .filter(([, o]) => !isOverrideActive(o, now))
    .map(([did]) => did);
}

/** « 18 h 30 », ou « demain 6 h » quand la fin tombe un autre jour (heure de Paris). */
export function overrideEndLabel(until: string, now: Date): string {
  const fmt = (d: Date) =>
    new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "numeric", minute: "2-digit" })
      .format(d)
      .replace(":", " h ")
      .replace(/ h 00$/, " h");
  const day = (d: Date) => new Intl.DateTimeFormat("fr-CA", { timeZone: "Europe/Paris" }).format(d);
  const end = new Date(until);
  return day(end) === day(now) ? fmt(end) : `demain ${fmt(end)}`;
}
