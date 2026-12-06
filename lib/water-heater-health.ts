import { getExpectedSettings, plausibleMiddle } from "./cozytouch";
import { PEAK_ABSENCE } from "./electrical-budget";
import type { CozytouchWaterHeaterStatus } from "./types";

/**
 * Contrôle du ballon : ce qui cloche **maintenant**, chaque constat avec un identifiant stable.
 *
 * Éco 55 °C, jamais de boost ; **Absence aux heures de pic** (`PEAK_WINDOWS`) quand des voyageurs
 * sont là, à 9 kVA seulement (`PEAK_ABSENCE` : plus d'Absence depuis le 12 kVA du 06/12/2026). Le
 * contrôle compare à ces réglages, recalculés à la même heure que l'automation.
 *
 * - **Absence manquante au pic** (9 kVA) : l'appoint peut tourner en plein pic → alerte.
 * - **Absence non attendue** : le thermo ne chauffe plus du tout → alerte (douches froides).
 * - **Boost actif**, **mode** autre qu'Éco, **consigne** divergente : alerte, sauf marche forcée
 *   lancée à la main que l'automation laisse tourner (`keepManualBoost`).
 *
 * La chauffe elle-même (PAC à l'arrêt, thermo arrêté) est surveillée toutes les 15 min par
 * `water-heater-automation` depuis le 06/12/2026 : ici, toutes les 2 h, l'alerte arrivait trop tard.
 *
 * La confirmation sur deux contrôles (une bascule que l'automation applique dans le quart d'heure
 * ne survit pas ; une panne, si) est faite par la route, avec la règle commune des alertes
 * (`reportAlerts`, `lib/alert-memory.ts`).
 */
export interface HealthIssue {
  id: string;
  message: string;
}

export type HealthStatus = Pick<
  CozytouchWaterHeaterStatus,
  | "isAvailable"
  | "mode"
  | "targetTemperature"
  | "boostActive"
  | "absenceActive"
  | "middleTemperature"
  | "bottomTemperature"
>;

export function waterHeaterIssues(
  guests: number,
  hour: number,
  minute: number,
  status: HealthStatus,
  opts: { manualBoost?: boolean; peakAbsence?: boolean } = {},
): HealthIssue[] {
  if (!status.isAvailable) {
    // Aucun état remonté : l'automation (15 min) porte déjà l'alerte « thermo injoignable ».
    return [];
  }

  const issues: HealthIssue[] = [];
  const expected = getExpectedSettings(guests, hour, minute, opts.peakAbsence ?? PEAK_ABSENCE);
  const manualBoost = opts.manualBoost ?? false;
  const absence = status.absenceActive ?? false;

  if (expected.absence && !absence) {
    issues.push({
      id: "absence-missing",
      message: "Heure de pic sans mode Absence : l'appoint de 1 800 W peut tourner en même temps que la maison.",
    });
  }
  if (!expected.absence && absence) {
    issues.push({
      id: "absence-stuck",
      message: "Mode Absence actif alors qu'il n'est pas attendu : le thermo ne chauffe plus du tout.",
    });
  }
  if (status.boostActive && !manualBoost) {
    issues.push({ id: "boost-on", message: "Boost actif : 1 800 W d'appoint en plus, jamais demandé par l'automation." });
  }
  if (status.mode !== expected.mode && !manualBoost) {
    issues.push({ id: "mode", message: `Mode divergent : attendu ${expected.mode}, constaté ${status.mode}.` });
  }
  if (status.targetTemperature !== expected.targetTemperature && !manualBoost) {
    issues.push({
      id: "target",
      message: `Consigne divergente : attendue ${expected.targetTemperature}°C, constatée ${status.targetTemperature}°C.`,
    });
  }
  if (plausibleMiddle(status) == null) {
    issues.push({
      id: "middle-missing",
      message: `Sonde du milieu absente ou aberrante (${status.middleTemperature ?? "—"}).`,
    });
  }

  return issues;
}
