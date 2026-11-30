import { addDays } from "@sejour/socle/lib/dates";
import { countsAsSold } from "@sejour/socle/lib/booking-status";
import type { Booking } from "@sejour/socle/lib/booking";
import type { LocalEvent } from "@sejour/socle/lib/events";
import { eventNights, nightCategories } from "./engine";
import type { EngineConfig } from "./engine-config";
import type { EngineComparison } from "./engine-comparison";
import type { PriceSnapshot, ShadowPrices } from "./snapshot";
import { CUTOVER } from "./cutover";
import { refFromSnapshot, type CutoverRef } from "./cutover-ref";
import { price1For } from "./guards";
import type { TargetNight } from "./push-plan";
import type { BookingOfWeek, WeeklyReport } from "./weekly-report";
import { realizedByNight, realizedForEvent } from "./realized";

/**
 * Charge utile de la page `/dashboard/pricing` — fonction **pure**, la route va chercher les
 * données. Tout ce qui se calcule est calculé ici ; le client ne fait que filtrer et dessiner.
 *
 * Page **interne** : les prix du moteur sont une simulation, aucun chiffre d'ici n'a sa place
 * dans `/dashboard/stats`.
 */

export const DECISION_DATE = "2027-01-15";
export const SWITCH_THRESHOLD = 0.8;
/** Premier lundi de relevé : la tendance commence là. */
export const FIRST_MONDAY = "2026-11-09";

/** 0 vendable · 1 vendue · 2 bloquée (non vendable sans réservation qui la couvre). */
export type NightState = 0 | 1 | 2;

/**
 * `[date, prix publié (Beds24), moteur brut, séjour min. publié, séjour min. moteur brut, état,
 * catégorie, réalisé estimé J − 364, envoi (price1 que le moteur écrira), séjour min. envoyé,
 * source de l'envoi, prix suggéré par Beyond (témoin), en quarantaine]`.
 *
 * Les colonnes 0 à 7 n'ont pas bougé. « Envoi » est ce que `lib/pricing/push.ts` écrit (prix forcés,
 * baisses et rampe compris), en `price1` comme le prix publié (relecture Fable du 30/11).
 */
export type NightRow = [
  date: string,
  beyond: number,
  engine: number | null,
  minStayBeyond: number,
  minStayEngine: number | null,
  state: NightState,
  category: string | null,
  lastYear: number | null,
  target: number | null,
  minStayTarget: number | null,
  source: TargetNight["source"] | null,
  suggested: number | null,
  quarantined: 0 | 1,
];

/** Cible de l'envoi pour une nuit (prix **effectif**, comme `buildTargets`). */
export type TargetMap = Readonly<Record<string, TargetNight>>;

/**
 * Référence à utiliser pour reconstituer l'envoi, **même règle que l'envoi** : le fichier versionné
 * s'il est rempli ; sinon, avant la bascule seulement, la photo du jour marquée provisoire ; après,
 * rien (l'envoi réel serait rejeté).
 */
export function referenceForDashboard(snapshot: PriceSnapshot, fileRef: CutoverRef): CutoverRef | null {
  if (fileRef.date) return fileRef;
  return snapshot.date < CUTOVER.startedOn ? refFromSnapshot(snapshot, true) : null;
}

export interface CutoverView {
  startedOn: string;
  /** La bascule a eu lieu (date de la photo ≥ `startedOn`). */
  started: boolean;
  /** Issue du dernier passage de l'envoi (`null` si inconnue). */
  lastOutcome: string | null;
  lastMode: string | null;
  lastAt: string | null;
  /** Jour de la référence, « provisoire » ou `null`. */
  reference: string | null;
  referenceProblems: string[];
  /** La courbe « Envoi » est affichée (photo du jour, non relue à une date passée). */
  targetsShown: boolean;
  /** Envoi contre Beyond suggéré (ou publié sans témoin), sur les nuits libres. */
  verdict: {
    against: "beyond" | "published";
    nights: number;
    within10Pct: number | null;
    medianGapPct: number | null;
    bySource: Record<string, number>;
  } | null;
}

