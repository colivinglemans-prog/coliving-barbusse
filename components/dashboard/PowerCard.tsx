"use client";

import { useEffect, useState } from "react";
import { EVENT_LABELS, formatA, type PowerDay, type PowerEvent } from "@/lib/power-journal";

/**
 * Carte « Délestage » de la page Chauffage (lot 1.5) : intensité de la maison en direct (mesure
 * du Shelly, une par minute), état du délestage (300 L, chambres, étage), maximum du jour, et les
 * 7 derniers jours. Relue toutes les 30 s, en pause quand l'onglet est caché.
 *
 * Couleurs : la rampe Tailwind brute porte l'information (seuils), comme l'occupation.
 */
interface PowerData {
  live: { a: number; rowA: number; c: number; shed: boolean; vacant: boolean; at: string; fresh: boolean } | null;
  peak15A: number | null;
  risk: { source: "fallback" | "measured"; reasons: string[]; since: string } | null;
  floorShed: string[];
  thresholds: { shellyCutA: number; siteA: number; floorA: number; backA: number };
  vacant: { mode: "off" | "observe" | "live"; planned: boolean; sent: boolean; until: string | null; nextArrival: string | null };
  today: PowerDay | null;
  events: PowerEvent[];
  days: PowerDay[];
}

const ZONE_LABELS: Record<string, string> = {
  dernier: "dernier étage",
  "1er": "1er étage",
  "chambre-rdc": "chambre RDC",
};

/** Haut de la jauge : les 12 kVA font 52 A ; 60 A laisse voir un dépassement. */
const GAUGE_MAX_A = 60;

const hhmm = (iso: string) =>
  new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });

/** « mer. 24 déc. 17 h 00 », heure de Paris. */
const dayTime = (iso: string) =>
  `${new Date(iso).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short", timeZone: "Europe/Paris" })} à ${hhmm(iso)}`;

function levelClass(a: number, t: PowerData["thresholds"]): { bar: string; text: string } {
  if (a >= t.shellyCutA) return { bar: "bg-red-500", text: "text-red-700" };
  if (a >= t.siteA) return { bar: "bg-orange-500", text: "text-orange-700" };
  if (a >= t.backA) return { bar: "bg-amber-400", text: "text-amber-700" };
  return { bar: "bg-emerald-500", text: "text-emerald-700" };
}

function eventText(e: PowerEvent): string {
  const label = EVENT_LABELS[e.kind] ?? e.kind;
  if (!e.detail) return label;
  return e.kind === "floor-on" ? `${label} : ${ZONE_LABELS[e.detail] ?? e.detail}` : `${label} (${e.detail})`;
}

