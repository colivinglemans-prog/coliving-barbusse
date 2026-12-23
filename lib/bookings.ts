import { getBookings, toBooking, type BookingQuery } from "./beds24";
import { withArchive } from "./bookings-archive";
import { parisInstant, todayParis, tomorrowParis } from "@sejour/socle/lib/time";
import type { Booking } from "@sejour/socle/lib/booking";
import type { Beds24Booking } from "./types";
import { countsAsSold, isExcludedStatus } from "@sejour/socle/lib/booking-status";
import { STANDARD_HOURS } from "./stay-hours-rules";

/**
 * Le live **et** l'historique archivé, dédoublonnés, le live gagnant.
 *
 * Cette fusion vivait dans `getBookings()` jusqu'au Lot 2. Elle en sort pour la même raison
 * qu'elle est exposée chez Albiez : un client d'API qui ajoute en silence des lignes que
 * l'API n'a pas renvoyées rend fausse d'avance toute mesure de ce qu'il produit. C'est ce qui
 * avait laissé 37 `NUKI_PIN` d'origine archivée traverser une route qu'on croyait ne servir
 * que du live.
 *
 * Tous les appelants qui avaient l'archive la gardent : ce n'est pas un changement de
 * périmètre, seulement un changement d'endroit où il se décide.
 */
function fusionner(live: Beds24Booking[], params?: BookingQuery): Beds24Booking[] {
  return withArchive(
    live,
    {
      arrivalFrom: params?.arrivalFrom,
      arrivalTo: params?.arrivalTo,
      departureFrom: params?.departureFrom,
      departureTo: params?.departureTo,
      statuses: params?.statuses,
    },
    { infoItems: params?.includeInfoItems, invoiceItems: params?.includeInvoiceItems },
  );
}

export async function getBookingsWithArchive(params?: BookingQuery): Promise<Beds24Booking[]> {
  return fusionner(await getBookings(params), params);
}

/**
 * Les mêmes réservations, ramenées au type canonique `Booking` du socle.
 *
 * C'est l'entrée de tout ce qui **calcule** — revenus, occupation, graphes, fiscal. Ce qui a
 * besoin de `infoItems` ou des 73 champs bruts passe par `getBookingsWithArchive` :
 * facturation, taxe de séjour, code Nuki.
 *
 * **Les lignes de facture sont toujours demandées, et ce n'est pas un paramètre.** `toBooking`
 * en a besoin pour retirer la taxe de séjour du brut ; un appelant qui les oublierait aurait
 * un `gross` taxe comprise sur sa page et hors taxe sur la page d'à côté — 779,01 € d'écart
 * sans message d'erreur. Ce qui n'est pas paramétrable ne s'oublie pas. Les `infoItems`, eux,
 * ne sont jamais demandés : c'est la fermeture à la source des codes de serrure, et rien de
 * l'une ni l'autre liste n'est recopié dans le `Booking`.
 *
 * L'origine est portée par la ligne elle-même : une réservation absente du live vient de
 * l'archive, et le dashboard peut le dire au lieu de le deviner.
 */
export type StaysQuery = Omit<BookingQuery, "includeInvoiceItems" | "includeInfoItems">;

export async function getStays(params?: StaysQuery): Promise<Booking[]> {
  const query: BookingQuery = { ...params, includeInvoiceItems: true, includeInfoItems: false };
  const live = await getBookings(query);
  const liveIds = new Set(live.map((b) => b.id));
  return fusionner(live, query).map((b) =>
    toBooking(b, liveIds.has(b.id) ? "live" : "archive"),
  );
}

export async function getActiveBookings(): Promise<Beds24Booking[]> {
  const today = todayParis();
  const tomorrow = tomorrowParis();

  const [byDate, active] = await Promise.all([
    getBookingsWithArchive({
      arrivalFrom: today,
      arrivalTo: tomorrow,
      departureFrom: today,
      departureTo: tomorrow,
    }),
    getBookingsWithArchive({ arrivalTo: today, departureFrom: today }),
  ]);

  return [...byDate, ...active]
    .filter((b, i, arr) => arr.findIndex((x) => x.id === b.id) === i)
    .filter((b) => !isExcludedStatus(b.status));
}

