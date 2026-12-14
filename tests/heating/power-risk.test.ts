import { describe, expect, it } from "vitest";
import {
  comfortOverrideWarning,
  countComfortOverrides,
  fallbackRiskReasons,
  inRiskWindow,
  nextPowerRisk,
  riskSetpointAction,
  zoneForRisk,
} from "@/lib/power-risk";
import { riskActive } from "@/lib/power-risk-state";

// Données inventées.
const at = (h: number, m: number) => h * 60 + m;
const NOW = new Date("2030-01-15T22:00:00Z");

describe("inRiskWindow — le soir, de 21 h 23 à 1 h 23", () => {
  it("passe minuit", () => {
    expect(inRiskWindow(at(21, 22))).toBe(false);
    expect(inRiskWindow(at(21, 23))).toBe(true);
    expect(inRiskWindow(at(23, 30))).toBe(true);
    expect(inRiskWindow(at(0, 17))).toBe(true);
    expect(inRiskWindow(at(1, 22))).toBe(true);
    expect(inRiskWindow(at(1, 23))).toBe(false);
    expect(inRiskWindow(at(12, 0))).toBe(false);
  });

  it("une fenêtre dans la journée se lit aussi", () => {
    expect(inRiskWindow(at(10, 0), { from: at(9, 0), to: at(11, 0) })).toBe(true);
    expect(inRiskWindow(at(12, 0), { from: at(9, 0), to: at(11, 0) })).toBe(false);
  });
});

describe("fallbackRiskReasons — mode de repli sans mesure", () => {
  it("10 voyageurs le soir : risque", () => {
    expect(fallbackRiskReasons({ guests: 10, comfortOverrides: 0, minuteOfDay: at(23, 17) })).toEqual(["guests"]);
  });

  it("9 voyageurs sans forçage : pas de risque", () => {
    expect(fallbackRiskReasons({ guests: 9, comfortOverrides: 4, minuteOfDay: at(23, 17) })).toEqual([]);
  });

  it("5 radiateurs forcés en confort, même un petit groupe : risque", () => {
    expect(fallbackRiskReasons({ guests: 2, comfortOverrides: 5, minuteOfDay: at(22, 2) })).toEqual([
      "comfort-overrides",
    ]);
  });

  it("les deux motifs ensemble (la nuit du 8 au 9/12)", () => {
    expect(fallbackRiskReasons({ guests: 16, comfortOverrides: 15, minuteOfDay: at(23, 17) })).toEqual([
      "guests",
      "comfort-overrides",
    ]);
  });

  it("maison vide : jamais de risque, forçages compris", () => {
    expect(fallbackRiskReasons({ guests: 0, comfortOverrides: 15, minuteOfDay: at(23, 17) })).toEqual([]);
  });

  it("hors de la fenêtre : pas de risque", () => {
    expect(fallbackRiskReasons({ guests: 20, comfortOverrides: 15, minuteOfDay: at(19, 47) })).toEqual([]);
    expect(fallbackRiskReasons({ guests: 20, comfortOverrides: 15, minuteOfDay: at(1, 32) })).toEqual([]);
  });
});

describe("nextPowerRisk — début de l'état gardé tant qu'il dure", () => {
  it("premier calcul : écrit, depuis maintenant", () => {
    const { risk, changed } = nextPowerRisk(null, ["guests"], NOW);
    expect(changed).toBe(true);
    expect(risk).toMatchObject({ active: true, reasons: ["guests"], source: "fallback", since: NOW.toISOString() });
  });

  it("risque qui dure : `since` inchangé, `at` mis à jour", () => {
    const first = nextPowerRisk(null, ["guests"], NOW).risk;
    const later = new Date(NOW.getTime() + 15 * 60_000);
    const { risk, changed } = nextPowerRisk(first, ["guests", "comfort-overrides"], later);
    expect(changed).toBe(false);
    expect(risk.since).toBe(NOW.toISOString());
    expect(risk.at).toBe(later.toISOString());
    expect(risk.reasons).toEqual(["guests", "comfort-overrides"]);
  });

  it("fin du risque : changement", () => {
    const first = nextPowerRisk(null, ["guests"], NOW).risk;
    const { risk, changed } = nextPowerRisk(first, [], new Date(NOW.getTime() + 3600_000));
    expect(changed).toBe(true);
    expect(risk.active).toBe(false);
  });
});

