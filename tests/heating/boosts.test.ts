import { describe, expect, it } from "vitest";
import {
  BOOST_TEMPS_C,
  boostNotApplied,
  boostRaisesZone,
  endBoost,
  newBoost,
  parseBoost,
  zoneWithBoost,
  type SetpointBoost,
} from "@/lib/heating-boosts";
import { activeOverrides, overridesToRelease } from "@/lib/heating-overrides";

// Données inventées.
const NOW = new Date("2030-01-15T14:00:00Z"); // 15 h à Paris
const ZONE = { id: "rdc", cftTemp: 190, ecoTemp: 150 };

describe("newBoost — pose depuis le dashboard", () => {
  it("température et durée proposées : dixièmes de °C, fin = maintenant + durée", () => {
    expect(newBoost(20, 2, NOW)).toEqual({
      cftTemp: 200,
      until: "2030-01-15T16:00:00.000Z",
      setAt: NOW.toISOString(),
    });
    expect(newBoost(20.5, 1, NOW)?.cftTemp).toBe(205);
  });

  it("température hors de la liste refusée (plafond 22 °C)", () => {
    expect(newBoost(22.5, 2, NOW)).toBeNull();
    expect(newBoost(25, 2, NOW)).toBeNull();
    expect(newBoost(19, 2, NOW)).toBeNull();
    expect(newBoost("20", 2, NOW)).toBeNull();
  });

  it("durée hors de la liste refusée", () => {
    expect(newBoost(20, 5, NOW)).toBeNull();
    expect(newBoost(20, 48, NOW)).toBeNull();
    expect(newBoost(20, "2", NOW)).toBeNull();
  });

  it("les températures proposées montent par demi-degré jusqu'à 22 °C", () => {
    expect(Math.max(...BOOST_TEMPS_C)).toBe(22);
    for (const t of BOOST_TEMPS_C) expect(newBoost(t, 1, NOW)?.cftTemp).toBe(Math.round(t * 10));
  });
});

describe("boostRaisesZone — une consigne temporaire ne sert qu'à monter", () => {
  it("au-dessus de la zone : acceptée ; égale ou en dessous : refusée", () => {
    expect(boostRaisesZone({ cftTemp: 200 }, { cftTemp: 190 })).toBe(true);
    expect(boostRaisesZone({ cftTemp: 200 }, { cftTemp: 200 })).toBe(false);
    expect(boostRaisesZone({ cftTemp: 195 }, { cftTemp: 200 })).toBe(false);
  });

  it("zone sans consigne confort : refusée", () => {
    expect(boostRaisesZone({ cftTemp: 200 }, {})).toBe(false);
  });
});

describe("parseBoost — lecture Redis tolérante", () => {
  it("objet déjà décodé ou chaîne JSON", () => {
    const b = { cftTemp: 210, until: "2030-01-15T16:00:00.000Z", setAt: "2030-01-15T14:00:00.000Z" };
    expect(parseBoost(b)).toEqual(b);
    expect(parseBoost(JSON.stringify(b))).toEqual(b);
  });

  it("illisible ou hors des consignes proposées → null", () => {
    expect(parseBoost("pas du json")).toBeNull();
    expect(parseBoost({ cftTemp: 300, until: "2030-01-15T16:00:00Z" })).toBeNull();
    expect(parseBoost({ cftTemp: "200", until: "2030-01-15T16:00:00Z" })).toBeNull();
    expect(parseBoost({ cftTemp: 200, until: "demain" })).toBeNull();
    expect(parseBoost(null)).toBeNull();
  });
});

describe("zoneWithBoost — la zone vue par les crons pour un radiateur", () => {
  const boost: SetpointBoost = { cftTemp: 200, until: "2030-01-15T16:00:00.000Z", setAt: "x" };

  it("consigne temporaire : confort remplacé, éco et reste de la zone inchangés", () => {
    expect(zoneWithBoost(ZONE, boost)).toEqual({ id: "rdc", cftTemp: 200, ecoTemp: 150 });
  });

  it("sans consigne temporaire, ou plus basse que la zone : la zone telle quelle", () => {
    expect(zoneWithBoost(ZONE, undefined)).toBe(ZONE);
    expect(zoneWithBoost({ ...ZONE, cftTemp: 210 }, boost).cftTemp).toBe(210);
  });
});

describe("boostNotApplied — à reposer si le radiateur s'en écarte", () => {
  const boost: SetpointBoost = { cftTemp: 200, until: "2030-01-15T16:00:00.000Z", setAt: "x" };

  it("consigne déjà là : rien à faire", () => {
    expect(boostNotApplied({ cft_temp: 200, eco_temp: 150 }, boost)).toBe(false);
  });

  it("consigne baissée par un voyageur, ramenée par erreur, ou radiateur illisible : à reposer", () => {
    expect(boostNotApplied({ cft_temp: 190 }, boost)).toBe(true);
    expect(boostNotApplied({ cft_temp: 220 }, boost)).toBe(true);
    expect(boostNotApplied(null, boost)).toBe(true);
    expect(boostNotApplied(undefined, boost)).toBe(true);
  });
});

describe("échéance — mêmes règles que l'override", () => {
  it("l'échéance pile est échue", () => {
    const all: Record<string, SetpointBoost> = {
      enCours: { cftTemp: 200, until: "2030-01-15T14:00:01.000Z", setAt: "x" },
      pile: { cftTemp: 200, until: "2030-01-15T14:00:00.000Z", setAt: "x" },
    };
    expect(Object.keys(activeOverrides(all, NOW))).toEqual(["enCours"]);
    expect(overridesToRelease(all, NOW)).toEqual(["pile"]);
  });
});

describe("endBoost — annulation ou verrou", () => {
  it("en cours : échue maintenant, consigne gardée pour la remise", () => {
    const b: SetpointBoost = { cftTemp: 200, until: "2030-01-15T16:00:00.000Z", setAt: "2030-01-15T12:00:00.000Z" };
    const ended = endBoost(b, NOW);
    expect(ended).toEqual({ ...b, until: NOW.toISOString() });
    expect(overridesToRelease({ d1: ended }, NOW)).toEqual(["d1"]);
  });

  it("déjà échue : échéance d'origine gardée", () => {
    const b: SetpointBoost = { cftTemp: 200, until: "2030-01-15T13:00:00.000Z", setAt: "2030-01-15T11:00:00.000Z" };
    expect(endBoost(b, NOW)).toBe(b);
  });
});
