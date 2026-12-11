import type { InvoiceTemplateConfig } from "@sejour/socle/lib/invoice-config";
import { LEGAL_ENTITY } from "./legal";

/**
 * Ce que ce site imprime sur ses factures.
 *
 * Le mécanisme — lecture des variables `INVOICE_*`, gabarit React-PDF, numérotation — vit
 * dans `@sejour/socle/lib/invoice-config`, `.../invoice-pdf` et `.../invoice-number`. Ne
 * restent ici que les **valeurs** : l'identité visuelle et les mentions légales.
 *
 * ⚠️ **La mention de TVA est celle du régime, pas celle du site.** L'article 293 B du CGI
 * dispense de TVA l'entreprise individuelle sous les seuils de la franchise en base, ce qui
 * est le cas de cette activité de location meublée non professionnelle. Une autre entité,
 * une autre mention : elle est donc obligatoire dans `InvoiceMentions`, sans valeur par
 * défaut, pour qu'aucune facture ne parte avec la mention d'un régime qui n'est pas le sien.
 *
 * L'émetteur — raison sociale, adresse, IBAN — reste dans l'environnement : ce dépôt est
 * public.
 */
export const INVOICE_TEMPLATE: InvoiceTemplateConfig = {
  branding: {
    name: "COLIVING BARBUSSE",
    tagline: "Location saisonnière — Le Mans",
    accentColor: "#e11d48",
    logo: {
      viewBox: "0 0 32 32",
      size: 40,
      background: "#FF385C",
      radius: 6,
      path: "M16 6L5 15h3v10h6v-7h4v7h6V15h3L16 6z",
      pathColor: "#fff",
    },
  },
  mentions: {
    documentSubject: "Facture Coliving Barbusse",
    subject: "Location saisonnière meublée — Coliving Barbusse, Le Mans",
    vatNotice:
      "TVA non applicable, art. 293B du CGI (location meublée non professionnelle).",
    footerPrefix: "Coliving Barbusse",
    // SIREN et « EI » obligatoires (art. 242 nonies A ann. II CGI, R.526-27 C. com.) : absents
    // des factures jusqu'au 11/12/2026 (audit). Une seule source, celle des mentions légales.
    legalIdentity: `${LEGAL_ENTITY.legalForm.fr} — SIREN ${LEGAL_ENTITY.siren}`,
    // Client professionnel (club, entreprise, école) : art. L.441-9, L.441-10 et D.441-5 du
    // code de commerce. Taux des pénalités choisi par l'hôte le 11/12/2026 : 3 fois le taux
    // d'intérêt légal, le minimum légal.
    professionalTerms: {
      fr:
        "Client professionnel : pas d'escompte pour paiement anticipé. Tout retard de paiement " +
        "entraîne des pénalités au taux de trois fois le taux d'intérêt légal et une indemnité " +
        "forfaitaire de 40 € pour frais de recouvrement (art. L.441-10 et D.441-5 du code de commerce).",
      en:
        "Business customer: no discount for early payment. Late payment incurs penalties at " +
        "three times the French legal interest rate and a fixed recovery fee of 40 € " +
        "(Articles L.441-10 and D.441-5 of the French Commercial Code).",
    },
    // Traduction imprimée sous le français sur une facture bilingue (client hors de France).
    // Relue par le percepteur le 01/12/2026 : la mention fiscale est traduite telle quelle, la
    // question « 293 B ou 261 D 4° » restant ouverte chez le comptable.
    en: {
      subject: "Furnished holiday rental — Coliving Barbusse, Le Mans",
      vatNotice:
        "VAT not applicable, Article 293B of the French General Tax Code (CGI) (non-professional furnished rental).",
    },
  },
};

/**
 * Identifiant de l'entité dans la clé du compteur Upstash.
 *
 * Il n'apparaît **jamais** sur la facture : le numéro imprimé reste `AAAA-NNN`. Il ne sert
 * qu'à empêcher deux entités branchées sur le même Upstash de se partager une série — voir
 * l'en-tête de `@sejour/socle/lib/invoice-number`.
 */
export const INVOICE_COUNTER_PREFIX = "barbusse";

export {
  getInvoiceConfig,
  InvoiceConfigError,
  type InvoiceIssuerConfig,
  type InvoiceTemplateConfig,
} from "@sejour/socle/lib/invoice-config";