/**
 * Bascule du ballon d'eau chaude : 11 h, l'heure du check-out (« avant 11h », conditions du
 * site). Avant, les voyageurs qui partent ; à partir de, ceux qui arrivent.
 *
 * - **Jour d'arrivée** : comptés dès 11 h — six heures de chauffe avant l'arrivée de 17 h, et
 *   toute la fenêtre de boost du profil xl (11 h–16 h).
 * - **Jour de départ** : comptés jusqu'à 11 h — les douches du matin. Les décompter dès minuit
 *   repassait le ballon en éco pendant la nuit, et le ballon classique rattrapait à la
 *   résistance.
 * - **Réservations enchaînées le même jour** : les partants jusqu'à 10 h, les arrivants dès
 *   11 h — le compte ne tombe jamais à zéro, le ballon ne repasse jamais en éco.
 * - **Horaires convenus** (`lib/stay-hours.ts`, 2026-11-16) : un départ tardif D compte les
 *   partants jusqu'à D ; une arrivée anticipée A compte les arrivants dès min(11 h, A − 6 h),
 *   pour garder les six heures de chauffe. Sans accord, rien ne change.
 */
export const WATER_HEATER_SWITCH_HOUR = 11;

/** Ce que `countGuests` lit d'une réservation, horaires convenus compris (`withAgreedHours`). */
export type GuestCountStay = Pick<Beds24Booking, "arrival" | "departure" | "numAdult" | "numChild"> & {
  arrivalHour?: number;
  departureHour?: number;
};

/** Heure à partir de laquelle les arrivants du jour comptent : 11 h, ou plus tôt pour une arrivée anticipée. */
export function waterHeaterArrivalHour(arrivalHour?: number): number {
  if (arrivalHour === undefined) return WATER_HEATER_SWITCH_HOUR;
  return Math.max(0, Math.min(WATER_HEATER_SWITCH_HOUR, arrivalHour - 6));
}

export function countGuests(
  bookings: readonly GuestCountStay[],
  today: string,
  hour: number,
): number {
  return bookings
    .filter((b) => {
      const currentlyOccupied = b.arrival < today && b.departure > today;
      const arrivingToday = b.arrival === today && b.departure > today && hour >= waterHeaterArrivalHour(b.arrivalHour);
      const departingToday =
        b.arrival < today && b.departure === today && hour < (b.departureHour ?? WATER_HEATER_SWITCH_HOUR);
      return currentlyOccupied || arrivingToday || departingToday;
    })
    .reduce((sum, b) => sum + (b.numAdult ?? 0) + (b.numChild ?? 0), 0);
}

/**
 * Voyageurs pour le **thermo**, préchauffe comprise (plan de délestage, lot 1.1, décision de
 * l'hôte du 13/12/2026) : ceux de `countGuests`, plus ceux qui arrivent **demain**. Le thermo passe
 * ainsi à sa consigne de séjour (60 °C) la veille **dès 12 h** (depuis le 23/12 ; à l'heure
 * d'arrivée, 17 h, du 13 au 23/12), ou dès l'heure d'arrivée anticipée convenue si elle est plus
 * tôt, et non plus à 11 h le jour même : il couvre les arrivées anticipées.
 *
 * Réservé au thermo : le risque de dépassement (`lib/power-risk.ts`) et le chauffage comptent les
 * seuls voyageurs présents (`countGuests`). Les réservations doivent contenir les arrivées du
 * lendemain (`getBookingsAround`, pas `getActiveBookings`).
 */
export const WATER_HEATER_PREHEAT_HOURS = 24;

/**
 * Heure de départ de la préchauffe la veille de l'arrivée (décision de l'hôte du 23/12/2026) :
 * **12 h**, et non plus l'heure d'arrivée (17 h). La PAC prend l'air du garage : elle chauffe
 * mieux aux heures chaudes, et la montée de 50 à 60 °C se termine avant la soirée (fenêtre du soir
 * à 21 h 23) au lieu de s'y prolonger. Une arrivée anticipée avant midi garde ses 24 h (l'heure
 * convenue, si elle est plus tôt).
 */
