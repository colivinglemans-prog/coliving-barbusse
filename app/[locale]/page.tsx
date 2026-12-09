import type { Metadata } from "next";
import {
  alternatesFor,
  HOME_DESCRIPTIONS,
  HOME_TITLES,
  homePath,
  pageOpenGraph,
  pageTwitter,
  pricesPath,
} from "@/lib/seo";
import { SITE_URL } from "@/lib/site";
import { PROPERTY_INFO } from "@/lib/property-info";
import { STANDARD_HOURS } from "@/lib/stay-hours-rules";
import { aggregateRatingJsonLd } from "@/lib/reviews";
import { getHomeWeekendFrom } from "@/lib/tarifs";
import { isLocale, LOCALE_META, type Locale } from "@/lib/i18n";
import { pricesContent } from "./tarifs/content";
import PhotoGallery from "@/components/public/PhotoGallery";
import PropertyHeader from "@/components/public/PropertyHeader";
import Highlights from "@/components/public/Highlights";
import Description from "@/components/public/Description";
import SleepingArrangement from "@/components/public/SleepingArrangement";
import CommonSpaces from "@/components/public/CommonSpaces";
import Garden from "@/components/public/Garden";
import Amenities from "@/components/public/Amenities";
import ReservationCalendar from "@/components/public/ReservationCalendar";
import LocationSection from "@/components/public/LocationSection";
import HostSection from "@/components/public/HostSection";
import AirbnbReviews from "@/components/public/AirbnbReviews";
import BlogSection from "@/components/public/BlogSection";
import HouseRules from "@/components/public/HouseRules";


/** Régénérée chaque jour : la section blog met en avant les prochains événements (date du jour). */
export const revalidate = 86400;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  // Un segment qui n'est pas une langue servie n'a pas de métadonnées : le layout rend un
  // 404 juste après. Sans ce garde-fou, `openGraphLocales` lit `LOCALE_META["zz"]` et
  // `/zz` répond 500 au lieu de 404 — `generateMetadata` s'exécute avant le `notFound`.
  if (!isLocale(locale)) return {};
  const title = HOME_TITLES[locale];
  const description = HOME_DESCRIPTIONS[locale];

  return {
    title,
    description,
    openGraph: pageOpenGraph(locale, { title, description, url: `${SITE_URL}${homePath(locale)}` }),
    twitter: pageTwitter({ title, description }),
    alternates: alternatesFor(locale, homePath),
  };
}

