/**
 * Attendus de Coliving Barbusse pour les contrôles post-déploiement et la surveillance.
 *
 * Le moteur est dans `@sejour/socle/testing/deploy` ; ce fichier ne déclare que des **valeurs**,
 * et les **importe** du code du site chaque fois qu'elles y existent : un identifiant Beds24,
 * une politique ou un avis qui change ne laisse pas le test en retard.
 *
 * ⚠ Ce fichier est public (dépôt public) et les logs Actions aussi. Il ne contient aucun secret :
 * les secrets arrivent par l'environnement (`BEDS24_MONITOR_TOKEN`, `DEPLOY_VIEWER_PASSWORD`,
 * `VERCEL_AUTOMATION_BYPASS_SECRET`). Les motifs de `mustNeverAppear` sont importés, comparés
 * puis comptés — le moteur ne les imprime jamais, ni leur index.
 */
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { DeploySite } from "@sejour/socle/config/deploy-site";
import { DEFAULT_LOCALE, LOCALES } from "@sejour/socle/lib/locales";
import { BLOG_POSTS } from "@/lib/blog/posts";
import { PROPERTY_ID, ROOM_ID, availabilityPath } from "@/lib/beds24-property";
import { CANCELLATION_POLICY, PAYMENT_POLICY, PROPERTY_INFO } from "@/lib/property-info";
import { reviewsSummary } from "@/lib/reviews";
import { SITE_URL } from "@/lib/site";

/**
 * Cible = production ? Les previews n'ont pas les identifiants du matériel (Heatzy, Cozytouch),
 * retirés de l'environnement Preview le 2026-11-20 : leurs routes y répondent 500. Hors production,
 * le viewer y accepte donc 200 ou 500 ; le 401 anonyme et l'absence de champ interdit restent contrôlés.
 */
const IS_PRODUCTION =
  new URL(process.env.DEPLOY_BASE_URL || SITE_URL).origin === new URL(SITE_URL).origin;
const HARDWARE_VIEWER = IS_PRODUCTION ? [200] : [200, 500];

/**
 * Les crons, lus dans `app/api/cron/` au lieu d'être recopiés : une route ajoutée demain est
 * contrôlée (401 sans Bearer) dès son premier déploiement. Toutes appellent `verifyCronAuth`.
 */
const CRON_ROUTES = readdirSync(fileURLToPath(new URL("../../app/api/cron/", import.meta.url)), {
  withFileTypes: true,
})
  .filter((d) => d.isDirectory())
  .map((d) => `/api/cron/${d.name}`)
  .sort();

/**
 * Éditions de blog périmées (`supersededBy`) : hors du sitemap, en `noindex`. Depuis le socle
 * v3.10.1, un chemin exclu se compare par segments entiers : `blog/motogp-france-le-mans` ne
 * couvre plus `blog/motogp-france-le-mans-2027`, et toutes les éditions périmées sont déclarées.
 */
const SUPERSEDED = BLOG_POSTS.filter((p) => p.supersededBy).map((p) => `blog/${p.slug}`);

/** Formulations périmées (« 14 jours », acompte de 10 %), dans les cinq langues publiées. */
const STALE_POLICY_PHRASES = [
  "gratuite jusqu'à 14 jours",
  "acompte de 10",
  "free cancellation up to 14 days",
  "10% deposit",
  "10 % deposit",
  "stornierung bis 14 tage",
  "10 % anzahlung",
  "10% anzahlung",
  "gratuita hasta 14 días",
  "depósito del 10",
  "gratuita fino a 14 giorni",
  "acconto del 10",
];

