/**
 * Mandatory invoice mentions (socle v4.3.0, audit of 2026-12-09): the SIREN and the "EI" status
 * on every invoice, and the business-customer terms (late penalties, 40 € recovery fee, no
 * early-payment discount). They must never disappear from the template.
 */
import { describe, expect, it } from "vitest";
import { INVOICE_TEMPLATE } from "@/lib/invoice-config";
import { LEGAL_ENTITY } from "@/lib/legal";

describe("INVOICE_TEMPLATE mentions", () => {
  it("carries the SIREN and the EI status from lib/legal.ts", () => {
    const identity = INVOICE_TEMPLATE.mentions.legalIdentity ?? "";
    expect(identity).toContain(`SIREN ${LEGAL_ENTITY.siren}`);
    expect(identity).toContain("(EI)");
  });

  it("carries the business-customer terms in French and English", () => {
    const terms = INVOICE_TEMPLATE.mentions.professionalTerms;
    expect(terms?.fr).toMatch(/40 €/);
    expect(terms?.fr).toMatch(/trois fois le taux d'intérêt légal/);
    expect(terms?.fr).toMatch(/escompte/);
    expect(terms?.en).toMatch(/40 €/);
  });

  it("never prints the Unicode minus sign (Helvetica cannot draw it)", () => {
    const all = JSON.stringify(INVOICE_TEMPLATE.mentions);
    expect(all).not.toContain("−");
  });
});