export interface PricingEventRow {
  key: string;
  name: string;
  start: string;
  end: string;
  confirmed: boolean;
  /** Première et dernière nuit tarifées comme l'événement. */
  firstNight: string;
  lastNight: string;
  beyondAvg: number | null;
  engineAvg: number | null;
  /** Moyenne de l'envoi (price1) et du prix suggéré par Beyond sur les nuits de l'événement. */
  targetAvg: number | null;
  suggestedAvg: number | null;
  floor: number;
  /** Prix Beyond ÷ médiane du mois hors événements (rapport hebdo), si calculé. */
  monthRatio: number | null;
  soldNights: number;
  totalNights: number;
  /** Réalisé estimé de l'édition précédente (prix de base moyen par nuit vendue). */
  lastEdition: { name: string; avg: number; nights: number } | null;
  /** J-60 : date à laquelle trancher si l'événement n'est pas vendu. */
  decideBy: string;
  status: "vendu" | "partiel" | "invendu";
  /** J-60 dépassé et pas entièrement vendu. */
  overdue: boolean;
}

/** Projection en liste blanche : rien sur l'identité, les contacts ni les codes. */
export interface PricingBookingItem {
  ref: string;
  channel: string;
  arrival: string;
  nights: number;
  guests: number | null;
  gross: number;
  bookedAt: string;
  leadDays: number;
  displayedBase: number | null;
}

export interface PricingPayload {
  today: string;
  /** Date de la photo réellement utilisée (la dernière présente si celle du jour manque). */
  snapshotDate: string;
  decisionDate: string;
  threshold: number;
  report: Omit<WeeklyReport, "bookings">;
  comparison: EngineComparison | null;
  nights: NightRow[];
  /** Raisons du moteur, recalculées avec la grille du jour (affichage seulement). */
  reasons: Record<string, string[]>;
  trend: { date: string; within10Pct: number | null }[];
  events: PricingEventRow[];
  bookings: PricingBookingItem[];
  cutover: CutoverView;
}

const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);

/** Les lundis de `FIRST_MONDAY` à `today` inclus. */
export function mondaysUntil(today: string): string[] {
  const out: string[] = [];
  for (let d = FIRST_MONDAY; d <= today; d = addDays(d, 7)) out.push(d);
  return out;
}