export const WATER_HEATER_PREHEAT_START_HOUR = 12;

function preheatStartHour(arrivalHour?: number): number {
  return Math.min(WATER_HEATER_PREHEAT_START_HOUR, arrivalHour ?? STANDARD_HOURS.arrival);
}

/**
 * Voyageurs arrivant **demain** comptés dès aujourd'hui par la préchauffe : la recharge de
 * l'après-midi (marche forcée sur la résistance) ne les sert pas, c'est la PAC qui doit monter.
 */
export function preheatOnlyGuests(
  bookings: readonly GuestCountStay[],
  tomorrow: string,
  hour: number,
): number {
  return bookings
    .filter((b) => b.arrival === tomorrow && hour >= preheatStartHour(b.arrivalHour))
    .reduce((sum, b) => sum + (b.numAdult ?? 0) + (b.numChild ?? 0), 0);
}

export function waterHeaterGuests(
  bookings: readonly GuestCountStay[],
  today: string,
  tomorrow: string,
  hour: number,
): number {
  const arriving = bookings
    .filter((b) => {
      // Arrivée aujourd'hui, avant l'heure où `countGuests` la compte : la préchauffe a commencé hier.
      if (b.arrival === today) return b.departure > today && hour < waterHeaterArrivalHour(b.arrivalHour);
      return false;
    })
    .reduce((sum, b) => sum + (b.numAdult ?? 0) + (b.numChild ?? 0), 0);
  // Arrivée demain : comptée dès midi aujourd'hui (`preheatOnlyGuests`).
  return countGuests(bookings, today, hour) + arriving + preheatOnlyGuests(bookings, tomorrow, hour);
}

/**
 * Présence de voyageurs, pour régler la priorité d'une alerte (2026-11-14) : une panne compte
 * davantage quand quelqu'un est là. Seuls les séjours vendus comptent (`countsAsSold` du socle :
 * `new` compris, demandes et options non).
 */
function isSoldStay(b: Pick<Beds24Booking, "status">): boolean {
  return countsAsSold(b.status);
}

/**
 * Les séjours en cours ou qui commencent d'ici `tomorrow`, en une requête. `getActiveBookings`
 * ne convient pas : sa fenêtre d'arrivée exige aussi un départ d'ici demain, donc une arrivée de
 * demain n'y figure jamais.
 */
export async function getBookingsAround(today: string, tomorrow: string): Promise<Beds24Booking[]> {
  const bookings = await getBookingsWithArchive({ arrivalTo: tomorrow, departureFrom: today });
  return bookings.filter((b) => !isExcludedStatus(b.status));
}

/** Un séjour est en cours, du jour d'arrivée au jour de départ inclus (ménage compris). */
export function stayInProgress(bookings: readonly Beds24Booking[], today: string): boolean {
  return bookings.some((b) => isSoldStay(b) && b.arrival <= today && b.departure >= today);
}

/**
 * Une arrivée **dans les `hours` heures** (séjours vendus, heure d'arrivée convenue sinon 17 h) :
 * gravité de l'alerte « thermo bloqué » maison vide (23/12/2026). Les réservations doivent
 * contenir les arrivées jusqu'à après-demain (`getBookingsAround(today, dayAfter)`).
 */
export function arrivalWithinHours(
  bookings: ReadonlyArray<Pick<Beds24Booking, "arrival" | "status"> & { arrivalHour?: number }>,
  now: Date,
  hours: number,
): boolean {
  return bookings.some((b) => {
    if (!isSoldStay(b)) return false;
    const ms = parisInstant(b.arrival, b.arrivalHour ?? STANDARD_HOURS.arrival).getTime() - now.getTime();
    return ms >= 0 && ms <= hours * 3_600_000;
  });
}

/** Le jour qui suit `date` (« YYYY-MM-DD »), sans fuseau : calcul de calendrier seulement. */
export function nextDay(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** Des voyageurs sont là, ou arrivent d'ici demain. */
export function guestsAround(bookings: readonly Beds24Booking[], today: string, tomorrow: string): boolean {
  return bookings.some((b) => isSoldStay(b) && b.arrival <= tomorrow && b.departure >= today);
}
