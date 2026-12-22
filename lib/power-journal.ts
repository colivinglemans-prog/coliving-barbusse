/**
 * Journal du délestage (lot 1.5) : par jour de Paris, le maximum de la maison, les minutes où le
 * 300 L était délesté, et les événements (300 L coupé ou rendu par le Shelly ; chambres à −1 °C,
 * étage en éco par le site). Fonctions pures (`tests/heating/power-journal.test.ts`) ; l'état vit
 * dans Redis (`lib/power-journal-state.ts`).
 */
import type { PowerReading } from "./power-reading";

export interface PowerDay {
  /** Jour de Paris, `YYYY-MM-DD`. */
  date: string;
  /** Pointe de la voie A (la maison) et son heure de réception. */
  maxA: number;
  maxAt: string;
  /** Minutes où le relais était fermé (300 L délesté), une par mesure. */
  shedMinutes: number;
  /** Mesures reçues ce jour-là (1 440 au plus) : dit si le Shelly a été muet. */
  readings: number;
}

export type PowerEventKind =
  | "shed-on"
  | "shed-off"
  | "risk-on"
  | "risk-off"
  | "floor-on"
  | "floor-off"
  | "vacant-on"
  | "vacant-off"
  | "reheat-heating"
  | "reheat-hot";

export interface PowerEvent {
  at: string;
  kind: PowerEventKind;
  /** Courte précision affichée : « 46,2 A », « dernier »… */
  detail?: string;
}

/** Le jour de Paris d'un instant. */
export function parisDate(at: Date | string): string {
  return new Intl.DateTimeFormat("fr-CA", { timeZone: "Europe/Paris" }).format(new Date(at));
}

/** Le jour mis à jour par une mesure. `prev` d'un autre jour est ignoré (nouveau jour). */
export function nextPowerDay(prev: PowerDay | null, reading: PowerReading): PowerDay {
  const date = parisDate(reading.at);
  const base: PowerDay =
    prev && prev.date === date ? prev : { date, maxA: 0, maxAt: reading.at, shedMinutes: 0, readings: 0 };
  const higher = reading.peakA > base.maxA;
  return {
    date,
    maxA: higher ? reading.peakA : base.maxA,
    maxAt: higher ? reading.at : base.maxAt,
    shedMinutes: base.shedMinutes + (reading.shed ? 1 : 0),
    readings: base.readings + 1,
  };
}

/**
 * L'événement du Shelly entre deux mesures : relais fermé ⇒ `shed-on` (avec la pointe, qui a
 * déclenché la coupure), relais ouvert ⇒ `shed-off`. Pas de mesure précédente : rien (on ne sait
 * pas si c'est un changement).
 */
export function shedEvent(prev: PowerReading | null, reading: PowerReading): PowerEvent | null {
  if (!prev || prev.shed === reading.shed) return null;
  return reading.shed
    ? { at: reading.at, kind: "shed-on", detail: `${formatA(reading.peakA)} A` }
    : { at: reading.at, kind: "shed-off", detail: `${formatA(reading.a)} A` };
}

export function formatA(a: number): string {
  return a.toLocaleString("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/** Libellé d'un événement, pour la carte. */
export const EVENT_LABELS: Record<PowerEventKind, string> = {
  "shed-on": "300 L coupé par le Shelly",
  "shed-off": "300 L rendu",
  "risk-on": "Chambres à −1 °C",
  "risk-off": "Chambres rendues",
  "floor-on": "Étage en éco",
  "floor-off": "Étages rendus",
  "vacant-on": "300 L coupé, maison vide",
  "vacant-off": "300 L rallumé avant l'arrivée",
  "reheat-heating": "300 L en chauffe",
  "reheat-hot": "300 L chaud",
};

/** L'événement de la coupure maison vide entre deux mesures (script v3). */
export function vacantEvent(prev: PowerReading | null, reading: PowerReading): PowerEvent | null {
  if (!prev || Boolean(prev.vacant) === Boolean(reading.vacant)) return null;
  return { at: reading.at, kind: reading.vacant ? "vacant-on" : "vacant-off" };
}