export function buildPricingPayload(input: {
  today: string;
  snapshot: PriceSnapshot;
  shadow: ShadowPrices | null;
  stays: Booking[];
  events: LocalEvent[];
  config: EngineConfig;
  report: WeeklyReport;
  comparison: EngineComparison | null;
  reasons: Record<string, string[]>;
  trend: { date: string; within10Pct: number | null }[];
  /** Cibles de l'envoi reconstituées sur la photo (`null` = non affichées). */
  targets?: TargetMap | null;
  /** Prix suggérés par Beyond (témoin du jour de la photo). */
  suggested?: Readonly<Record<string, number | null>>;
  quarantined?: readonly string[];
  cutover?: Omit<CutoverView, "verdict" | "targetsShown" | "started" | "startedOn">;
}): PricingPayload {
  const { today, snapshot, shadow, stays, events, config, report, comparison } = input;
  const targets = input.targets ?? null;
  const suggested = input.suggested ?? {};
  const quarantined = new Set(input.quarantined ?? []);

  const sold = stays.filter((b) => countsAsSold(b.status));
  const isSold = (d: string) => sold.some((b) => b.arrival <= d && d < b.departure);

  const dates = Object.keys(snapshot.days).sort();
  const categories = nightCategories(dates, events, config);
  const lastYear = dates.length
    ? realizedByNight(stays, addDays(dates[0], -364), addDays(dates.at(-1)!, -364))
    : {};
  const nights: NightRow[] = dates.map((d) => {
    const [price, minStay, available] = snapshot.days[d];
    const e = shadow?.days[d];
    const state: NightState = available === 1 ? 0 : isSold(d) ? 1 : 2;
    const t = targets?.[d];
    return [
      d,
      price,
      e ? e[0] : null,
      minStay,
      e ? e[1] : null,
      state,
      categories.get(d) ?? null,
      lastYear[addDays(d, -364)] ?? null,
      t ? price1For(t.price, t.minStay) : null,
      t ? t.minStay : null,
      t ? t.source : null,
      typeof suggested[d] === "number" ? (suggested[d] as number) : null,
      quarantined.has(d) ? 1 : 0,
    ];
  });

  /* Grands événements encore à venir dans l'horizon de la photo. */
  const horizonEnd = dates.at(-1) ?? today;
  const eventRows: PricingEventRow[] = [];
  for (const e of [...events].sort((a, b) => a.start.localeCompare(b.start))) {
    const rule = config.majorEvents.find((r) => e.key.replace(/-\d{4}(-\d{2}-\d{2})?$/, "") === r.keyPrefix);
    if (!rule || e.end < today || e.start > horizonEnd) continue;
    const covered = eventNights(e, rule.extendBefore).filter((n) => n >= today && snapshot.days[n]);
    if (covered.length === 0) continue;
    const soldNights = covered.filter((n) => snapshot.days[n][2] === 0 && isSold(n)).length;
    const decideBy = addDays(e.start, -60);
    const status = soldNights === covered.length ? "vendu" : soldNights > 0 ? "partiel" : "invendu";
    eventRows.push({
      key: e.key,
      name: e.name,
      start: e.start,
      end: e.end,
      confirmed: e.confirmed,
      firstNight: covered[0],
      lastNight: covered.at(-1)!,
      beyondAvg: round(mean(covered.map((n) => snapshot.days[n][0]))),
      engineAvg: round(mean(covered.flatMap((n) => (shadow?.days[n] ? [shadow.days[n][0]] : [])))),
      // Une nuit en quarantaine garde son prix publié : c'est lui qui compte dans la moyenne envoyée.
      targetAvg: round(
        mean(
          covered.flatMap((n) =>
            targets?.[n] ? [quarantined.has(n) ? snapshot.days[n][0] : price1For(targets[n].price, targets[n].minStay)] : [],
          ),
        ),
      ),
      suggestedAvg: round(mean(covered.flatMap((n) => (typeof suggested[n] === "number" ? [suggested[n] as number] : [])))),
      floor: rule.floor,
      monthRatio: report.events.find((r) => r.name === e.name)?.ratio ?? null,
      soldNights,
      totalNights: covered.length,
      lastEdition: realizedForEvent(stays, e, events, rule),
      decideBy,
      status,
      overdue: today >= decideBy && status !== "vendu",
    });
  }

  const bookings = report.bookings.map(
    (b: BookingOfWeek) =>
      ({
        ref: b.ref,
        channel: b.channel,
        arrival: b.arrival,
        nights: b.nights,
        guests: b.guests,
        gross: b.gross,
        bookedAt: b.bookedAt,
        leadDays: b.leadDays,
        displayedBase: b.displayedBase,
      }) satisfies PricingBookingItem,
  );

  // Le rapport sort sans ses réservations : elles ne passent que par la projection ci-dessus.
  const { bookings: _omitted, ...reportWithoutBookings } = report;
  void _omitted;

  /* Verdict : l'envoi contre Beyond suggéré (repli : le prix publié), nuits libres seulement. */
  const free = nights.filter((n) => n[5] === 0 && n[8] != null);
  const withWitness = free.filter((n) => n[11] != null);
  const against: "beyond" | "published" = withWitness.length ? "beyond" : "published";
  const pool = against === "beyond" ? withWitness : free;
  const gaps = pool.map((n) => n[8]! / (against === "beyond" ? n[11]! : n[1]) - 1).sort((a, b) => a - b);
  const bySource: Record<string, number> = {};
  for (const n of free) bySource[n[10]!] = (bySource[n[10]!] ?? 0) + 1;
  const verdict = targets
    ? {
        against,
        nights: pool.length,
        within10Pct: pool.length ? gaps.filter((g) => Math.abs(g) <= 0.1).length / pool.length : null,
        medianGapPct: gaps.length ? Math.round(gaps[gaps.length >> 1] * 1000) / 10 : null,
        bySource,
      }
    : null;

  return {
    cutover: {
      startedOn: CUTOVER.startedOn,
      started: snapshot.date >= CUTOVER.startedOn,
      lastOutcome: input.cutover?.lastOutcome ?? null,
      lastMode: input.cutover?.lastMode ?? null,
      lastAt: input.cutover?.lastAt ?? null,
      reference: input.cutover?.reference ?? null,
      referenceProblems: input.cutover?.referenceProblems ?? [],
      targetsShown: targets !== null,
      verdict,
    },
    today,
    snapshotDate: snapshot.date,
    decisionDate: DECISION_DATE,
    threshold: SWITCH_THRESHOLD,
    report: reportWithoutBookings,
    comparison,
    nights,
    reasons: input.reasons,
    trend: input.trend,
    events: eventRows,
    bookings,
  };
}

function round(n: number | null): number | null {
  return n == null ? null : Math.round(n);
}