const thisYear = () => Number(new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Paris" }).slice(0, 4));

const site = {
  name: "Coliving Barbusse",
  canonicalUrl: SITE_URL,
  apexUrl: SITE_URL.replace("://www.", "://"),
  // L'hôte testé (production ou preview Vercel) est toujours admis par le moteur. Aucun autre
  // hôte ne reçoit de secret : pas de `*.vercel.app`, qui ouvrirait les previews d'autrui.
  allowedHosts: [],

  locales: LOCALES,
  defaultLocale: DEFAULT_LOCALE,
  /**
   * Pages publiques passées au crible des fuites. **Pas `/guide-arrivee`** : il publie le
   * Wi-Fi en clair, par décision de l'exploitant (2026-11-07), et le mot de passe figure
   * justement dans `mustNeverAppear` pour qu'il ne se répande nulle part ailleurs.
   */
  keyPages: ["", "/chambres", "/seminaires", "/blog"],
  // Seule l'adresse du site est publiée (`contact@coliving-barbusse.fr`) : aucun domaine en plus.
  allowedEmailDomains: [],
  bookingAnchor: "disponibilite",

  availability: {
    path: availabilityPath,
    datesKey: "dates",
    minStayKey: "minStay",
    // Pas de `closedArrivalKey` ni `closedDepartureKey` : aucune rotation d'arrivée ici.
  },

  beds24: { propertyId: PROPERTY_ID, roomId: ROOM_ID },

  /**
   * Fêtes de fin d'année : 3 nuits minimum, annoncé dans `llms.txt` et appliqué dans Beds24
   * (Beyond). La valeur n'existe que dans Beds24 ; c'est elle qu'on vérifie.
   */
  minStayChecks: [
    { label: "Noël", date: (y) => `${y}-12-24`, minNights: 3 },
    { label: "Nouvel An", date: (y) => `${y}-12-31`, minNights: 3 },
  ],

  robots: { mustDisallow: ["/dashboard/", "/api/dashboard/"] },

  // `chambres` : hors sitemap depuis le 2026-12-01, canonique vers l'accueil de la langue (pas de
  // noindex : la page reste servie et indexable par son canonique), d'où `excludedPathsNoCheck`.
  sitemap: { excludedPaths: ["guide-arrivee", ...SUPERSEDED], excludedPathsNoCheck: ["chambres"] },

  /** Les redirections du proxy (`proxy.ts`), une par forme. */
  legacyRedirects: [
    ...LOCALES.map((l) => ({ from: `/${l}/reservation`, to: `/${l}` })),
    { from: "/reservation", to: "/fr" },
    { from: "/blog", to: "/fr/blog" },
    { from: "/chambres", to: "/fr/chambres" },
    { from: "/seminaires", to: "/fr/seminaires" },
    { from: "/conditions", to: "/fr/conditions" },
    { from: "/guide-arrivee", to: "/fr/guide-arrivee" },
    { from: "/tarifs", to: "/fr/tarifs" },
    { from: "/mentions-legales", to: "/fr/mentions-legales" },
  ],

  reviews: reviewsSummary(),

  llms: {
    path: "/llms.txt",
    requiredPaths: [...LOCALES.map((l) => `/${l}`), "/fr/chambres"],
    facts: [
      { label: "arrivée", value: PROPERTY_INFO.checkIn.fr },
      { label: "départ", value: PROPERTY_INFO.checkOut.fr },
      { label: "adresse", value: PROPERTY_INFO.address.street },
      { label: "chambres", value: `${PROPERTY_INFO.bedrooms} chambres` },
      { label: "capacité", value: `${PROPERTY_INFO.maxGuests} personnes` },
      { label: "téléphone", value: PROPERTY_INFO.contact.phone },
    ],
  },

  forbiddenPhrases: STALE_POLICY_PHRASES,
  mustNeverAppear: [
    // Le code de serrure Beds24 (`infoItems`) : 37 d'entre eux ont déjà fui une fois.
    "NUKI_PIN",
    // Nom de champ Beds24 : sa présence dans une page publique trahit un objet brut sérialisé.
    /\bbookid\b/,
    // La charge du QR Wi-Fi ne doit jamais apparaître dans une page publique scannée (motif sans secret).
    /WIFI:T:/,
    // Le mot de passe lui-même n'est contrôlé qu'en local : le workflow du socle
    // (`deploy-checks.yml`) ne transmet pas ce secret à la CI.
    ...(process.env.WIFI_PASSWORD ? [process.env.WIFI_PASSWORD] : []),
  ],

  cancellation: CANCELLATION_POLICY,
  payment: PAYMENT_POLICY,

  security: {
    loginPath: "/api/auth/login",
    loginBody: (password) => ({ password }),
    dashboardLoginPage: "/dashboard/login",
    /**
     * La matrice des portes, reprise de `scripts/protocole/portes.mjs` du socle. Des lectures, et
     * des POST qui ne sont envoyés qu'à un rôle refusé (anonyme, viewer sur une route admin) : la
     * garde répond avant toute lecture du corps, rien ne bouge chez Heatzy ni Cozytouch.
     * `*\/control` n'est jamais appelé (le viewer y a droit). `invoices/generate` reçoit
     * un corps vide : la garde répond avant toute validation, le compteur n'est jamais atteint.
     */
    doors: [
      { path: "/dashboard", anonymous: [307], viewer: [307] },
      { path: `/api/dashboard/stats?period=currentYear`, anonymous: [401], viewer: [403] },
      { path: `/api/dashboard/fiscal?year=${thisYear()}&projected=false`, anonymous: [401], viewer: [403] },
      { path: `/api/dashboard/taxe-sejour?year=${thisYear()}`, anonymous: [401], viewer: [403] },
      // Messagerie voyageur (2026-11-08) : admin seulement, prénoms et aperçus de messages.
      { path: "/api/dashboard/messages", anonymous: [401], viewer: [403] },
      { path: "/api/dashboard/messages/apercu?bookingId=1&templateId=depart", anonymous: [401], viewer: [403] },
      { path: "/api/dashboard/messages/envoyer", method: "POST", anonymous: [401], viewer: [403] },
      { path: "/api/dashboard/invoices/prefill?bookingId=1", anonymous: [401], viewer: [403] },
      { path: "/api/dashboard/invoices/generate", method: "POST", anonymous: [401], viewer: [403] },
      { path: "/api/dashboard/invoices/stripe-payments", anonymous: [401], viewer: [403] },
      { path: "/api/dashboard/properties", anonymous: [401], viewer: [403] },
      { path: "/api/dashboard/pricing", anonymous: [401], viewer: [403] },
      // Pricing (2026-11-14) : historique, état de l'envoi et coupe-circuit, admin seulement. Le POST
      // du coupe-circuit est refusé par la garde avant toute lecture du corps : rien ne change.
      { path: "/api/dashboard/pricing/history?from=2027-01-04&to=2027-01-05", anonymous: [401], viewer: [403] },
      { path: "/api/dashboard/pricing/halt", anonymous: [401], viewer: [403] },
      { path: "/api/dashboard/pricing/halt", method: "POST", anonymous: [401], viewer: [403] },
      { path: "/dashboard/pricing", anonymous: [307], viewer: [307] },
      { path: "/api/dashboard/bookings/1/nuki-code", anonymous: [401], viewer: [403] },
      // Les portes ouvertes au viewer : projection sans montant, lecture seule.
      { path: `/api/dashboard/bookings?arrivalFrom=${thisYear() - 1}-01-01&arrivalTo=${thisYear() + 1}-06-30`, anonymous: [401], viewer: [200] },
      {
        path: `/api/dashboard/calendar?propertyId=${PROPERTY_ID}&from=${thisYear()}-01-01&to=${thisYear()}-01-08`,
        anonymous: [401],
        viewer: [200],
      },
      { path: "/api/dashboard/heating", anonymous: [401], viewer: HARDWARE_VIEWER },
      { path: "/api/dashboard/heating/lock", anonymous: [401], viewer: [200] },
      // Chauffage (2026-11-20) : le viewer pilote zones et radiateurs (`heating/control`, non
      // appelé ici), mais les réglages d'installation sont admin seulement. Chaque POST est
      // refusé par la garde avant toute lecture du corps : rien ne bouge chez Heatzy.
      { path: "/api/dashboard/heating/lock", method: "POST", anonymous: [401], viewer: [403] },
      { path: "/api/dashboard/heating/pilot-lock", method: "POST", anonymous: [401], viewer: [403] },
      { path: "/api/dashboard/heating/override", method: "POST", anonymous: [401], viewer: [403] },
      { path: "/api/dashboard/heating/setpoint-boost", method: "POST", anonymous: [401], viewer: [403] },
      { path: "/api/dashboard/heating/summer-mode", method: "POST", anonymous: [401], viewer: [403] },
      { path: "/api/dashboard/heating/add-device", method: "POST", anonymous: [401], viewer: [403] },
      { path: "/api/dashboard/heating/scan", anonymous: [401], viewer: [403] },
      { path: "/api/dashboard/water-heater", anonymous: [401], viewer: HARDWARE_VIEWER },
      // Ouverte au viewer en lecture (GET) le 2026-11-07 (`proxy.ts`). Règle : toute route dont
      // la garde accepte le viewer doit aussi être dans `allowedPaths` — cette porte le vérifie.
      { path: "/api/dashboard/event-links", anonymous: [401], viewer: [200] },
      // Horaires convenus (2026-11-16) : lecture ouverte au viewer (identifiant et heures seulement),
      // écriture admin seulement. Le POST est refusé par la garde avant toute lecture du corps.
      { path: "/api/dashboard/stay-status", anonymous: [401], viewer: [200] },
      { path: "/api/dashboard/bookings/1/stay-hours", method: "POST", anonymous: [401], viewer: [403] },
      // Liens de paiement Stripe (2026-12-23) : admin seulement, lecture comprise.
      { path: "/api/dashboard/bookings/1/payment-links", anonymous: [401], viewer: [403] },
    ],
    cronRoutes: CRON_ROUTES,
    webhooks: [
      { path: "/api/webhooks/beds24", secretHeader: "x-webhook-secret" },
      // Mesure du Shelly du tableau (délestage, lot 1.B) : 401 sans secret, previews comprises.
      { path: "/api/power/reading", secretHeader: "x-power-secret" },
    ],
    /**
     * Champs que le viewer ne doit jamais recevoir (liste de `scripts/protocole/fuite.mjs`).
     *
     * `channel` et `referer` restent **hors liste pour l'instant** : le DTO du socle
     * (`toBookingListItem`) les sert encore au rôle restreint, si bien que les déclarer ferait
     * échouer le contrôle chaque jour sur un écart connu. Le calendrier les masque à l'écran ;
     * la projection doit les retirer côté socle avant qu'on les ajoute ici.
     */
    viewerForbiddenFields: [
      "price",
      "email",
      "mobile",
      "phone",
      "country",
      "infoItems",
      "invoiceItems",
      "stripeToken",
      "commission",
      "deposit",
      "address",
      "gross",
      "net",
      // "channel",
      // "referer",
    ],
  },

  /**
   * Heartbeat des crons (Redis) : la liste est `EXPECTED_CRONS` (`lib/heartbeat.ts`, 17 crons
   * depuis le 30/11/2026 : `camera-watch` et `cleaning-watch` en pause, `PAUSED_CRONS` ; liste
   * depuis le 2026-11-16 ; un test vérifie qu'aucune route de `app/api/cron` n'y échappe sans
   * exemption motivée). La surveillance ne lit que le statut et le compte : 200 ou 503. Un cron
   * qui n'a encore jamais battu a un délai de grâce égal à sa tolérance (`overdueWithGrace`) :
   * l'ajout d'un cron ne met pas la surveillance au rouge le jour du déploiement. Appeler la
   * route réévalue aussi l'alerte ntfy `barbusse:alert:heartbeat`.
   */
  // `warning` (socle v3.21.0) : la route envoie elle-même l'alerte `[Crons]` qui nomme les tâches
  // en retard ; la surveillance ne la double plus. Une route illisible reste bloquante
  // (`heartbeat.reachable`).
  heartbeat: { path: "/api/health/heartbeat", severity: "warning" },
} satisfies DeploySite;

export default site;