export default function PowerCard() {
  const [data, setData] = useState<PowerData | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const load = async () => {
      try {
        const res = await fetch("/api/dashboard/heating/power", { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        setData((await res.json()) as PowerData);
        setError(false);
      } catch {
        setError(true);
      }
    };
    const start = () => {
      if (timer) return;
      void load();
      timer = setInterval(load, 30_000);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => (document.hidden ? stop() : start());
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  if (!data) {
    return error ? (
      <div className="mb-6 rounded-2xl border border-border bg-white p-4 text-sm text-gray-500">
        Délestage : mesure illisible pour le moment.
      </div>
    ) : null;
  }

  const t = data.thresholds;
  const live = data.live;
  const level = live ? levelClass(live.a, t) : null;
  const pct = (a: number) => `${Math.min(100, (a / GAUGE_MAX_A) * 100)}%`;

  return (
    <div className="mb-6 rounded-2xl border border-border bg-white p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-gray-900">Délestage — courant de la maison</h2>
        {live && (
          <span className="text-xs text-gray-500">
            Mesure du Shelly à {hhmm(live.at)}
            {data.peak15A !== null && ` · pointe du quart d'heure ${formatA(data.peak15A)} A`}
          </span>
        )}
      </div>

      {!live || !live.fresh ? (
        <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
          {live
            ? `Aucune mesure depuis ${hhmm(live.at)} : le site est en mode de repli (règles du soir). Le Shelly continue de délester seul.`
            : "Aucune mesure reçue : le site est en mode de repli (règles du soir). Le Shelly continue de délester seul."}
        </p>
      ) : (
        <>
          <div className="mt-2 flex items-baseline gap-3">
            <span className={`text-3xl font-bold ${level!.text}`}>{formatA(live.a)} A</span>
            <span className="text-sm text-gray-600">
              dont ballon 300 L {formatA(live.c)} A · thermo, buanderie et entrée {formatA(live.rowA)} A
            </span>
          </div>
          <div className="relative mt-3 h-3 rounded-full bg-gray-100" aria-hidden="true">
            <div className={`h-3 rounded-full ${level!.bar}`} style={{ width: pct(live.a) }} />
            {[t.backA, t.siteA, t.shellyCutA, t.floorA].map((a) => (
              <div key={a} className="absolute top-[-3px] h-[18px] w-px bg-gray-500" style={{ left: pct(a) }} />
            ))}
          </div>
          {/* Chiffres sous la jauge : 43, 45 et 47 se chevauchent sur un téléphone ; la ligne suivante les donne. */}
          <div className="relative mt-1 hidden h-4 text-[10px] text-gray-500 sm:block" aria-hidden="true">
            {[t.backA, t.siteA, t.shellyCutA, t.floorA].map((a) => (
              <span key={a} className="absolute -translate-x-1/2" style={{ left: pct(a) }}>
                {a}
              </span>
            ))}
          </div>
          <p className="mt-1 text-xs text-gray-500">
            {t.siteA} A : chambres à −1 °C · {t.shellyCutA} A : le Shelly coupe le 300 L · {t.floorA} A : un étage en
            éco · retour sous {t.backA} A.
          </p>
        </>
      )}

      <div className="mt-3 flex flex-wrap gap-2 text-sm">
        <span
          className={`rounded-full px-3 py-1 ${
            live?.shed ? "bg-red-100 font-medium text-red-800" : live?.vacant ? "bg-sky-100 font-medium text-sky-800" : "bg-gray-100 text-gray-700"
          }`}
        >
          {live?.shed
            ? "300 L délesté par le Shelly"
            : live?.vacant
              ? `300 L coupé, maison vide${data.vacant.until ? ` — rallumé le ${dayTime(data.vacant.until)}` : ""}`
              : "300 L alimenté"}
        </span>
        {!live?.vacant && data.vacant.planned && (
          <span className="rounded-full bg-sky-50 px-3 py-1 text-sky-800">
            {data.vacant.sent
              ? "Maison vide : coupure du 300 L demandée au Shelly"
              : `Maison vide : le 300 L serait coupé${data.vacant.until ? ` jusqu'au ${dayTime(data.vacant.until)}` : ""} (observation)`}
          </span>
        )}
        <span
          className={`rounded-full px-3 py-1 ${data.risk ? "bg-orange-100 font-medium text-orange-800" : "bg-gray-100 text-gray-700"}`}
        >
          {data.risk
            ? `Chambres à −1 °C (${data.risk.source === "measured" ? "mesure" : "règles du soir"}, depuis ${hhmm(data.risk.since)})`
            : "Chambres à leur consigne"}
        </span>
        <span
          className={`rounded-full px-3 py-1 ${data.floorShed.length ? "bg-orange-100 font-medium text-orange-800" : "bg-gray-100 text-gray-700"}`}
        >
          {data.floorShed.length
            ? `En éco ce quart d'heure : ${data.floorShed.map((z) => ZONE_LABELS[z] ?? z).join(", ")}`
            : "Aucun étage délesté"}
        </span>
      </div>

      <div className="mt-3 text-sm text-gray-700">
        {data.today ? (
          <>
            Maximum du jour : <span className="font-medium">{formatA(data.today.maxA)} A</span> à {hhmm(data.today.maxAt)}
            {data.today.shedMinutes > 0 && ` · 300 L délesté ${data.today.shedMinutes} min`}
          </>
        ) : (
          "Maximum du jour : pas encore de mesure aujourd'hui."
        )}
      </div>

      {data.events.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-sm text-gray-700">
          {data.events
            .slice()
            .reverse()
            .slice(0, 20)
            .map((e, i) => (
              <li key={`${e.at}-${i}`}>
                <span className="text-gray-500">{hhmm(e.at)}</span> — {eventText(e)}
              </li>
            ))}
        </ul>
      )}

      {data.days.length > 0 && (
        <details className="mt-3 text-sm text-gray-700">
          <summary className="cursor-pointer">Maximum de la maison, jour par jour</summary>
          <table className="mt-1 w-full text-left text-xs">
            <thead>
              <tr className="text-gray-500">
                <th className="py-1 pr-3 font-medium">Jour</th>
                <th className="py-1 pr-3 font-medium">Maximum</th>
                <th className="py-1 pr-3 font-medium">300 L délesté</th>
                <th className="py-1 pr-3 font-medium">Mesures reçues</th>
              </tr>
            </thead>
            <tbody>
              {data.days.map((d) => (
                <tr key={d.date} className="border-t border-gray-100">
                  <td className="py-1 pr-3">
                    {new Date(`${d.date}T12:00:00`).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" })}
                  </td>
                  <td className={`py-1 pr-3 ${levelClass(d.maxA, t).text}`}>
                    {formatA(d.maxA)} A à {hhmm(d.maxAt)}
                  </td>
                  <td className="py-1 pr-3">{d.shedMinutes > 0 ? `${d.shedMinutes} min` : "—"}</td>
                  <td className="py-1 pr-3">{d.readings} / 1 440</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}
