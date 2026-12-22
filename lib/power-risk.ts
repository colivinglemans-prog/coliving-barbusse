/**
 * Risque de dépasser les 12 kVA (coupure du 8→9/12/2026 vers 23 h 15-23 h 35 : forçage confort sur
 * tous les radiateurs, appoint du thermo et ballon de 300 L en recharge). Plan
 * `serene-knitting-starlight`, lot 1.A (mode de repli, **sans mesure**) et lot 1.2 (chambres à
 * −1 °C). Fonctions pures, testées sans Redis (`tests/heating/power-risk.test.ts`).
 *
 * **Mode mesuré** (lot 1.B, `lib/power-reading.ts`) : dès qu'une mesure du Shelly a moins de
 * 3 min, elle seule décide, à toute heure : risque dès 43 A sur le dernier quart d'heure ou si le
 * Shelly a délesté le 300 L, fin quand le quart d'heure est resté sous 40 A.
 *
 * **Mode de repli** : tant qu'aucune mesure du Shelly n'arrive (Wi-Fi coupé, Shelly muet, ou sa
 * mesure a plus de 3 min), le risque se décide sur des règles simples, **le soir de 21 h 23 à
 * 1 h 23**, s'il y a des voyageurs **et** :
 * - au moins 10 voyageurs ;
 * - **ou** au moins 5 radiateurs forcés en confort (`cft`) par un override.
 *
 * **Pendant le risque**, les chambres (tout sauf le RDC) passent à leur consigne confort **moins
 * 1 °C**, et la retrouvent à la sortie. Le thermo n'est pas touché : il reste chaud (décision de
 * l'hôte du 13/12, jamais d'Absence).
 *
 * La décision est écrite par `heating-automation` dans `barbusse:power:risk` ; `heating-reset` et
 * le dashboard la **lisent** sans la recalculer.
 */

/** Fenêtre du soir, en minutes depuis minuit (heure de Paris) ; elle passe minuit. */
export const RISK_WINDOW = { from: 21 * 60 + 23, to: 1 * 60 + 23 } as const;

/** Seuils du mode de repli. */
export const FALLBACK_RULES = { minGuests: 10, minComfortOverrides: 5 } as const;

/** Zones baissées pendant le risque : les chambres. Jamais le RDC (pièces de vie). */
export const ROOM_ZONES: ReadonlySet<string> = new Set(["chambre-rdc", "1er", "dernier"]);

/** Baisse de la consigne confort, en dixièmes de °C comme l'API Heatzy (10 = 1 °C). */
export const RISK_LOWER_TENTHS = 10;

export type PowerRiskReason = "guests" | "comfort-overrides" | "measured" | "shed";

/** `measured` = décidé sur la mesure du Shelly ; `fallback` = sans mesure. */
export type PowerRiskSource = "fallback" | "measured";

export interface PowerRisk {
  active: boolean;
  /** Motifs du risque (vide hors risque). */
  reasons: PowerRiskReason[];
  /** Mode de décision. */
  source: PowerRiskSource;
  /** Début de l'état courant (actif ou non), ISO 8601. */
  since: string;
  /** Dernier calcul, ISO 8601. */
  at: string;
}

/** La minute du jour (0-1439) est-elle dans la fenêtre du soir ? Gère le passage de minuit. */
export function inRiskWindow(minuteOfDay: number, window: { from: number; to: number } = RISK_WINDOW): boolean {
  return window.from > window.to
    ? minuteOfDay >= window.from || minuteOfDay < window.to
    : minuteOfDay >= window.from && minuteOfDay < window.to;
}

/** Motifs du risque sans mesure ; vide = pas de risque. */
export function fallbackRiskReasons(input: {
  guests: number;
  comfortOverrides: number;
  minuteOfDay: number;
}): PowerRiskReason[] {
  if (input.guests <= 0 || !inRiskWindow(input.minuteOfDay)) return [];
  const reasons: PowerRiskReason[] = [];
  if (input.guests >= FALLBACK_RULES.minGuests) reasons.push("guests");
  if (input.comfortOverrides >= FALLBACK_RULES.minComfortOverrides) reasons.push("comfort-overrides");
  return reasons;
}

