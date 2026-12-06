"use client";

import { useState } from "react";
import type { CozytouchWaterHeaterStatus, CozytouchDHWMode } from "@/lib/types";
import type { DailyHeatingHours } from "@/lib/water-heater-log";

interface WaterHeaterCardProps {
  data: CozytouchWaterHeaterStatus;
  seriesNote: string;
  /** Heures de PAC et d'appoint par jour (06/12/2026), le plus récent en tête. */
  daily?: DailyHeatingHours[];
  onSetMode: (mode: CozytouchDHWMode) => void;
  onSetBoost: (on: boolean) => void;
  onRefresh: () => void;
  loading: boolean;
  role: "admin" | "viewer";
}

const MODE_CONFIG: { mode: CozytouchDHWMode; label: string; color: string; activeColor: string }[] = [
  { mode: "autoMode", label: "Auto", color: "bg-gray-100 text-gray-700 hover:bg-green-100", activeColor: "bg-green-500 text-white" },
  { mode: "manualEcoActive", label: "Éco", color: "bg-gray-100 text-gray-700 hover:bg-blue-100", activeColor: "bg-blue-500 text-white" },
  { mode: "manualEcoInactive", label: "Performance", color: "bg-gray-100 text-gray-700 hover:bg-orange-100", activeColor: "bg-orange-500 text-white" },
];

