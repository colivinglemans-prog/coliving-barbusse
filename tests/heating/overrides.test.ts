import { describe, expect, it } from "vitest";
import {
  activeOverrides,
  newOverride,
  overrideEndLabel,
  overridesToRelease,
  parseOverride,
  type HeatingOverride,
} from "@/lib/heating-overrides";

// Données inventées.
const NOW = new Date("2030-01-15T14:00:00Z"); // 15 h à Paris

describe("newOverride — pose depuis le dashboard", () => {
  it("mode et durée proposés : fin = maintenant + durée", () => {
    const o = newOverride("cft", 3, NOW);
    expect(o).toEqual({ mode: "cft", until: "2030-01-15T17:00:00.000Z", setAt: NOW.toISOString() });
  });

  it("durée hors de la liste refusée", () => {
    expect(newOverride("cft", 5, NOW)).toBeNull();
    expect(newOverride("cft", 0, NOW)).toBeNull();
    expect(newOverride("cft", 48, NOW)).toBeNull();
    expect(newOverride("cft", "2", NOW)).toBeNull();
  });

  it("mode hors de la liste refusé (stop compris)", () => {
    expect(newOverride("stop", 2, NOW)).toBeNull();
    expect(newOverride("turbo", 2, NOW)).toBeNull();
  });

  it("les quatre modes proposés passent", () => {
    for (const m of ["cft", "eco", "presence", "fro"]) expect(newOverride(m, 1, NOW)?.mode).toBe(m);
  });
});

describe("parseOverride — lecture Redis tolérante", () => {
  it("objet déjà décodé ou chaîne JSON", () => {
    const o = { mode: "eco", until: "2030-01-15T16:00:00.000Z", setAt: "2030-01-15T14:00:00.000Z" };
    expect(parseOverride(o)).toEqual(o);
    expect(parseOverride(JSON.stringify(o))).toEqual(o);
  });

  it("illisible → null", () => {
    expect(parseOverride("pas du json")).toBeNull();
    expect(parseOverride({ mode: "stop", until: "2030-01-15T16:00:00Z" })).toBeNull();
    expect(parseOverride({ mode: "cft", until: "demain" })).toBeNull();
    expect(parseOverride(null)).toBeNull();
  });
});

describe("activeOverrides / overridesToRelease — passage de heating-automation", () => {
  const all: Record<string, HeatingOverride> = {
    enCours: { mode: "cft", until: "2030-01-15T14:00:01.000Z", setAt: "x" },
    pile: { mode: "eco", until: "2030-01-15T14:00:00.000Z", setAt: "x" },
    passe: { mode: "presence", until: "2030-01-15T10:00:00.000Z", setAt: "x" },
  };

  it("l'échéance pile est échue, un cron manqué ne prolonge rien", () => {
    expect(Object.keys(activeOverrides(all, NOW))).toEqual(["enCours"]);
    expect(overridesToRelease(all, NOW).sort()).toEqual(["passe", "pile"]);
  });

  it("aucun override : rien à lever", () => {
    expect(overridesToRelease({}, NOW)).toEqual([]);
    expect(activeOverrides({}, NOW)).toEqual({});
  });
});

describe("overrideEndLabel — heure de Paris", () => {
  it("même jour : « 18 h 30 »", () => {
    expect(overrideEndLabel("2030-01-15T17:30:00Z", NOW)).toBe("18 h 30");
  });

  it("heure ronde : « 17 h »", () => {
    expect(overrideEndLabel("2030-01-15T16:00:00Z", NOW)).toBe("17 h");
  });

  it("lendemain : « demain 3 h »", () => {
    expect(overrideEndLabel("2030-01-16T02:00:00Z", NOW)).toBe("demain 3 h");
  });
});