/**
 * Le nouvel état, à partir du précédent : `since` ne bouge que quand le risque change (posé ou
 * levé). `changed` dit à l'appelant s'il faut l'écrire.
 */
export function nextPowerRisk(
  prev: PowerRisk | null,
  reasons: PowerRiskReason[],
  now: Date,
  source: PowerRiskSource = "fallback",
): { risk: PowerRisk; changed: boolean } {
  const active = reasons.length > 0;
  const changed = prev === null || prev.active !== active;
  const since = changed ? now.toISOString() : prev!.since;
  return { risk: { active, reasons, source, since, at: now.toISOString() }, changed };
}

/**
 * La zone telle que les crons doivent la voir pendant le risque : consigne confort **moins 1 °C**
 * pour une chambre, jamais sous la consigne éco. Hors risque ou hors chambre : la zone telle
 * quelle. À appliquer **après** la consigne temporaire (`zoneWithBoost`) : une chambre montée à
 * 21 °C par l'hôte descend à 20 °C pendant le risque.
 */
export function zoneForRisk<Z extends { id: string; cftTemp?: number; ecoTemp?: number }>(zone: Z, risk: boolean): Z {
  if (!risk || !ROOM_ZONES.has(zone.id) || zone.cftTemp === undefined) return zone;
  const floor = zone.ecoTemp ?? 0;
  const cftTemp = Math.max(zone.cftTemp - RISK_LOWER_TENTHS, floor);
  return cftTemp === zone.cftTemp ? zone : { ...zone, cftTemp };
}

/**
 * Que faire de la consigne confort d'un radiateur de chambre à ce passage ?
 * - `lower` : risque en cours et le radiateur est au-dessus de la consigne baissée ;
 * - `restore` : plus de risque, et ce radiateur avait été baissé (il est dans `lowered`) ;
 * - `none` : rien à faire.
 *
 * `restore` ne dépend pas de la situation (maison vide comprise) : un radiateur baissé ne doit
 * jamais le rester. La remise n'est effacée de `lowered` qu'une fois acceptée (appelant).
 */
export function riskSetpointAction(input: {
  risk: boolean;
  roomZone: boolean;
  lowered: boolean;
  actualCft: number | undefined;
  loweredCft: number | undefined;
}): "lower" | "restore" | "none" {
  if (!input.roomZone) return input.lowered && !input.risk ? "restore" : "none";
  if (input.risk) {
    if (input.loweredCft === undefined) return "none";
    return input.actualCft === undefined || input.actualCft > input.loweredCft ? "lower" : "none";
  }
  return input.lowered ? "restore" : "none";
}

/** Nombre de radiateurs tenus en confort par un override en cours. */
export function countComfortOverrides(overrides: Readonly<Record<string, { mode: string }>>): number {
  return Object.values(overrides).filter((o) => o.mode === "cft").length;
}

/**
 * Forçage confort posé depuis le dashboard (lot 1.4) : nombre de radiateurs forcés en confort
 * **après** la pose, et s'il faut demander confirmation (« risque de disjonction ») : mode confort,
 * voyageurs là, et au moins `FALLBACK_RULES.minComfortOverrides` radiateurs forcés au total — le
 * seuil qui déclenche aussi le risque du soir. `null` = rien à demander.
 */
export function comfortOverrideWarning(input: {
  mode: string;
  existing: Readonly<Record<string, { mode: string }>>;
  dids: readonly string[];
  guests: number;
}): { count: number; message: string } | null {
  if (input.mode !== "cft" || input.guests <= 0) return null;
  const targeted = new Set(input.dids);
  const others = Object.entries(input.existing).filter(([did, o]) => o.mode === "cft" && !targeted.has(did)).length;
  const count = others + targeted.size;
  if (count < FALLBACK_RULES.minComfortOverrides) return null;
  return {
    count,
    message:
      `Risque de disjonction : ${count} radiateurs seraient forcés en confort, avec ${input.guests} voyageur(s) dans la maison. ` +
      "Le soir (21 h 23 - 1 h 23), les chambres seront baissées d'1 °C. Confirmer le forçage ?",
  };
}