export default function WaterHeaterCard({
  data,
  seriesNote,
  daily,
  onSetMode,
  onSetBoost,
  onRefresh,
  loading,
  role,
}: WaterHeaterCardProps) {
  const [actionLoading, setActionLoading] = useState(false);
  const isAdmin = role === "admin";
  const busy = loading || actionLoading;

  async function handleAction(fn: () => void) {
    setActionLoading(true);
    try {
      fn();
    } finally {
      setTimeout(() => setActionLoading(false), 2000);
    }
  }

  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
      {/* Header */}
      <div className="mb-5 flex items-center justify-between">
        <h3 className="text-lg font-semibold text-gray-900">
          Ballon thermodynamique
          <span className="ml-2 text-sm font-normal text-gray-400">{data.capacity ? `${data.capacity}L` : ""}</span>
        </h3>
        <div className="flex items-center gap-2">
          {busy && (
            <svg className="h-4 w-4 animate-spin text-gray-400" viewBox="0 0 24 24" fill="none">
              <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" className="opacity-25" />
              <path fill="currentColor" d="M4 12a8 8 0 018-8V0C5.4 0 0 5.4 0 12h4z" className="opacity-75" />
            </svg>
          )}
          <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${
            data.isAvailable ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"
          }`}>
            {data.isAvailable ? "En ligne" : "Hors ligne"}
          </span>
        </div>
      </div>

      {/* Metrics */}
      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl bg-sky-50 p-4">
          <p className="text-xs font-medium text-gray-500">Temp. basse</p>
          <p className="mt-1 text-2xl font-bold text-sky-600">{data.bottomTemperature}°C</p>
          {data.middleTemperature != null && (
            <p className="text-xs text-gray-400">Milieu : {data.middleTemperature}°C</p>
          )}
        </div>
        <div className="rounded-xl bg-indigo-50 p-4">
          <p className="text-xs font-medium text-gray-500">Consigne</p>
          <p className="mt-1 text-2xl font-bold text-indigo-600">{data.targetTemperature}°C</p>
        </div>
        {data.showersRemaining != null && (
          <div className="rounded-xl bg-teal-50 p-4">
            <p className="text-xs font-medium text-gray-500">Douches restantes</p>
            <p className="mt-1 text-2xl font-bold text-teal-600">{data.showersRemaining}</p>
            {data.remainingHotWater != null && (
              <p className="text-xs text-gray-400">{data.remainingHotWater}L disponibles</p>
            )}
          </div>
        )}
        {data.energyConsumption != null && (
          <div className="rounded-xl bg-amber-50 p-4">
            <p className="text-xs font-medium text-gray-500">Consommation</p>
            <p className="mt-1 text-2xl font-bold text-amber-600">
              {(data.energyConsumption / 1000).toFixed(0)} kWh
            </p>
          </div>
        )}
      </div>

      {/* Status badges */}
      <div className="mb-5 flex flex-wrap gap-2">
        {data.isHeating && (
          <span className="inline-flex items-center gap-1 rounded-full bg-orange-50 px-3 py-1 text-sm font-medium text-orange-600">
            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-orange-500" />
            Chauffe
            {data.powerHeatPump != null && data.powerElectric != null && data.powerElectric > 0 && (
              <span className="text-xs text-orange-400 ml-1">
                (PAC {data.powerHeatPump}W + Élec {data.powerElectric}W)
              </span>
            )}
            {data.powerHeatPump != null && (data.powerElectric == null || data.powerElectric === 0) && (
              <span className="text-xs text-orange-400 ml-1">
                (PAC {data.powerHeatPump}W)
              </span>
            )}
          </span>
        )}
        {data.boostActive && (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-3 py-1 text-sm font-medium text-amber-600">
            Boost actif
          </span>
        )}
      </div>

      {/* Mode buttons */}
      <div className="mb-4">
        <p className="mb-2 text-sm font-medium text-gray-500">Mode</p>
        <div className="flex gap-2">
          {MODE_CONFIG.map(({ mode, label, color, activeColor }) => (
            <button
              key={mode}
              onClick={() => handleAction(() => onSetMode(mode))}
              disabled={!isAdmin || busy}
              className={`rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:opacity-50 ${
                data.mode === mode ? activeColor : color
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Boost buttons */}
      {isAdmin && (
        <div className="mb-4">
          <p className="mb-2 text-sm font-medium text-gray-500">Boost</p>
          <div className="flex gap-2">
            {!data.boostActive ? (
              <button
                onClick={() => handleAction(() => onSetBoost(true))}
                disabled={busy}
                className="rounded-lg bg-amber-100 px-3 py-1.5 text-sm font-medium text-amber-700 transition-colors hover:bg-amber-200 disabled:opacity-50"
              >
                Activer le boost
              </button>
            ) : (
              <button
                onClick={() => handleAction(() => onSetBoost(false))}
                disabled={busy}
                className="rounded-lg bg-gray-100 px-3 py-1.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-200 disabled:opacity-50"
              >
                Désactiver le boost
              </button>
            )}
            <button
              onClick={() => handleAction(() => onRefresh())}
              disabled={busy}
              className="ml-auto rounded-lg bg-gray-100 px-3 py-1.5 text-sm font-medium text-gray-500 transition-colors hover:bg-gray-200 disabled:opacity-50"
            >
              Actualiser
            </button>
          </div>
        </div>
      )}

      {/* Heures de PAC et d'appoint par jour : la PAC fait-elle son travail ? */}
      {daily && daily.length > 0 && (
        <div className="mb-4">
          <p className="mb-2 text-sm font-medium text-gray-500">Qui chauffe, jour par jour</p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-gray-400">
                  <th className="py-1 pr-3 font-medium">Jour</th>
                  <th className="py-1 pr-3 font-medium">Voyageurs</th>
                  <th className="py-1 pr-3 font-medium">PAC</th>
                  <th className="py-1 pr-3 font-medium">Appoint</th>
                </tr>
              </thead>
              <tbody>
                {daily.map((d) => {
                  // Appoint plus long que la PAC : la PAC ne fait pas son travail.
                  const warn = d.electricHours > d.heatPumpHours && d.electricHours >= 2;
                  return (
                    <tr key={d.date} className={`border-t border-gray-100 ${warn ? "text-red-600" : "text-gray-700"}`}>
                      <td className="py-1 pr-3">
                        {new Date(`${d.date}T12:00:00`).toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" })}
                      </td>
                      <td className="py-1 pr-3">{d.maxGuests}</td>
                      <td className="py-1 pr-3">{d.heatPumpHours} h</td>
                      <td className="py-1 pr-3">
                        {d.electricHours} h{warn ? " ⚠" : ""}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-1 text-xs text-gray-400">
            Compteurs du ballon, en heures entières. En rouge : l&apos;appoint (1 800 W, coût ×3) a plus tourné que la PAC.
          </p>
        </div>
      )}

      {/* Series info note */}
      <div className="rounded-xl bg-blue-50 px-4 py-3 text-sm text-blue-700">
        {seriesNote}
      </div>
    </div>
  );
}
