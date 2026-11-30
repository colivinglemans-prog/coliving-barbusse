"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import MetricCard from "@sejour/socle/components/stats/MetricCard";
import { addDays, daysBetween } from "@sejour/socle/lib/dates";
import type { PricingPayload, NightRow } from "@/lib/pricing/dashboard-payload";
import {
  CHANNEL_MULTIPLIERS,
  CHANNEL_PRICES_AS_OF,
  nightPriceFor,
} from "@/lib/pricing/channel-prices";
import HistoryChart from "./HistoryChart";
import PushHealth from "./PushHealth";
import PricingChart from "./PricingChart";
import {
  BEYOND_COLOUR,
  ENGINE_COLOUR,
  EVENT_FILL,
  LAST_YEAR_COLOUR,
  SUGGESTED_COLOUR,
  dayMonth,
  euros,
  pct,
  shortDate,
  signedPct,
  weekday,
} from "./format";

/**
 * Page d'évaluation de Beyond contre le moteur maison, jusqu'à la décision du 15/01/2027.
 *
 * **Page interne** : les prix du moteur sont une simulation. Elle le dit en tête, et rien
 * d'ici n'entre dans `/dashboard/stats`, qui se montre à un banquier.
 *
 * Ordre des sections = ordre d'importance pour décider : le verdict, la courbe des nuits, les
 * cartes, les événements, l'évolution d'un prix, les réservations de la semaine, et l'activité
 * de Beyond repliée.
 */
/** Fenêtre de la courbe : 90 nuits qu'on fait défiler, ou les 365 d'un coup. */
const PAGE = 90;
/** Majorations proposées pour le réalisé de l'an dernier (première année, maison améliorée depuis). */
const UPLIFTS = [0, 0.05, 0.1, 0.15, 0.2] as const;
const STATE_LABEL = ["vendable", "vendue", "bloquée"] as const;

