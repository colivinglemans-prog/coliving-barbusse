import { describe, expect, it } from "vitest";
import { GRID_MAX_AGE_HOURS, GRID_STALE_HOURS, gridRenewal } from "@/lib/pricing/prices-written";

const AT = "2026-12-01T07:10:40.000Z";

describe("grille Tarifs : renouvellement sur changement (gridRenewal)", () => {
  it("envoi réel, coupe-circuit levé, heure d'écriture connue : sur changement", () => {
    expect(gridRenewal({ mode: "live", halted: false, writtenAt: AT })).toEqual({
      changedAt: AT,
      maxAgeHours: GRID_MAX_AGE_HOURS,
    });
  });

  it("par âge (comme avant la bascule) dès qu'un doute existe", () => {
    // Envoi à blanc ou coupé : Beyond (ou personne) écrit, à des heures inconnues.
    expect(gridRenewal({ mode: "dry", halted: false, writtenAt: AT })).toBeUndefined();
    expect(gridRenewal({ mode: "off", halted: false, writtenAt: AT })).toBeUndefined();
    // Coupe-circuit posé (écart relu, retour arrière en cours).
    expect(gridRenewal({ mode: "live", halted: true, writtenAt: AT })).toBeUndefined();
    // Aucune écriture notée (juste après le déploiement), Redis illisible, valeur illisible.
    expect(gridRenewal({ mode: "live", halted: false, writtenAt: null })).toBeUndefined();
    expect(gridRenewal({ mode: "live", halted: false, writtenAt: undefined })).toBeUndefined();
    expect(gridRenewal({ mode: "live", halted: false, writtenAt: "hier" })).toBeUndefined();
  });

  it("la grille n'est dite périmée qu'au-delà du filet et de 24 h + un cycle", () => {
    expect(GRID_STALE_HOURS).toBeGreaterThan(GRID_MAX_AGE_HOURS);
    expect(GRID_STALE_HOURS).toBeGreaterThan(24 + 2);
  });
});
