/**
 * Format de transport de Beds24 — **monté dans le socle au Lot 2**.
 *
 * Réexporté ici sous ses noms d'origine pour que les dix modules qui parlent vraiment à
 * l'API — factures, taxe de séjour, commissions, code Nuki, notifications d'arrivée — gardent
 * leur import. Ils ont besoin de la forme brute, avec `invoiceItems` et `infoItems` ; tout ce
 * qui **calcule** doit passer par `Booking` (`@sejour/socle/lib/booking`), auquel
 * `lib/beds24.ts` traduit.
 */
export type {
  Beds24Booking,
  Beds24InfoItem,
  Beds24InvoiceItem,
  Beds24Property,
} from "@sejour/socle/lib/beds24-types";

// ─── Heatzy Pilote Pro ──────────────────────────────────────

export type HeatzyMode = "cft" | "eco" | "fro" | "stop" | "presence";

export interface HeatzyDeviceAlert {
  level: "error" | "warning";
  message: string;
}

export interface HeatzyDevice {
  did: string;
  name: string;
  zone: string;
  mode: HeatzyMode | string;
  curSignal?: string;          // signal réellement envoyé par le fil pilote
  isOnline: boolean;
  isHeating: boolean;          // true si le radiateur chauffe actuellement
  temperature?: number;
  humidity?: number;
  cftTemp?: number;            // température confort actuelle du device (°C)
  ecoTemp?: number;            // température éco actuelle du device (°C)
  isLocked: boolean;            // true si verrouillé en hors-gel (ignoré par les crons)
  lockedUntil?: string;         // jour (YYYY-MM-DD) où le verrou est levé, après la libération (lib/heating-locks.ts)
  override?: { mode: HeatzyMode; until: string }; // override temporaire en cours (lib/heating-overrides.ts)
  boost?: { cftTemp: number; until: string }; // consigne confort temporaire en cours, en °C (lib/heating-boosts.ts)
  pilotLocked: boolean;         // true si boutons physiques du Heatzy verrouillés
  presenceDetected?: boolean;   // true si capteur détecte quelqu'un (seulement en mode présence)
  expectedMode?: HeatzyMode | string;
  targetTemp?: number;         // consigne attendue en °C
  alerts: HeatzyDeviceAlert[]; // liste des alertes (peut en avoir plusieurs)
}

export interface HeatzyDeviceConfig {
  did: string;
  name: string;
  defaultMode: HeatzyMode;
  /**
   * Radiateur dont le module Heatzy n'est pas appairé (aucun au 2026-11-07) : la
   * préparation d'arrivée l'ignore, il ne déclenche jamais d'alerte d'arrivée. L'automatisation
   * continue de lui envoyer son mode.
   */
  unpaired?: boolean;
  /**
   * `false` : radiateur toujours piloté, mais **jamais dans une alerte** (hors ligne, mode refusé,
   * coupure de courant, préparation d'arrivée). Pour un radiateur en panne connue qui décroche
   * sans conséquence — Véranda D depuis le 2026-11-14, décision de l'hôte.
   */
  alerts?: boolean;
  /**
   * `true` : pièce écartée du calcul de la préchauffe selon l'écart (`lib/heating-preheat.ts`)
   * et du confort du soir d'arrivée (`lib/heating-evening.ts`), pour qu'une pièce mal isolée ou à
   * la sonde douteuse ne pilote pas sa zone. Les vérandas et la chambre 9 (températures étranges,
   * décision de l'hôte), 25/12/2026. Le radiateur suit sa zone comme avant.
   */
  preheatIgnore?: boolean;
  /** Puissance du radiateur en watts, pour l'estimation de charge (`lib/radiator-load.ts`). Défaut : 1 000 W (ACOVA Atoll LCD 1000). */
  powerW?: number;
}

export interface HeatzyZone {
  id: string;
  label: string;
  defaultMode: HeatzyMode;
  nightMode?: HeatzyMode; // mode applied 0h-5h during reservation (e.g. "presence" for common areas)
  cftTemp?: number; // comfort temp in tenths (e.g. 210 = 21.0°C)
  ecoTemp?: number; // eco temp in tenths (e.g. 170 = 17.0°C)
  /**
   * Décalage signé des bascules de la zone, en minutes (`zoneHour`, `lib/heating-schedule.ts`) :
   * −15 = un quart d'heure plus tôt. Évite que toute la maison monte en chauffe à la même minute.
   */
  staggerMinutes?: number;
  devices: HeatzyDeviceConfig[];
}

export interface HeatzyZoneConfig {
  zones: HeatzyZone[];
  excludedDevices?: string[]; // DIDs to ignore in scans (personal devices)
  roomMapping: Record<
    string,
    {
      beds24PropertyId: number;
      beds24RoomId?: number;
      zoneId: string;
      deviceIds: string[];
    }
  >;
}

// ─── Cozytouch Water Heater ────────────────────────────────

export type CozytouchDHWMode = "autoMode" | "manualEcoActive" | "manualEcoInactive";

export interface CozytouchWaterHeaterStatus {
  bottomTemperature: number;
  middleTemperature?: number;
  targetTemperature: number;
  mode: CozytouchDHWMode;
  isHeating: boolean;
  boostActive: boolean;
  /** Mode Absence (`modbuslink:DHWAbsenceModeState`) : plus aucune chauffe. */
  absenceActive?: boolean;
  remainingHotWater?: number;
  showersRemaining?: number;
  capacity?: number;
  powerHeatPump?: number;
  powerElectric?: number;
  /** Compteurs cumulés d'heures de fonctionnement (PAC, appoint électrique), tels que remontés. */
  heatPumpHours?: number;
  electricHours?: number;
  isAvailable: boolean;
  energyConsumption?: number;
  /** Code d'erreur du ballon (`modbuslink:DHWErrorState`), 255 = aucune erreur. */
  error?: { code: number; minor?: number; family?: string; type?: number };
}