export default async function Home({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  // Prix d'appel en tête de page : la phrase de `/tarifs`, sans montant si la grille n'est pas sûre.
  const lang: Locale = isLocale(locale) ? locale : "fr";
  const weekendFrom = await getHomeWeekendFrom();
  const from =
    weekendFrom === null
      ? null
      : new Intl.NumberFormat(LOCALE_META[lang].bcp47, { style: "currency", currency: "EUR" }).format(weekendFrom);
  const priceLead = { text: pricesContent(lang).lead(from), href: pricesPath(lang) };
  const JSONLD_DESC: Record<string, string> = {
    fr: "Maison de 215 m² avec 9 chambres doubles et salles de douche privatives au Mans. Proche Circuit Bugatti et Gare TGV.",
    // « double bedrooms » : un lit double par chambre (« twin » voudrait dire deux lits simples).
    en: "215 m² house with 9 double bedrooms and en-suite shower rooms in Le Mans. Near Bugatti Circuit and TGV station.",
    it: "Casa di 215 m² con 9 camere matrimoniali e bagni privati con doccia a Le Mans. Vicino al Circuito Bugatti e alla stazione TGV.",
    de: "215 m² großes Haus mit 9 Doppelzimmern und eigenen Duschbädern in Le Mans. In der Nähe der Bugatti-Rennstrecke und des TGV-Bahnhofs.",
    es: "Casa de 215 m² con 9 habitaciones dobles y baños privados con ducha en Le Mans. Cerca del Circuito Bugatti y la estación TGV.",
  };
  /*
   * Équipements déclarés : chacun figure dans `public/llms.txt` (source des faits sur la
   * maison). **En anglais, identiques dans les cinq langues** : le bloc décrit une seule entité
   * (`@id` commun), et des libellés traduits lui donnaient cinq jeux d'équipements une fois
   * fusionnée (relecture du 2026-12-06). Même règle qu'Albiez et que le bloc des séminaires.
   */
  const AMENITIES = [
    "Wi-Fi",
    "Free street parking",
    "Gym",
    "Zen room",
    "Private shower room in every bedroom",
    "South-facing enclosed garden",
    "Table for 16 (20 with the veranda)",
    "Fully equipped kitchen, double appliances",
    "Washer and dryer",
    "Self check-in (smart lock)",
  ];
  // Format `HH:MM:SS` de schema.org, comme Albiez.
  const hour = (h: number) => `${String(h).padStart(2, "0")}:00:00`;
  const jsonLd = {
    "@context": "https://schema.org",
    /*
     * Deux types pour une seule entité, comme Albiez : `House` décrit le **lieu** (surface,
     * capacité), `LodgingBusiness` l'**activité** de location. Le second porte la note : Google
     * n'accepte `aggregateRating` que sur une liste fermée de types, dont `LocalBusiness` et
     * ses sous-types ; `House` seul n'en fait pas partie. Ne pas retirer l'un sans l'autre.
     */
    "@type": ["House", "LodgingBusiness"],
    /*
     * Une seule entité pour les cinq langues : le même `@id` sur `/fr`, `/en`… (le `url`, lui,
     * reste celui de la page). Le bloc des séminaires reprend ce même `@id` et n'y ajoute que
     * l'usage séminaire (capacité de réunion, équipements de travail).
     */
    "@id": `${SITE_URL}/#lodging`,
    name: "Coliving Barbusse",
    // Lien vers la fiche Google Business Profile de l'hôte, qui porte le même nom : c'est ce
    // qui relie le site à la fiche (pas d'`alternateName`, les noms sont identiques).
    hasMap: PROPERTY_INFO.googleMaps.shortlink,
    // Les annonces de la même maison sur les plateformes.
    sameAs: [PROPERTY_INFO.listings.airbnb, PROPERTY_INFO.listings.booking],
    // Gamme de prix choisie par l'hôte (2026-12-06) : un symbole, jamais obsolète quand la
    // grille bouge, plutôt qu'une fourchette chiffrée.
    priceRange: "€€€",
    // Langues de l'hôte, affichées dans la section de l'hôte (« Français, English »).
    knowsLanguage: ["fr", "en"],
    description: JSONLD_DESC[locale] ?? JSONLD_DESC.fr,
    url: `${SITE_URL}/${locale}`,
    // Plusieurs photos, comme le recommande Google : la maison d'abord (photo historique du
    // bloc), puis la tablée, une chambre avec sa salle de douche et le jardin.
    image: [
      `${SITE_URL}/images/house/3-maison.jpg`,
      `${SITE_URL}/images/house/cuisine-table-16-places.jpg`,
      `${SITE_URL}/images/rooms/chambre-7/01-chambre-7.jpg`,
      `${SITE_URL}/images/garden/20260528_183440.jpg`,
    ],
    floorSize: { "@type": "QuantitativeValue", value: PROPERTY_INFO.areaM2, unitCode: "MTK" },
    occupancy: {
      "@type": "QuantitativeValue",
      maxValue: PROPERTY_INFO.maxGuests,
      unitText: "person",
    },
    address: {
      "@type": "PostalAddress",
      streetAddress: PROPERTY_INFO.address.street,
      addressLocality: PROPERTY_INFO.address.city,
      postalCode: PROPERTY_INFO.address.postalCode,
      addressCountry: "FR",
    },
    geo: {
      "@type": "GeoCoordinates",
      latitude: PROPERTY_INFO.geo.latitude,
      longitude: PROPERTY_INFO.geo.longitude,
    },
    // Sur un `House`, `numberOfRooms` compte toutes les pièces (hors salles de bains) ; les
    // chambres ont leur propre propriété.
    numberOfRooms: PROPERTY_INFO.rooms,
    numberOfBedrooms: PROPERTY_INFO.bedrooms,
    numberOfBathroomsTotal: PROPERTY_INFO.showerRooms,
    telephone: PROPERTY_INFO.contact.phone,
    // Heures annoncées par le site et `llms.txt` (« à partir de 17h », « avant 11h »).
    checkinTime: hour(STANDARD_HOURS.arrival),
    checkoutTime: hour(STANDARD_HOURS.departure),
    // « Animaux non autorisés, ni dans la maison ni dans le jardin » (`llms.txt`, règlement).
    petsAllowed: false,
    amenityFeature: AMENITIES.map((name) => ({
      "@type": "LocationFeatureSpecification",
      name,
      value: true,
    })),
    // 30 avis : exactement ceux que la page affiche (`data/reviews.json`, section d'avis).
    // Pas d'`inLanguage` : la propriété ne s'applique pas à un `LodgingBusiness`.
    aggregateRating: aggregateRatingJsonLd(),
  };

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <PhotoGallery />
      <PropertyHeader priceLead={priceLead} />
      <Highlights />
      <Description />
      <SleepingArrangement />
      <CommonSpaces />
      <Garden />
      <Amenities />
      <ReservationCalendar />
      <LocationSection />
      <HostSection />
      <AirbnbReviews />
      <BlogSection locale={locale as Locale} />
      <HouseRules />
    </>
  );
}
