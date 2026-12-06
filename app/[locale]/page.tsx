import type { Metadata } from "next";
import {
  alternatesFor,
  HOME_DESCRIPTIONS,
  HOME_TITLES,
  homePath,
  pageOpenGraph,
  pageTwitter,
} from "@/lib/seo";
import { SITE_URL } from "@/lib/site";
import { PROPERTY_INFO } from "@/lib/property-info";
import { STANDARD_HOURS } from "@/lib/stay-hours-rules";
import { aggregateRatingJsonLd } from "@/lib/reviews";
import { isLocale, type Locale } from "@/lib/i18n";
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
  const JSONLD_DESC: Record<string, string> = {
    fr: "Maison de 215 m² avec 9 chambres doubles et salles de douche privatives au Mans. Proche Circuit Bugatti et Gare TGV.",
    en: "215 m² house with 9 twin bedrooms and en-suite shower rooms in Le Mans. Near Bugatti Circuit and TGV station.",
    it: "Casa di 215 m² con 9 camere matrimoniali e bagni privati con doccia a Le Mans. Vicino al Circuito Bugatti e alla stazione TGV.",
    de: "215 m² großes Haus mit 9 Doppelzimmern und eigenen Duschbädern in Le Mans. In der Nähe der Bugatti-Rennstrecke und des TGV-Bahnhofs.",
    es: "Casa de 215 m² con 9 habitaciones dobles y baños privados con ducha en Le Mans. Cerca del Circuito Bugatti y la estación TGV.",
  };
  /*
   * Équipements déclarés : chacun figure dans `public/llms.txt` (source des faits sur la
   * maison). Les six derniers datent du 2026-12-06 : ce qui distingue la maison pour un
   * groupe (une salle de douche par chambre, jardin clos, grande tablée, arrivée autonome…).
   */
  const AMENITY: Record<
    string,
    {
      parking: string;
      gym: string;
      zen: string;
      shower: string;
      garden: string;
      table: string;
      kitchen: string;
      laundry: string;
      selfCheckIn: string;
    }
  > = {
    fr: {
      parking: "Stationnement gratuit dans la rue",
      gym: "Salle de sport",
      zen: "Espace zen",
      shower: "Salle de douche privative dans chaque chambre",
      garden: "Jardin clos plein sud",
      table: "Table de 16 places (20 avec la véranda)",
      kitchen: "Cuisine équipée, électroménager en double",
      laundry: "Lave-linge et sèche-linge",
      selfCheckIn: "Arrivée autonome (serrure connectée)",
    },
    en: {
      parking: "Free street parking",
      gym: "Gym",
      zen: "Zen space",
      shower: "Private shower room in every bedroom",
      garden: "South-facing enclosed garden",
      table: "Table for 16 (20 with the veranda)",
      kitchen: "Fully equipped kitchen, double appliances",
      laundry: "Washer and dryer",
      selfCheckIn: "Self check-in (smart lock)",
    },
    it: {
      parking: "Parcheggio gratuito in strada",
      gym: "Palestra",
      zen: "Spazio zen",
      shower: "Bagno privato con doccia in ogni camera",
      garden: "Giardino recintato esposto a sud",
      table: "Tavolo da 16 posti (20 con la veranda)",
      kitchen: "Cucina attrezzata, elettrodomestici doppi",
      laundry: "Lavatrice e asciugatrice",
      selfCheckIn: "Arrivo autonomo (serratura connessa)",
    },
    de: {
      parking: "Kostenloses Parken auf der Straße",
      gym: "Fitnessraum",
      zen: "Zen-Bereich",
      shower: "Eigenes Duschbad in jedem Zimmer",
      garden: "Eingezäunter Südgarten",
      table: "Tisch für 16 Personen (20 mit der Veranda)",
      kitchen: "Voll ausgestattete Küche, Geräte doppelt",
      laundry: "Waschmaschine und Trockner",
      selfCheckIn: "Selbstständige Ankunft (smartes Schloss)",
    },
    es: {
      parking: "Aparcamiento gratuito en la calle",
      gym: "Gimnasio",
      zen: "Espacio zen",
      shower: "Baño privado con ducha en cada habitación",
      garden: "Jardín cerrado orientado al sur",
      table: "Mesa para 16 (20 con la veranda)",
      kitchen: "Cocina equipada, electrodomésticos dobles",
      laundry: "Lavadora y secadora",
      selfCheckIn: "Llegada autónoma (cerradura conectada)",
    },
  };
  const amenity = AMENITY[locale] ?? AMENITY.fr;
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
     * reste celui de la page). Distinct du `…/seminaires#lodging`, qui décrit l'usage séminaire.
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
      `${SITE_URL}/images/house/3-maison-AI.jpg`,
      `${SITE_URL}/images/house/cuisine-table-16-places.jpg`,
      `${SITE_URL}/images/rooms/chambre-7/1-Chambre7.jpg`,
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
    numberOfRooms: PROPERTY_INFO.bedrooms,
    numberOfBathroomsTotal: PROPERTY_INFO.showerRooms,
    telephone: PROPERTY_INFO.contact.phone,
    // Heures annoncées par le site et `llms.txt` (« à partir de 17h », « avant 11h »).
    checkinTime: hour(STANDARD_HOURS.arrival),
    checkoutTime: hour(STANDARD_HOURS.departure),
    // « Animaux non autorisés, ni dans la maison ni dans le jardin » (`llms.txt`, règlement).
    petsAllowed: false,
    amenityFeature: [
      { "@type": "LocationFeatureSpecification", name: "Wi-Fi", value: true },
      { "@type": "LocationFeatureSpecification", name: amenity.parking, value: true },
      { "@type": "LocationFeatureSpecification", name: amenity.gym, value: true },
      { "@type": "LocationFeatureSpecification", name: amenity.zen, value: true },
      { "@type": "LocationFeatureSpecification", name: amenity.shower, value: true },
      { "@type": "LocationFeatureSpecification", name: amenity.garden, value: true },
      { "@type": "LocationFeatureSpecification", name: amenity.table, value: true },
      { "@type": "LocationFeatureSpecification", name: amenity.kitchen, value: true },
      { "@type": "LocationFeatureSpecification", name: amenity.laundry, value: true },
      { "@type": "LocationFeatureSpecification", name: amenity.selfCheckIn, value: true },
    ],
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
      <PropertyHeader />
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