export default function PricingDashboard() {
  const [data, setData] = useState<PricingPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [all, setAll] = useState(false);
  const [uplift, setUplift] = useState<number | null>(0.1);
  const [selected, setSelected] = useState<string | null>(null);
  const [history, setHistory] = useState<{ from: string; to: string; label: string } | null>(null);
  const historyRef = useRef<HTMLElement>(null);

  useEffect(() => {
    fetch("/api/dashboard/pricing")
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.error ?? "Données indisponibles");
        setData(body);
        const first = (body as PricingPayload).events[0];
        if (first) {
          setHistory({ from: first.firstNight, to: clampRange(first.firstNight, first.lastNight), label: first.name });
        }
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  const visible = useMemo(
    () => (all ? data?.nights ?? [] : data?.nights.slice(offset, offset + PAGE) ?? []),
    [data, offset, all],
  );
  const windowSummary = useMemo(() => {
    const withLastYear = visible.filter((n) => n[7] != null);
    const avg = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
    return {
      nights: withLastYear.length,
      lastYear: avg(withLastYear.map((n) => n[7]! * (1 + (uplift ?? 0)))),
      beyond: avg(withLastYear.map((n) => n[1])),
      engine: avg(withLastYear.flatMap((n) => (n[8] != null ? [n[12] === 1 ? n[1] : n[8]] : []))),
    };
  }, [visible, uplift]);
  const selectedRow = useMemo(
    () => (selected ? data?.nights.find((n) => n[0] === selected) ?? null : null),
    [data, selected],
  );

  if (error) {
    return <p className="rounded-2xl bg-amber-50 p-4 text-sm text-amber-800">{error}</p>;
  }
  if (!data) return <p className="text-sm text-slate-400">Chargement…</p>;

  const cv = data.cutover;
  const v = cv.verdict;
  const rv = data.report.revenue;
  const pub = cv.started ? "Publié" : "Beyond (publié)";
  const notWritten = cv.started && cv.lastMode === "live" && cv.lastOutcome !== "written" && cv.lastOutcome !== "nothing";
  const notLive = cv.started && cv.lastMode !== "live";
  const lastAt = cv.lastAt ? new Date(cv.lastAt).toLocaleString("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : null;

  return (
    <div className="space-y-6">
      <PushHealth />
      <p className="rounded-2xl bg-slate-100 px-4 py-3 text-xs leading-snug text-slate-600">
        {cv.started && !notLive ? (
          <>
            <strong>Le moteur écrit les prix</strong> : <em>Publié</em> est ce que Beds24 affiche, <em>Envoi du moteur</em> ce
            que l&apos;envoi quotidien écrit{lastAt ? ` (dernier passage le ${lastAt})` : ""}.
          </>
        ) : cv.started ? (
          <span className="font-semibold text-amber-700">
            Bascule commencée mais l&apos;envoi n&apos;est pas encore en réel (dernier passage « {cv.lastMode ?? "inconnu"} »{lastAt ? `, le ${lastAt}` : ""}) :
            les prix publiés ne bougent pas.
          </span>
        ) : (
          <>
            <strong>Envoi à blanc</strong> jusqu&apos;au {shortDate(cv.startedOn)} : la courbe <em>Envoi du moteur</em> est ce
            qui sera écrit à la bascule (prix forcés, baisses et rampe compris).
          </>
        )}{" "}
        Prix de base pour 9 personnes au plus, avant majoration du canal et frais.
        {cv.reference && <span className="block">Référence de bascule : {cv.reference}.</span>}
        {cv.referenceProblems.length > 0 && (
          <span className="mt-1 block text-amber-700">Envoi réel bloqué : {cv.referenceProblems.join(" · ")}</span>
        )}
        {notWritten && (
          <span className="mt-1 block font-semibold text-amber-700">
            Dernier envoi « {cv.lastOutcome} » : la courbe Envoi du moteur n&apos;est pas partie.
          </span>
        )}
        {!cv.targetsShown && (
          <span className="mt-1 block text-amber-700">
            Envoi du moteur non affiché : photo du {shortDate(data.snapshotDate)} (pas celle du jour).
          </span>
        )}
      </p>

      {/* 1. Envoi du moteur contre Beyond */}
      <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
        <p className="text-xs font-medium uppercase tracking-wide text-slate-400">Au {shortDate(data.snapshotDate)}</p>
        {v ? (
          <>
            <p className="mt-1.5 text-lg font-semibold text-slate-900">
              Envoi du moteur à ±10 % {v.against === "beyond" ? "du prix suggéré par Beyond" : "du prix publié"} sur{" "}
              {pct(v.within10Pct)} des nuits libres
            </p>
            <p className="mt-1 text-sm text-slate-500">
              Écart médian {signedPct(v.medianGapPct)} sur {v.nights} nuits · moteur {v.bySource.engine ?? 0} · rampe{" "}
              {v.bySource.ramp ?? 0} · prix forcés {v.bySource.override ?? 0} · en baisse {v.bySource.markdown ?? 0}
            </p>
          </>
        ) : (
          <p className="mt-1.5 text-sm text-slate-500">Envoi du moteur non disponible pour cette photo.</p>
        )}
      </section>

      {/* 2. Courbe des nuits */}
      <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900">Les nuits à venir</h2>
          <div className="flex flex-wrap items-center gap-1">
            <button
              onClick={() => {
                setAll(false);
                setOffset(Math.max(0, offset - PAGE));
              }}
              disabled={!all && offset === 0}
              className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-600 disabled:opacity-40"
            >
              ← 90 j
            </button>
            <button
              onClick={() => {
                setAll(false);
                setOffset(Math.min(offset + PAGE, Math.max(0, data.nights.length - 1)));
              }}
              disabled={!all && offset + PAGE >= data.nights.length}
              className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-600 disabled:opacity-40"
            >
              90 j →
            </button>
            <button
              onClick={() => setAll(!all)}
              className={`rounded-full px-3 py-1 text-xs font-medium ${all ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600"}`}
            >
              365 j
            </button>
          </div>
        </div>
        {visible.length > 0 && (
          <p className="mb-2 text-xs text-slate-500">
            Du {shortDate(visible[0][0])} au {shortDate(visible.at(-1)![0])}
          </p>
        )}
        <PricingChart nights={visible} selected={selected} onSelect={setSelected} uplift={uplift} />
        <Legend
          showLastYear={uplift != null}
          published={pub}
          showTarget={cv.targetsShown}
          showSuggested={data.nights.some((n) => n[11] != null)}
          showHeld={data.nights.some((n) => n[12] === 1)}
        />
        {data.nights.some((n) => n[12] === 1) && lastAt && (
          <p className="mt-1 text-xs text-slate-400">Quarantaine relevée au passage de l&apos;envoi du {lastAt}.</p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-1 text-xs text-slate-500">
          <span className="mr-1">Réalisé 2026, majoré de :</span>
          {UPLIFTS.map((u) => (
            <button
              key={u}
              onClick={() => setUplift(u)}
              className={`rounded-full px-2.5 py-1 font-medium ${uplift === u ? "text-white" : "bg-slate-100 text-slate-600"}`}
              style={uplift === u ? { background: LAST_YEAR_COLOUR } : undefined}
            >
              +{Math.round(u * 100)} %
            </button>
          ))}
          <button
            onClick={() => setUplift(null)}
            className={`rounded-full px-2.5 py-1 font-medium ${uplift == null ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600"}`}
          >
            masquer
          </button>
        </div>
        {uplift != null && (
          <p className="mt-2 text-xs text-slate-500">
            {windowSummary.nights === 0
              ? "Aucune nuit vendue l'an dernier sur les dates équivalentes de cette fenêtre."
              : `Sur les ${windowSummary.nights} nuits vendues l'an dernier (même jour de semaine, J − 364) : réalisé +${Math.round(uplift * 100)} % ${euros(windowSummary.lastYear)} · ${cv.started ? "publié" : "Beyond (publié)"} ${euros(windowSummary.beyond)} · envoi ${euros(windowSummary.engine)}.`}
            <span className="block text-slate-400">
              Réalisé estimé : brut − ménage 280 € − linge 15 €/pers., ÷ majoration actuelle du canal, − 10 €/pers. au-delà de 9.
              Ordre de grandeur seulement : Airbnb fondait le ménage dans le prix début 2026, et Booking est passé de ×1,15 à ×1,25 en septembre.
            </span>
          </p>
        )}
        <label className="mt-3 flex items-center gap-2 text-xs text-slate-500">
          Nuit :
          <input
            type="date"
            min={data.nights[0]?.[0]}
            max={data.nights.at(-1)?.[0]}
            value={selected ?? ""}
            onChange={(e) => setSelected(e.target.value || null)}
            className="rounded-lg border border-slate-200 px-2 py-1 text-sm text-slate-700"
          />
          <span>(ou touche la courbe)</span>
        </label>
        {selectedRow && <NightDetail row={selectedRow} reasons={data.reasons[selectedRow[0]] ?? []} published={pub} />}
      </section>

      {/* 3. Cartes */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <MetricCard
          label={`CA ${data.today.slice(0, 4)}`}
          value={euros(rv.yearOnBooks)}
          sub={`${euros(rv.ytd)} séjourné · ${Math.round((rv.yearOnBooks / rv.goal) * 100)} % de l'objectif ${euros(rv.goal)}`}
          definition="Brut hors taxe de séjour des séjours de l'année, commencés ou à venir — mesuré comme Beyond, au jour d'arrivée."
        />
        <MetricCard
          label="RevPAN 90 jours"
          value={euros(rv.revpan90)}
          definition="CA déjà réservé sur les 90 prochaines nuits, divisé par 90."
        />
        {cv.started ? (
          <MetricCard
            label="Nuits bridées par la rampe"
            value={v ? String(v.bySource.ramp ?? 0) : "—"}
            definition="Nuits ordinaires de 2027 dont l'envoi est encore retenu à ±10 % par semaine autour du prix Beyond de la bascule (jusqu'au 01/02/2027)."
          />
        ) : (
          <MetricCard
            label="Coût Beyond estimé"
            value={euros(rv.beyondCostYear)}
            definition="1 % du CA réservé de l'année, y compris les contrats négociés à la main où son prix n'a joué aucun rôle."
          />
        )}
        <MetricCard
          label="Nuits vendues cette semaine"
          value={String(data.comparison?.sold.nights ?? data.report.sold.nights)}
          sub={data.comparison?.sold.nights ? `${pub} ${euros(data.comparison.sold.beyondAvg)} · moteur brut ${euros(data.comparison.sold.engineAvg)}` : undefined}
          definition="Prix de base affiché la veille de la vente (publié), comparé au moteur brut."
        />
      </section>

      {/* 4. Événements */}
      <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
        <h2 className="text-base font-semibold text-slate-900">Grands événements</h2>
        <p className="mt-1 text-xs text-slate-400">
          Prix figés sur la référence de bascule, puis baisse automatique de 10 % toutes les 3 semaines dès J-120 tant
          que rien n&apos;est vendu (gelée dès une nuit vendue), jamais sous le plancher. Touche un événement pour voir
          l&apos;évolution de son prix.
        </p>
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          {data.events.map((e) => (
            <button
              key={e.key}
              onClick={() => {
                setHistory({ from: e.firstNight, to: clampRange(e.firstNight, e.lastNight), label: e.name });
                historyRef.current?.scrollIntoView({ behavior: "smooth" });
              }}
              className="rounded-xl p-4 text-left ring-1 ring-slate-200 hover:bg-slate-50"
            >
              <p className="font-medium text-slate-900">
                {e.name}
                {!e.confirmed && <span className="ml-1 text-xs text-slate-400">(dates non confirmées)</span>}
              </p>
              <p className="text-xs text-slate-500">
                Nuits du {dayMonth(e.firstNight)} au {dayMonth(e.lastNight)} · {e.soldNights}/{e.totalNights} vendues
              </p>
              <p className="mt-2 text-sm">
                <span style={{ color: BEYOND_COLOUR }}>{pub} {euros(e.beyondAvg)}</span>
                {" · "}
                <span style={{ color: ENGINE_COLOUR }}>envoi {euros(e.targetAvg)}</span>
                {e.suggestedAvg != null && <span style={{ color: SUGGESTED_COLOUR }}> · Beyond suggère {euros(e.suggestedAvg)}</span>}
                <span className="text-slate-400"> · plancher {euros(e.floor)}</span>
                {e.monthRatio != null && <span className="text-slate-400"> · ×{e.monthRatio} la médiane du mois</span>}
              </p>
              {e.lastEdition && (
                <p className="mt-1 text-xs" style={{ color: LAST_YEAR_COLOUR }}>
                  {e.lastEdition.nights === 0
                    ? `${e.lastEdition.name} : aucune nuit vendue`
                    : `${e.lastEdition.name} : ~${euros(e.lastEdition.avg)}/nuit de base (${e.lastEdition.nights} n vendues)` +
                      (uplift ? `, soit ${euros(e.lastEdition.avg * (1 + uplift))} à +${Math.round(uplift * 100)} %` : "")}
                </p>
              )}
              <p className="mt-1 text-xs text-slate-500">
                {e.status === "vendu"
                  ? "Vendu"
                  : e.status === "partiel"
                    ? "Partiellement vendu : baisse automatique gelée"
                    : "Invendu · baisse automatique dès J-120"}
              </p>
            </button>
          ))}
          {data.events.length === 0 && <p className="text-sm text-slate-500">Aucun grand événement dans l&apos;horizon.</p>}
        </div>
      </section>

      {/* 5. Évolution d'un prix */}
      <section ref={historyRef} className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
        <h2 className="mb-2 text-base font-semibold text-slate-900">Évolution du prix affiché</h2>
        {history ? (
          <HistoryChart from={history.from} to={history.to} label={history.label} />
        ) : (
          <p className="text-sm text-slate-500">Touche un événement ou choisis une nuit.</p>
        )}
        {selected && (
          <button
            onClick={() => setHistory({ from: selected, to: selected, label: `Nuit du ${shortDate(selected)}` })}
            className="mt-3 rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-600"
          >
            Voir l&apos;évolution de la nuit du {dayMonth(selected)}
          </button>
        )}
      </section>

      {/* 6. Réservations de la semaine */}
      <section className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
        <h2 className="text-base font-semibold text-slate-900">Réservations reçues cette semaine</h2>
        {data.bookings.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">Aucune.</p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100">
            {data.bookings.map((b) => (
              <li key={b.ref} className="py-2 text-sm">
                <span className="font-medium text-slate-900">{b.channel}</span>{" "}
                <span className="text-slate-600">
                  {shortDate(b.arrival)} · {b.nights} n{b.guests ? ` · ${b.guests} pers.` : ""} · J-{b.leadDays}
                </span>
                <span className="block text-xs text-slate-500">
                  Payé {euros(b.gross)} (hors taxe de séjour)
                  {b.displayedBase != null && ` · base affichée la veille ${euros(b.displayedBase)} pour ${b.nights} n`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 7. Activité de Beyond */}
      <details className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
        <summary className="cursor-pointer text-base font-semibold text-slate-900">Activité de Beyond cette semaine</summary>
        <p className="mt-2 text-sm text-slate-600">
          {data.report.activity.priceChanges} prix vraiment modifiés (↑{data.report.activity.priceUps} ↓
          {data.report.activity.priceDowns}, médiane {signedPct(data.report.activity.medianChangePct)}) ·{" "}
          {data.report.activity.microChanges} micro-ajustements de quelques euros (moins de 3 % et de 15 €), que Beyond
          présente comme un levier de visibilité ·{" "}
          {data.report.activity.minStayChanges} séjours minimum modifiés · {data.report.snapshotsAvailable}/
          {data.report.snapshotsExpected} relevés disponibles.
        </p>
        <ul className="mt-2 text-xs text-slate-500">
          {data.report.activity.byLead.map((b) => (
            <li key={b.label}>
              {b.label} : {b.changes} modification(s){b.changes ? `, médiane ${signedPct(b.medianPct)}` : ""}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

/** Une plage d'historique tient en 14 nuits au plus (limite de la route). */
function clampRange(from: string, to: string): string {
  return daysBetween(from, to) > 13 ? addDays(from, 13) : to;
}

function Legend({
  showLastYear,
  published,
  showTarget,
  showSuggested,
  showHeld,
}: {
  showLastYear: boolean;
  published: string;
  showTarget: boolean;
  showSuggested: boolean;
  showHeld: boolean;
}) {
  return (
    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
      <span className="flex items-center gap-1.5">
        <span className="inline-block h-0.5 w-5" style={{ background: BEYOND_COLOUR }} /> {published}
      </span>
      {showTarget && (
        <span className="flex items-center gap-1.5">
          <span className="inline-block w-5 border-t-2 border-dashed" style={{ borderColor: ENGINE_COLOUR }} /> Envoi du moteur
        </span>
      )}
      {showSuggested && (
        <span className="flex items-center gap-1.5">
          <span className="inline-block w-5 border-t-2 border-dotted" style={{ borderColor: SUGGESTED_COLOUR }} /> Beyond suggère
        </span>
      )}
      {showHeld && (
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-full border-2" style={{ background: "#ffffff", borderColor: "#b45309" }} />{" "}
          quarantaine (garde son prix)
        </span>
      )}
      <span className="flex items-center gap-1.5">
        <span className="inline-block h-2.5 w-5" style={{ background: BEYOND_COLOUR, opacity: 0.12 }} /> {published} ±10 %
      </span>
      <span className="flex items-center gap-1.5">
        <span className="inline-block h-2 w-2 rounded-full bg-slate-900" /> vendue
      </span>
      <span className="flex items-center gap-1.5">
        <span className="inline-block h-2 w-2 rounded-full border border-slate-900 bg-white" /> bloquée
      </span>
      <span className="flex items-center gap-1.5">
        <span className="inline-block h-2.5 w-5" style={{ background: EVENT_FILL }} /> événement
      </span>
      {showLastYear && (
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rotate-45" style={{ background: LAST_YEAR_COLOUR }} /> réalisé 2026
        </span>
      )}
    </div>
  );
}

const SOURCE_LABEL: Record<string, string> = {
  engine: "moteur",
  ramp: "moteur bridé par la rampe",
  override: "prix forcé",
  markdown: "prix forcé en baisse",
};

function NightDetail({ row, reasons, published }: { row: NightRow; reasons: string[]; published: string }) {
  const [date, beyond, engine, minB, minE, state, category, lastYear, target, minT, source, suggested, held] = row;
  const guests = [9, 16, 20];
  return (
    <div className="mt-4 rounded-xl bg-slate-50 p-4 text-sm">
      <p className="font-semibold text-slate-900">
        Nuit du {weekday(date)} {shortDate(date)} · {STATE_LABEL[state]}
        {category && <span className="font-normal text-slate-500"> · {category}</span>}
      </p>
      <p className="mt-1">
        <span style={{ color: BEYOND_COLOUR }}>
          {published} {euros(beyond)} (min. {minB} n)
        </span>
        {target != null && (
          <>
            {" · "}
            <span style={{ color: ENGINE_COLOUR }}>
              envoi {euros(target)} (min. {minT} n, {SOURCE_LABEL[source ?? "engine"]})
            </span>
          </>
        )}
        {suggested != null && <span style={{ color: SUGGESTED_COLOUR }}> · Beyond suggère {euros(suggested)}</span>}
      </p>
      {held === 1 && (
        <p className="mt-1 text-xs font-medium text-amber-700">
          En quarantaine (écart trop fort) : la nuit garde son prix publié, à valider.
        </p>
      )}
      <p className="mt-1 text-xs text-slate-500">
        Moteur brut {euros(engine)} (prix payé, avant compensation de la remise de durée)
        {minE != null && ` (min. ${minE} n)`}
        {reasons.length > 0 && ` : ${reasons.join(" · ")}`}
      </p>
      <p className="mt-1 text-xs" style={{ color: LAST_YEAR_COLOUR }}>
        Même jour de semaine l&apos;an dernier :{" "}
        {lastYear == null ? "pas vendu" : `vendu ~${euros(lastYear)} de base (estimation)`}
      </p>
      <table className="mt-3 w-full text-xs">
        <thead>
          <tr className="text-left text-slate-400">
            <th className="py-1 font-medium">Prix {target != null && held !== 1 ? "envoyé" : "publié"} vu par le voyageur</th>
            {guests.map((g) => (
              <th key={g} className="py-1 text-right font-medium">{g} pers.</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {CHANNEL_MULTIPLIERS.map((ch) => (
            <tr key={ch.channel} className="border-t border-slate-200">
              <td className="py-1 text-slate-600">
                {ch.channel}
                {ch.note && <span className="text-slate-400"> · {ch.note}</span>}
              </td>
              {guests.map((g) => (
                <td key={g} className="py-1 text-right text-slate-700">{euros(nightPriceFor(held === 1 ? beyond : (target ?? beyond), ch.factor, g))}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-slate-400">
        Par nuit, avant ménage (280 €) et linge (15 €/pers.). Majorations relevées le {shortDate(CHANNEL_PRICES_AS_OF)} dans
        Beds24 : si elles y changent, cette table ne le sait pas.
      </p>
    </div>
  );
}
