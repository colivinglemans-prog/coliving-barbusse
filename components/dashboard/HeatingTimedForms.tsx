"use client";

import { useState } from "react";
import { OVERRIDE_HOURS, OVERRIDE_MODES } from "@/lib/heating-overrides";
import { BOOST_HOURS, BOOST_TEMPS_C } from "@/lib/heating-boosts";

/**
 * Les deux réglages temporaires du chauffage, en une ligne chacun (radiateur ou zone) :
 * forcer un mode N heures (`lib/heating-overrides.ts`) et monter la consigne confort N heures
 * (`lib/heating-boosts.ts`). Admin seulement : l'appelant décide de les rendre.
 */

const MODE_LABELS: Record<string, string> = {
  cft: "Confort",
  eco: "Éco",
  fro: "Hors-gel",
  presence: "Présence",
};

const SELECT = "rounded-lg border bg-white px-1.5 py-1.5 text-xs text-gray-700";

/** « 20,5 °C » */
export function formatTemp(c: number): string {
  return `${String(c).replace(".", ",")} °C`;
}

export function OverrideForm({
  onSubmit,
  loading,
  label = "Forcer",
}: {
  onSubmit: (override: { mode: string; hours: number }) => void;
  loading?: boolean;
  label?: string;
}) {
  const [mode, setMode] = useState<string>("cft");
  const [hours, setHours] = useState<number>(2);
  return (
    <div className="flex items-center gap-1.5">
      <select
        value={mode}
        onChange={(e) => setMode(e.target.value)}
        disabled={loading}
        aria-label="Mode forcé"
        className={`min-w-0 flex-1 border-amber-300 ${SELECT}`}
      >
        {OVERRIDE_MODES.map((m) => (
          <option key={m} value={m}>
            {MODE_LABELS[m] ?? m}
          </option>
        ))}
      </select>
      <select
        value={hours}
        onChange={(e) => setHours(Number(e.target.value))}
        disabled={loading}
        aria-label="Durée du forçage"
        className={`w-16 border-amber-300 ${SELECT}`}
      >
        {OVERRIDE_HOURS.map((h) => (
          <option key={h} value={h}>
            {h} h
          </option>
        ))}
      </select>
      <button
        onClick={() => onSubmit({ mode, hours })}
        disabled={loading}
        className="whitespace-nowrap rounded-lg border border-amber-400 px-2.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-50 transition-colors disabled:opacity-40"
      >
        {label}
      </button>
    </div>
  );
}

/**
 * Consigne confort temporaire. `zoneCftC` : consigne confort de la zone, en °C ; seules les
 * températures au-dessus sont proposées (la route refuse les autres). Rien à proposer : rien
 * n'est rendu.
 */
export function BoostForm({
  zoneCftC,
  onSubmit,
  loading,
  label = "Monter",
}: {
  zoneCftC: number | undefined;
  onSubmit: (boost: { temp: number; hours: number }) => void;
  loading?: boolean;
  label?: string;
}) {
  const temps = BOOST_TEMPS_C.filter((t) => zoneCftC !== undefined && t > zoneCftC);
  const [temp, setTemp] = useState<number | undefined>(undefined);
  const [hours, setHours] = useState<number>(2);
  if (temps.length === 0) return null;
  const chosen = temp !== undefined && temps.includes(temp) ? temp : temps[0];
  return (
    <div className="flex items-center gap-1.5">
      <select
        value={chosen}
        onChange={(e) => setTemp(Number(e.target.value))}
        disabled={loading}
        aria-label="Consigne confort temporaire"
        className={`min-w-0 flex-1 border-red-300 ${SELECT}`}
      >
        {temps.map((t) => (
          <option key={t} value={t}>
            Confort {formatTemp(t)}
          </option>
        ))}
      </select>
      <select
        value={hours}
        onChange={(e) => setHours(Number(e.target.value))}
        disabled={loading}
        aria-label="Durée de la consigne"
        className={`w-16 border-red-300 ${SELECT}`}
      >
        {BOOST_HOURS.map((h) => (
          <option key={h} value={h}>
            {h} h
          </option>
        ))}
      </select>
      <button
        onClick={() => onSubmit({ temp: chosen, hours })}
        disabled={loading}
        className="whitespace-nowrap rounded-lg border border-red-400 px-2.5 py-1.5 text-xs font-medium text-red-800 hover:bg-red-50 transition-colors disabled:opacity-40"
      >
        {label}
      </button>
    </div>
  );
}
