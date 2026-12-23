"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import type { CozytouchWaterHeaterStatus, CozytouchDHWMode } from "@/lib/types";
import type { DailyHeatingHours } from "@/lib/water-heater-log";
import DashboardNav from "@/components/dashboard/DashboardNav";
import WaterHeaterCard from "@/components/dashboard/WaterHeaterCard";

interface WaterHeaterData {
  status: CozytouchWaterHeaterStatus;
  seriesNote: string;
  /** Heure de pic (4 h 38-7 h, 16 h 38-22 h) : le thermo est en Absence si `peakAbsence` (9 kVA). */
  peak?: boolean;
  peakAbsence?: boolean;
  /** Heures de PAC et d'appoint par jour, le plus récent en tête. */
  daily?: DailyHeatingHours[];
}

export default function WaterHeaterPage() {
  const [data, setData] = useState<WaterHeaterData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [role, setRole] = useState<"admin" | "viewer">("viewer");
  const [viewAs, setViewAs] = useState<"admin" | "viewer" | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const fetchData = useCallback(async () => {
    try {
      const res = await fetch("/api/dashboard/water-heater");
      const json = await res.json();
      if (!res.ok || json.error) throw new Error(json.error ?? `HTTP ${res.status}`);
      setData(json);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erreur inconnue");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Fetch role
    fetch("/api/auth/me")
      .then((r) => r.json())
      .then((d) => { if (d.role) setRole(d.role); })
      .catch(() => {});

    // Initial fetch + polling
    // eslint-disable-next-line react-hooks/set-state-in-effect -- chargement réseau : le drapeau « chargement » posé avant le premier await est ce que le rendu doit montrer (même convention qu’Albiez).
    fetchData();
    intervalRef.current = setInterval(fetchData, 30_000);
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [fetchData]);

  async function handleControl(body: Record<string, unknown>) {
    try {
      const send = (b: Record<string, unknown>) =>
        fetch("/api/dashboard/water-heater/control", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(b),
        });
      const res = await send(body);
      if (res.status === 409) {
        // Appoint refusé par la règle de délestage : l'admin peut forcer, en connaissance de cause.
        const json = await res.json().catch(() => ({}));
        const message = json.error ?? "Appoint électrique non permis en ce moment.";
        if (
          role === "admin" &&
          window.confirm(
            `${message}\n\nForcer quand même ? L'automation reprendra la main à son prochain passage (15 min au plus).`,
          )
        ) {
          const forced = await send({ ...body, force: true });
          if (!forced.ok) window.alert(`Échec du forçage (HTTP ${forced.status}).`);
        } else if (role !== "admin") {
          window.alert(message);
        }
      }
      setTimeout(fetchData, 2000);
    } catch {
      // Silently fail — next poll will show the state
    }
  }

  const effectiveRole = viewAs ?? role;

  return (
    <>
      <DashboardNav />
      <div className="mx-auto max-w-3xl px-6 py-8">
        <div className="mb-6 flex items-center justify-between">
          <h1 className="text-2xl font-bold text-gray-900">Eau chaude</h1>
          {role === "admin" && (
            <button
              onClick={() => setViewAs(viewAs ? null : "viewer")}
              className="rounded-lg bg-gray-100 px-3 py-1.5 text-sm font-medium text-gray-600 hover:bg-gray-200"
            >
              {viewAs ? "Vue admin" : "Vue viewer"}
            </button>
          )}
        </div>

        {loading && !data && (
          <div className="flex items-center justify-center py-24">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-sky-200 border-t-sky-500" />
          </div>
        )}

        {error && !data && (
          <div className="rounded-2xl bg-red-50 p-6 text-red-600">{error}</div>
        )}

        {data && (
          <div
            className={`mb-4 rounded-2xl border p-4 text-sm ${
              data.peak && data.peakAbsence ? "border-amber-200 bg-amber-50 text-amber-900" : "border-sky-200 bg-sky-50 text-sky-900"
            }`}
          >
            {data.peak && data.peakAbsence
              ? "Heure de pic (4 h 38-7 h, 16 h 38-22 h) : thermo en Absence, le ballon classique fournit l'eau chaude."
              : data.peakAbsence
                ? "Hors pic : thermo en Éco (60 °C en séjour, 50 °C maison vide), il gère seul PAC et appoint."
                : "Thermo en Éco à toute heure, 60 °C en séjour dès 12 h la veille de l'arrivée, 50 °C maison vide (12 kVA, jamais d'Absence) : il gère seul PAC et appoint."}
            {" "}Absence constatée : {data.status.absenceActive ? "oui" : "non"}.
            {effectiveRole === "admin" && (
              <button
                onClick={() => handleControl({ action: "setAbsence", on: !data.status.absenceActive })}
                className="ml-3 rounded-lg bg-white/70 px-3 py-1 text-xs font-medium ring-1 ring-current hover:bg-white"
              >
                {data.status.absenceActive ? "Lever l'Absence" : "Passer en Absence"}
              </button>
            )}
            <div className="mt-1 text-xs opacity-75">
              L’automation repasse toutes les 15 min et réapplique la règle.
            </div>
          </div>
        )}

        {data && (
          <WaterHeaterCard
            data={data.status}
            seriesNote={data.seriesNote}
            daily={data.daily}
            onSetMode={(mode: CozytouchDHWMode) => handleControl({ action: "setMode", mode })}
            onSetBoost={(on: boolean) => handleControl({ action: "setBoost", on })}
            onRefresh={() => handleControl({ action: "refresh" })}
            loading={loading}
            role={effectiveRole}
          />
        )}
      </div>
    </>
  );
}