describe("riskActive — décision lue par heating-reset", () => {
  it("décision récente et active", () => {
    const risk = nextPowerRisk(null, ["guests"], NOW).risk;
    expect(riskActive(risk, new Date(NOW.getTime() + 20 * 60_000))).toBe(true);
  });

  it("décision vieille de plus de 45 min (cron arrêté) : ignorée", () => {
    const risk = nextPowerRisk(null, ["guests"], NOW).risk;
    expect(riskActive(risk, new Date(NOW.getTime() + 46 * 60_000))).toBe(false);
  });

  it("rien de connu ou risque levé : pas de risque", () => {
    expect(riskActive(null, NOW)).toBe(false);
    expect(riskActive(nextPowerRisk(null, [], NOW).risk, NOW)).toBe(false);
  });
});

describe("zoneForRisk — chambres à −1 °C", () => {
  const room = { id: "1er", cftTemp: 190, ecoTemp: 150 };
  const rdc = { id: "rdc", cftTemp: 190, ecoTemp: 150 };

  it("chambre pendant le risque : 19 → 18 °C, éco inchangé", () => {
    expect(zoneForRisk(room, true)).toEqual({ id: "1er", cftTemp: 180, ecoTemp: 150 });
  });

  it("le RDC n'est jamais baissé", () => {
    expect(zoneForRisk(rdc, true)).toBe(rdc);
  });

  it("hors risque : la zone telle quelle", () => {
    expect(zoneForRisk(room, false)).toBe(room);
  });

  it("jamais sous la consigne éco", () => {
    expect(zoneForRisk({ id: "dernier", cftTemp: 155, ecoTemp: 150 }, true).cftTemp).toBe(150);
  });

  it("une consigne temporaire montée à la main descend aussi d'1 °C", () => {
    expect(zoneForRisk({ id: "dernier", cftTemp: 210, ecoTemp: 150 }, true).cftTemp).toBe(200);
  });
});

describe("riskSetpointAction — baisser, puis rendre", () => {
  it("risque : radiateur au-dessus de la consigne baissée → baisser", () => {
    expect(riskSetpointAction({ risk: true, roomZone: true, lowered: false, actualCft: 190, loweredCft: 180 })).toBe(
      "lower",
    );
  });

  it("risque : déjà à la consigne baissée → rien", () => {
    expect(riskSetpointAction({ risk: true, roomZone: true, lowered: true, actualCft: 180, loweredCft: 180 })).toBe(
      "none",
    );
  });

  it("risque : radiateur illisible → baisser quand même", () => {
    expect(
      riskSetpointAction({ risk: true, roomZone: true, lowered: false, actualCft: undefined, loweredCft: 180 }),
    ).toBe("lower");
  });

  it("fin du risque : un radiateur baissé est rendu", () => {
    expect(riskSetpointAction({ risk: false, roomZone: true, lowered: true, actualCft: 180, loweredCft: 190 })).toBe(
      "restore",
    );
  });

  it("fin du risque : un radiateur jamais baissé n'est pas touché", () => {
    expect(riskSetpointAction({ risk: false, roomZone: true, lowered: false, actualCft: 180, loweredCft: 190 })).toBe(
      "none",
    );
  });

  it("RDC : jamais baissé, mais rendu s'il était suivi (zone renommée)", () => {
    expect(riskSetpointAction({ risk: true, roomZone: false, lowered: false, actualCft: 190, loweredCft: 190 })).toBe(
      "none",
    );
    expect(riskSetpointAction({ risk: false, roomZone: false, lowered: true, actualCft: 180, loweredCft: 190 })).toBe(
      "restore",
    );
  });
});

describe("countComfortOverrides", () => {
  it("compte les seuls overrides en confort", () => {
    const o = (mode: string) => ({ mode });
    expect(countComfortOverrides({ a: o("cft"), b: o("cft"), c: o("eco"), d: o("fro") })).toBe(2);
    expect(countComfortOverrides({})).toBe(0);
  });
});

describe("comfortOverrideWarning — forçage confort posé du dashboard", () => {
  const cft = { mode: "cft" };
  const base = { mode: "cft", existing: { a: cft, b: cft, c: { mode: "eco" } }, dids: ["d", "e"], guests: 4 };

  it("5 au total avec des voyageurs : avertissement", () => {
    expect(comfortOverrideWarning({ ...base, dids: ["d", "e", "f"] })?.count).toBe(5);
  });

  it("4 au total, ou maison vide, ou mode éco : rien", () => {
    expect(comfortOverrideWarning(base)).toBeNull();
    expect(comfortOverrideWarning({ ...base, dids: ["d", "e", "f"], guests: 0 })).toBeNull();
    expect(comfortOverrideWarning({ ...base, dids: ["d", "e", "f"], mode: "eco" })).toBeNull();
  });

  it("un radiateur déjà forcé en confort et visé de nouveau ne compte qu'une fois", () => {
    expect(comfortOverrideWarning({ ...base, dids: ["a", "b", "d", "e"] })).toBeNull();
  });
});
