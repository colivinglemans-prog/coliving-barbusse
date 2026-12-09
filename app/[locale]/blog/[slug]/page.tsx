import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { BLOG_POSTS, getPostBySlug, getLocalizedPost, metaDescriptionOf } from "@/lib/blog/posts";
import { LE_MANS_EVENTS } from "@/lib/events";
import { eventJsonLd, findEventByKey } from "@sejour/socle/lib/events";
import { isPastEvent, todayInParis } from "@/lib/blog/journey";
import EventBookingCTA from "@/components/public/EventBookingCTA";
import FamilyDates from "@/components/public/FamilyDates";
import EventDates from "@/components/public/EventDates";
import { alternatesFor, articleJsonLd, blogPostPath, openGraphLocales } from "@/lib/seo";
import { SITE_URL } from "@/lib/site";
import { isLocale } from "@/lib/i18n";
import type { Locale } from "@/lib/i18n";

/**
 * Le contenu de chaque article, chargé à la demande.
 *
 * Les imports sont **paresseux**, et c'est tout l'objet de cette table : ce fichier en
 * portait cent en tête — vingt articles fois cinq langues — pour n'en rendre qu'un seul.
 * Le bundler ne peut pas deviner lequel, donc les cent partaient dans le graphe de la page.
 *
 * Les chemins restent des **littéraux**. Une expression `content/${locale}/${slug}` ferait
 * perdre au bundler son analyse statique : il ne saurait plus quels modules produire. C'est
 * la seule raison de la longueur de cette table, et il ne faut pas chercher à l'abréger.
 */
type ContentLoader = () => Promise<{ default: React.ComponentType }>;

const CONTENT: Record<string, Record<Locale, ContentLoader>> = {
  "24-heures-camions-le-mans-2027": {
    fr: () => import("@/lib/blog/content/fr/24-heures-camions-le-mans-2027"),
    en: () => import("@/lib/blog/content/en/24-heures-camions-le-mans-2027"),
    it: () => import("@/lib/blog/content/it/24-heures-camions-le-mans-2027"),
    de: () => import("@/lib/blog/content/de/24-heures-camions-le-mans-2027"),
    es: () => import("@/lib/blog/content/es/24-heures-camions-le-mans-2027"),
  },
  "porsche-sprint-challenge-le-mans-2027": {
    fr: () => import("@/lib/blog/content/fr/porsche-sprint-challenge-le-mans-2027"),
    en: () => import("@/lib/blog/content/en/porsche-sprint-challenge-le-mans-2027"),
    it: () => import("@/lib/blog/content/it/porsche-sprint-challenge-le-mans-2027"),
    de: () => import("@/lib/blog/content/de/porsche-sprint-challenge-le-mans-2027"),
    es: () => import("@/lib/blog/content/es/porsche-sprint-challenge-le-mans-2027"),
  },
  "24-heures-rollers-le-mans-2027": {
    fr: () => import("@/lib/blog/content/fr/24-heures-rollers-le-mans-2027"),
    en: () => import("@/lib/blog/content/en/24-heures-rollers-le-mans-2027"),
    it: () => import("@/lib/blog/content/it/24-heures-rollers-le-mans-2027"),
    de: () => import("@/lib/blog/content/de/24-heures-rollers-le-mans-2027"),
    es: () => import("@/lib/blog/content/es/24-heures-rollers-le-mans-2027"),
  },
  "karting-le-mans-2027": {
    fr: () => import("@/lib/blog/content/fr/karting-le-mans-2027"),
    en: () => import("@/lib/blog/content/en/karting-le-mans-2027"),
    it: () => import("@/lib/blog/content/it/karting-le-mans-2027"),
    de: () => import("@/lib/blog/content/de/karting-le-mans-2027"),
    es: () => import("@/lib/blog/content/es/karting-le-mans-2027"),
  },
  "23h60-le-mans-2027": {
    fr: () => import("@/lib/blog/content/fr/23h60-le-mans-2027"),
    en: () => import("@/lib/blog/content/en/23h60-le-mans-2027"),
    it: () => import("@/lib/blog/content/it/23h60-le-mans-2027"),
    de: () => import("@/lib/blog/content/de/23h60-le-mans-2027"),
    es: () => import("@/lib/blog/content/es/23h60-le-mans-2027"),
  },
  "superbike-le-mans-2027": {
    fr: () => import("@/lib/blog/content/fr/superbike-le-mans-2027"),
    en: () => import("@/lib/blog/content/en/superbike-le-mans-2027"),
    it: () => import("@/lib/blog/content/it/superbike-le-mans-2027"),
    de: () => import("@/lib/blog/content/de/superbike-le-mans-2027"),
    es: () => import("@/lib/blog/content/es/superbike-le-mans-2027"),
  },
  "trophee-tourisme-endurance-le-mans-2027": {
    fr: () => import("@/lib/blog/content/fr/trophee-tourisme-endurance-le-mans-2027"),
    en: () => import("@/lib/blog/content/en/trophee-tourisme-endurance-le-mans-2027"),
    it: () => import("@/lib/blog/content/it/trophee-tourisme-endurance-le-mans-2027"),
    de: () => import("@/lib/blog/content/de/trophee-tourisme-endurance-le-mans-2027"),
    es: () => import("@/lib/blog/content/es/trophee-tourisme-endurance-le-mans-2027"),
  },
  "preparation-physique-karting-le-mans": {
    fr: () => import("@/lib/blog/content/fr/preparation-physique-karting-le-mans"),
    en: () => import("@/lib/blog/content/en/preparation-physique-karting-le-mans"),
    it: () => import("@/lib/blog/content/it/preparation-physique-karting-le-mans"),
    de: () => import("@/lib/blog/content/de/preparation-physique-karting-le-mans"),
    es: () => import("@/lib/blog/content/es/preparation-physique-karting-le-mans"),
  },
  "preparation-physique-handball-le-mans": {
    fr: () => import("@/lib/blog/content/fr/preparation-physique-handball-le-mans"),
    en: () => import("@/lib/blog/content/en/preparation-physique-handball-le-mans"),
    it: () => import("@/lib/blog/content/it/preparation-physique-handball-le-mans"),
    de: () => import("@/lib/blog/content/de/preparation-physique-handball-le-mans"),
    es: () => import("@/lib/blog/content/es/preparation-physique-handball-le-mans"),
  },
  "preparation-physique-equitation-le-mans": {
    fr: () => import("@/lib/blog/content/fr/preparation-physique-equitation-le-mans"),
    en: () => import("@/lib/blog/content/en/preparation-physique-equitation-le-mans"),
    it: () => import("@/lib/blog/content/it/preparation-physique-equitation-le-mans"),
    de: () => import("@/lib/blog/content/de/preparation-physique-equitation-le-mans"),
    es: () => import("@/lib/blog/content/es/preparation-physique-equitation-le-mans"),
  },
  "preparation-physique-volley-ball-le-mans": {
    fr: () => import("@/lib/blog/content/fr/preparation-physique-volley-ball-le-mans"),
    en: () => import("@/lib/blog/content/en/preparation-physique-volley-ball-le-mans"),
    it: () => import("@/lib/blog/content/it/preparation-physique-volley-ball-le-mans"),
    de: () => import("@/lib/blog/content/de/preparation-physique-volley-ball-le-mans"),
    es: () => import("@/lib/blog/content/es/preparation-physique-volley-ball-le-mans"),
  },
  "preparation-physique-roller-le-mans": {
    fr: () => import("@/lib/blog/content/fr/preparation-physique-roller-le-mans"),
    en: () => import("@/lib/blog/content/en/preparation-physique-roller-le-mans"),
    it: () => import("@/lib/blog/content/it/preparation-physique-roller-le-mans"),
    de: () => import("@/lib/blog/content/de/preparation-physique-roller-le-mans"),
    es: () => import("@/lib/blog/content/es/preparation-physique-roller-le-mans"),
  },
  "preparation-physique-cyclisme-le-mans": {
    fr: () => import("@/lib/blog/content/fr/preparation-physique-cyclisme-le-mans"),
    en: () => import("@/lib/blog/content/en/preparation-physique-cyclisme-le-mans"),
    it: () => import("@/lib/blog/content/it/preparation-physique-cyclisme-le-mans"),
    de: () => import("@/lib/blog/content/de/preparation-physique-cyclisme-le-mans"),
    es: () => import("@/lib/blog/content/es/preparation-physique-cyclisme-le-mans"),
  },
  "recuperation-apres-effort-le-mans": {
    fr: () => import("@/lib/blog/content/fr/recuperation-apres-effort-le-mans"),
    en: () => import("@/lib/blog/content/en/recuperation-apres-effort-le-mans"),
    it: () => import("@/lib/blog/content/it/recuperation-apres-effort-le-mans"),
    de: () => import("@/lib/blog/content/de/recuperation-apres-effort-le-mans"),
    es: () => import("@/lib/blog/content/es/recuperation-apres-effort-le-mans"),
  },
  "preparation-physique-course-automobile-le-mans": {
    fr: () => import("@/lib/blog/content/fr/preparation-physique-course-automobile-le-mans"),
    en: () => import("@/lib/blog/content/en/preparation-physique-course-automobile-le-mans"),
    it: () => import("@/lib/blog/content/it/preparation-physique-course-automobile-le-mans"),
    de: () => import("@/lib/blog/content/de/preparation-physique-course-automobile-le-mans"),
    es: () => import("@/lib/blog/content/es/preparation-physique-course-automobile-le-mans"),
  },
  "entrainements-salle-de-sport-le-mans": {
    fr: () => import("@/lib/blog/content/fr/entrainements-salle-de-sport-le-mans"),
    en: () => import("@/lib/blog/content/en/entrainements-salle-de-sport-le-mans"),
    it: () => import("@/lib/blog/content/it/entrainements-salle-de-sport-le-mans"),
    de: () => import("@/lib/blog/content/de/entrainements-salle-de-sport-le-mans"),
    es: () => import("@/lib/blog/content/es/entrainements-salle-de-sport-le-mans"),
  },
  "salle-de-sport-privee-le-mans": {
    fr: () => import("@/lib/blog/content/fr/salle-de-sport-privee-le-mans"),
    en: () => import("@/lib/blog/content/en/salle-de-sport-privee-le-mans"),
    it: () => import("@/lib/blog/content/it/salle-de-sport-privee-le-mans"),
    de: () => import("@/lib/blog/content/de/salle-de-sport-privee-le-mans"),
    es: () => import("@/lib/blog/content/es/salle-de-sport-privee-le-mans"),
  },
  "preparation-physique-course-a-pied-le-mans": {
    fr: () => import("@/lib/blog/content/fr/preparation-physique-course-a-pied-le-mans"),
    en: () => import("@/lib/blog/content/en/preparation-physique-course-a-pied-le-mans"),
    it: () => import("@/lib/blog/content/it/preparation-physique-course-a-pied-le-mans"),
    de: () => import("@/lib/blog/content/de/preparation-physique-course-a-pied-le-mans"),
    es: () => import("@/lib/blog/content/es/preparation-physique-course-a-pied-le-mans"),
  },
  "cross-training-le-mans": {
    fr: () => import("@/lib/blog/content/fr/cross-training-le-mans"),
    en: () => import("@/lib/blog/content/en/cross-training-le-mans"),
    it: () => import("@/lib/blog/content/it/cross-training-le-mans"),
    de: () => import("@/lib/blog/content/de/cross-training-le-mans"),
    es: () => import("@/lib/blog/content/es/cross-training-le-mans"),
  },
  "decrassage-lendemain-de-soiree-le-mans": {
    fr: () => import("@/lib/blog/content/fr/decrassage-lendemain-de-soiree-le-mans"),
    en: () => import("@/lib/blog/content/en/decrassage-lendemain-de-soiree-le-mans"),
    it: () => import("@/lib/blog/content/it/decrassage-lendemain-de-soiree-le-mans"),
    de: () => import("@/lib/blog/content/de/decrassage-lendemain-de-soiree-le-mans"),
    es: () => import("@/lib/blog/content/es/decrassage-lendemain-de-soiree-le-mans"),
  },
  "concours-salons-le-mans": {
    fr: () => import("@/lib/blog/content/fr/concours-salons-le-mans"),
    en: () => import("@/lib/blog/content/en/concours-salons-le-mans"),
    it: () => import("@/lib/blog/content/it/concours-salons-le-mans"),
    de: () => import("@/lib/blog/content/de/concours-salons-le-mans"),
    es: () => import("@/lib/blog/content/es/concours-salons-le-mans"),
  },
  "fetes-fin-annee-le-mans": {
    fr: () => import("@/lib/blog/content/fr/fetes-fin-annee-le-mans"),
    en: () => import("@/lib/blog/content/en/fetes-fin-annee-le-mans"),
    it: () => import("@/lib/blog/content/it/fetes-fin-annee-le-mans"),
    de: () => import("@/lib/blog/content/de/fetes-fin-annee-le-mans"),
    es: () => import("@/lib/blog/content/es/fetes-fin-annee-le-mans"),
  },
  "24-heures-velo-le-mans-2027": {
    fr: () => import("@/lib/blog/content/fr/24-heures-velo-le-mans-2027"),
    en: () => import("@/lib/blog/content/en/24-heures-velo-le-mans-2027"),
    it: () => import("@/lib/blog/content/it/24-heures-velo-le-mans-2027"),
    de: () => import("@/lib/blog/content/de/24-heures-velo-le-mans-2027"),
    es: () => import("@/lib/blog/content/es/24-heures-velo-le-mans-2027"),
  },
  "concours-equestre-pole-europeen-du-cheval": {
    fr: () => import("@/lib/blog/content/fr/concours-equestre-pole-europeen-du-cheval"),
    en: () => import("@/lib/blog/content/en/concours-equestre-pole-europeen-du-cheval"),
    it: () => import("@/lib/blog/content/it/concours-equestre-pole-europeen-du-cheval"),
    de: () => import("@/lib/blog/content/de/concours-equestre-pole-europeen-du-cheval"),
    es: () => import("@/lib/blog/content/es/concours-equestre-pole-europeen-du-cheval"),
  },
  "equipe-de-nuit-le-mans": {
    fr: () => import("@/lib/blog/content/fr/equipe-de-nuit-le-mans"),
    en: () => import("@/lib/blog/content/en/equipe-de-nuit-le-mans"),
    it: () => import("@/lib/blog/content/it/equipe-de-nuit-le-mans"),
    de: () => import("@/lib/blog/content/de/equipe-de-nuit-le-mans"),
    es: () => import("@/lib/blog/content/es/equipe-de-nuit-le-mans"),
  },
  "exposants-ecuries-circuit-le-mans": {
    fr: () => import("@/lib/blog/content/fr/exposants-ecuries-circuit-le-mans"),
    en: () => import("@/lib/blog/content/en/exposants-ecuries-circuit-le-mans"),
    it: () => import("@/lib/blog/content/it/exposants-ecuries-circuit-le-mans"),
    de: () => import("@/lib/blog/content/de/exposants-ecuries-circuit-le-mans"),
    es: () => import("@/lib/blog/content/es/exposants-ecuries-circuit-le-mans"),
  },
  "equipe-sportive-le-mans": {
    fr: () => import("@/lib/blog/content/fr/equipe-sportive-le-mans"),
    en: () => import("@/lib/blog/content/en/equipe-sportive-le-mans"),
    it: () => import("@/lib/blog/content/it/equipe-sportive-le-mans"),
    de: () => import("@/lib/blog/content/de/equipe-sportive-le-mans"),
    es: () => import("@/lib/blog/content/es/equipe-sportive-le-mans"),
  },
  "reunion-famille-le-mans": {
    fr: () => import("@/lib/blog/content/fr/reunion-famille-le-mans"),
    en: () => import("@/lib/blog/content/en/reunion-famille-le-mans"),
    it: () => import("@/lib/blog/content/it/reunion-famille-le-mans"),
    de: () => import("@/lib/blog/content/de/reunion-famille-le-mans"),
    es: () => import("@/lib/blog/content/es/reunion-famille-le-mans"),
  },
  "24-heures-moto-le-mans-2027": {
    fr: () => import("@/lib/blog/content/fr/24-heures-moto-le-mans-2027"),
    en: () => import("@/lib/blog/content/en/24-heures-moto-le-mans-2027"),
    it: () => import("@/lib/blog/content/it/24-heures-moto-le-mans-2027"),
    de: () => import("@/lib/blog/content/de/24-heures-moto-le-mans-2027"),
    es: () => import("@/lib/blog/content/es/24-heures-moto-le-mans-2027"),
  },
  "le-mans-classic-2027": {
    fr: () => import("@/lib/blog/content/fr/le-mans-classic-2027"),
    en: () => import("@/lib/blog/content/en/le-mans-classic-2027"),
    it: () => import("@/lib/blog/content/it/le-mans-classic-2027"),
    de: () => import("@/lib/blog/content/de/le-mans-classic-2027"),
    es: () => import("@/lib/blog/content/es/le-mans-classic-2027"),
  },
  "ou-se-loger-24h-du-mans-2027": {
    fr: () => import("@/lib/blog/content/fr/ou-se-loger-24h-du-mans-2027"),
    en: () => import("@/lib/blog/content/en/ou-se-loger-24h-du-mans-2027"),
    it: () => import("@/lib/blog/content/it/ou-se-loger-24h-du-mans-2027"),
    de: () => import("@/lib/blog/content/de/ou-se-loger-24h-du-mans-2027"),
    es: () => import("@/lib/blog/content/es/ou-se-loger-24h-du-mans-2027"),
  },
  "motogp-france-le-mans-2027": {
    fr: () => import("@/lib/blog/content/fr/motogp-france-le-mans-2027"),
    en: () => import("@/lib/blog/content/en/motogp-france-le-mans-2027"),
    it: () => import("@/lib/blog/content/it/motogp-france-le-mans-2027"),
    de: () => import("@/lib/blog/content/de/motogp-france-le-mans-2027"),
    es: () => import("@/lib/blog/content/es/motogp-france-le-mans-2027"),
  },
  "porsche-sprint-challenge-le-mans": {
    fr: () => import("@/lib/blog/content/fr/porsche-sprint-challenge-le-mans"),
    en: () => import("@/lib/blog/content/en/porsche-sprint-challenge-le-mans"),
    it: () => import("@/lib/blog/content/it/porsche-sprint-challenge-le-mans"),
    de: () => import("@/lib/blog/content/de/porsche-sprint-challenge-le-mans"),
    es: () => import("@/lib/blog/content/es/porsche-sprint-challenge-le-mans"),
  },
  "jardin-securise-le-mans": {
    fr: () => import("@/lib/blog/content/fr/jardin-securise-le-mans"),
    en: () => import("@/lib/blog/content/en/jardin-securise-le-mans"),
    it: () => import("@/lib/blog/content/it/jardin-securise-le-mans"),
    de: () => import("@/lib/blog/content/de/jardin-securise-le-mans"),
    es: () => import("@/lib/blog/content/es/jardin-securise-le-mans"),
  },
  "ou-se-loger-24h-du-mans-2026": {
    fr: () => import("@/lib/blog/content/fr/ou-se-loger-24h-du-mans-2026"),
    en: () => import("@/lib/blog/content/en/ou-se-loger-24h-du-mans-2026"),
    it: () => import("@/lib/blog/content/it/ou-se-loger-24h-du-mans-2026"),
    de: () => import("@/lib/blog/content/de/ou-se-loger-24h-du-mans-2026"),
    es: () => import("@/lib/blog/content/es/ou-se-loger-24h-du-mans-2026"),
  },
  "24-heures-moto-le-mans": {
    fr: () => import("@/lib/blog/content/fr/24-heures-moto-le-mans"),
    en: () => import("@/lib/blog/content/en/24-heures-moto-le-mans"),
    it: () => import("@/lib/blog/content/it/24-heures-moto-le-mans"),
    de: () => import("@/lib/blog/content/de/24-heures-moto-le-mans"),
    es: () => import("@/lib/blog/content/es/24-heures-moto-le-mans"),
  },
  "motogp-france-le-mans": {
    fr: () => import("@/lib/blog/content/fr/motogp-france-le-mans"),
    en: () => import("@/lib/blog/content/en/motogp-france-le-mans"),
    it: () => import("@/lib/blog/content/it/motogp-france-le-mans"),
    de: () => import("@/lib/blog/content/de/motogp-france-le-mans"),
    es: () => import("@/lib/blog/content/es/motogp-france-le-mans"),
  },
  "le-mans-classic": {
    fr: () => import("@/lib/blog/content/fr/le-mans-classic"),
    en: () => import("@/lib/blog/content/en/le-mans-classic"),
    it: () => import("@/lib/blog/content/it/le-mans-classic"),
    de: () => import("@/lib/blog/content/de/le-mans-classic"),
    es: () => import("@/lib/blog/content/es/le-mans-classic"),
  },
  "gp-explorer-le-mans": {
    fr: () => import("@/lib/blog/content/fr/gp-explorer-le-mans"),
    en: () => import("@/lib/blog/content/en/gp-explorer-le-mans"),
    it: () => import("@/lib/blog/content/it/gp-explorer-le-mans"),
    de: () => import("@/lib/blog/content/de/gp-explorer-le-mans"),
    es: () => import("@/lib/blog/content/es/gp-explorer-le-mans"),
  },
  "que-visiter-le-mans-sarthe": {
    fr: () => import("@/lib/blog/content/fr/que-visiter-le-mans-sarthe"),
    en: () => import("@/lib/blog/content/en/que-visiter-le-mans-sarthe"),
    it: () => import("@/lib/blog/content/it/que-visiter-le-mans-sarthe"),
    de: () => import("@/lib/blog/content/de/que-visiter-le-mans-sarthe"),
    es: () => import("@/lib/blog/content/es/que-visiter-le-mans-sarthe"),
  },
  "restos-bars-magasins-le-mans": {
    fr: () => import("@/lib/blog/content/fr/restos-bars-magasins-le-mans"),
    en: () => import("@/lib/blog/content/en/restos-bars-magasins-le-mans"),
    it: () => import("@/lib/blog/content/it/restos-bars-magasins-le-mans"),
    de: () => import("@/lib/blog/content/de/restos-bars-magasins-le-mans"),
    es: () => import("@/lib/blog/content/es/restos-bars-magasins-le-mans"),
  },
  "entreprises-proches-le-mans": {
    fr: () => import("@/lib/blog/content/fr/entreprises-proches-le-mans"),
    en: () => import("@/lib/blog/content/en/entreprises-proches-le-mans"),
    it: () => import("@/lib/blog/content/it/entreprises-proches-le-mans"),
    de: () => import("@/lib/blog/content/de/entreprises-proches-le-mans"),
    es: () => import("@/lib/blog/content/es/entreprises-proches-le-mans"),
  },
  "hippodrome-des-hunaudieres": {
    fr: () => import("@/lib/blog/content/fr/hippodrome-des-hunaudieres"),
    en: () => import("@/lib/blog/content/en/hippodrome-des-hunaudieres"),
    it: () => import("@/lib/blog/content/it/hippodrome-des-hunaudieres"),
    de: () => import("@/lib/blog/content/de/hippodrome-des-hunaudieres"),
    es: () => import("@/lib/blog/content/es/hippodrome-des-hunaudieres"),
  },
  "24-heures-rollers-le-mans": {
    fr: () => import("@/lib/blog/content/fr/24-heures-rollers-le-mans"),
    en: () => import("@/lib/blog/content/en/24-heures-rollers-le-mans"),
    it: () => import("@/lib/blog/content/it/24-heures-rollers-le-mans"),
    de: () => import("@/lib/blog/content/de/24-heures-rollers-le-mans"),
    es: () => import("@/lib/blog/content/es/24-heures-rollers-le-mans"),
  },
  "seminaire-entreprise-le-mans": {
    fr: () => import("@/lib/blog/content/fr/seminaire-entreprise-le-mans"),
    en: () => import("@/lib/blog/content/en/seminaire-entreprise-le-mans"),
    it: () => import("@/lib/blog/content/it/seminaire-entreprise-le-mans"),
    de: () => import("@/lib/blog/content/de/seminaire-entreprise-le-mans"),
    es: () => import("@/lib/blog/content/es/seminaire-entreprise-le-mans"),
  },
  "sws-karting-finals-le-mans": {
    fr: () => import("@/lib/blog/content/fr/sws-karting-finals-le-mans"),
    en: () => import("@/lib/blog/content/en/sws-karting-finals-le-mans"),
    it: () => import("@/lib/blog/content/it/sws-karting-finals-le-mans"),
    de: () => import("@/lib/blog/content/de/sws-karting-finals-le-mans"),
    es: () => import("@/lib/blog/content/es/sws-karting-finals-le-mans"),
  },
  "24-heures-camions-le-mans": {
    fr: () => import("@/lib/blog/content/fr/24-heures-camions-le-mans"),
    en: () => import("@/lib/blog/content/en/24-heures-camions-le-mans"),
    it: () => import("@/lib/blog/content/it/24-heures-camions-le-mans"),
    de: () => import("@/lib/blog/content/de/24-heures-camions-le-mans"),
    es: () => import("@/lib/blog/content/es/24-heures-camions-le-mans"),
  },
  "championnat-monde-karting-kz-le-mans": {
    fr: () => import("@/lib/blog/content/fr/championnat-monde-karting-kz-le-mans"),
    en: () => import("@/lib/blog/content/en/championnat-monde-karting-kz-le-mans"),
    it: () => import("@/lib/blog/content/it/championnat-monde-karting-kz-le-mans"),
    de: () => import("@/lib/blog/content/de/championnat-monde-karting-kz-le-mans"),
    es: () => import("@/lib/blog/content/es/championnat-monde-karting-kz-le-mans"),
  },
};

/*
 * `DATE_LOCALE` reste ici, et n'est pas remplacé par le `bcp47` de `LOCALE_META`. Ce n'est
 * pas la même chose : `LOCALE_META.bcp47` vise `en-GB`, ce tableau `en-US`, et c'est un
 * **format de date affiché** — « 5 January 2026 » contre « January 5, 2026 ». Le changer
 * modifierait le texte des articles, ce qui n'est pas l'objet.
 */
const DATE_LOCALE: Record<Locale, string> = {
  fr: "fr-FR",
  en: "en-US",
  it: "it-IT",
  de: "de-DE",
  es: "es-ES",
};

const BACK_LABEL: Record<Locale, string> = {
  fr: "← Retour au blog",
  en: "← Back to blog",
  it: "← Torna al blog",
  de: "← Zurück zum Blog",
  es: "← Volver al blog",
};

const SOLD_OUT_TITLE: Record<Locale, string> = {
  fr: "Complet pour cette édition",
  en: "Sold out for this edition",
  it: "Tutto esaurito per questa edizione",
  de: "Für diese Edition ausgebucht",
  es: "Completo para esta edición",
};

const SOLD_OUT_BODY: Record<Locale, (nextEdition: string) => string> = {
  fr: (e) => `Merci à tous nos voyageurs ! Rendez-vous pour l'édition ${e}.`,
  en: (e) => `Thank you to everyone who booked! We'll welcome new travellers for the ${e} edition.`,
  it: (e) => `Grazie a tutti i nostri viaggiatori! Appuntamento all'edizione ${e}.`,
  de: (e) => `Danke an alle unsere Reisenden! Wir freuen uns auf die Edition ${e}.`,
  es: (e) => `¡Gracias a todos nuestros viajeros! Nos vemos en la edición ${e}.`,
};

// Ponctuation incluse : l'espace avant le deux-points est une regle typographique
// francaise, absente en anglais / italien / allemand / espagnol.
const PHOTO_CREDIT_LABEL: Record<Locale, string> = {
  fr: "Photo :",
  en: "Photo:",
  it: "Foto:",
  de: "Foto:",
  es: "Foto:",
};

const SUPERSEDED_CTA: Record<Locale, (title: string) => string> = {
  fr: (t) => `Lire l'édition à venir : ${t} →`,
  en: (t) => `Read the upcoming edition: ${t} →`,
  it: (t) => `Leggi l'edizione in arrivo: ${t} →`,
  de: (t) => `Zur kommenden Ausgabe: ${t} →`,
  es: (t) => `Leer la próxima edición: ${t} →`,
};

// Raccourci sous le titre vers le bloc de réservation de l'événement, rendu en fin d'article :
// 76 % des impressions viennent du mobile, où le bloc arrivait après six sections.
const JUMP_TO_BOOKING: Record<Locale, string> = {
  fr: "Disponibilités pour ces dates ↓",
  en: "Availability for these dates ↓",
  it: "Disponibilità per queste date ↓",
  de: "Verfügbarkeit für diese Termine ↓",
  es: "Disponibilidad para estas fechas ↓",
};

// Encadré de fin pour les articles sans bloc de réservation (édition passée, article sans
// événement) : une page qui reçoit du trafic ne doit jamais finir sans chemin vers le calendrier.
const HOUSE_CTA: Record<Locale, { title: string; text: string; button: string }> = {
  fr: {
    title: "Séjourner au Mans en groupe",
    text: "Une maison entière, jusqu'à 20 personnes : 9 suites avec salle de douche, 215 m². Réservation en direct, sans commission de plateforme.",
    button: "Voir les disponibilités",
  },
  en: {
    title: "Staying in Le Mans as a group",
    text: "A whole house for up to 20 guests: 9 en-suite bedrooms, 215 m². Book direct, with no platform commission.",
    button: "Check availability",
  },
  it: {
    title: "Soggiornare a Le Mans in gruppo",
    text: "Una casa intera, fino a 20 persone: 9 suite con doccia privata, 215 m². Prenotazione diretta, senza commissioni di piattaforma.",
    button: "Vedi le disponibilità",
  },
  de: {
    title: "Mit der Gruppe in Le Mans übernachten",
    text: "Ein ganzes Haus für bis zu 20 Personen: 9 Suiten mit eigenem Duschbad, 215 m². Direktbuchung, ohne Plattformprovision.",
    button: "Verfügbarkeit ansehen",
  },
  es: {
    title: "Alojarse en Le Mans en grupo",
    text: "Una casa entera, hasta 20 personas: 9 suites con baño con ducha, 215 m². Reserva directa, sin comisión de plataforma.",
    button: "Ver disponibilidad",
  },
};

export function generateStaticParams() {
  const locales: Locale[] = ["fr", "en", "it", "de", "es"];
  return locales.flatMap((locale) =>
    BLOG_POSTS.map((post) => ({ locale, slug: post.slug })),
  );
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}): Promise<Metadata> {
  const { locale, slug } = await params;
  if (!isLocale(locale)) return {};
  const post = getPostBySlug(slug);
  if (!post) return { title: "Article introuvable" };

  const loc = getLocalizedPost(post, locale);
  const pathFor = blogPostPath(post.slug);
  const url = `${SITE_URL}${pathFor(locale)}`;
  const image = `${SITE_URL}${post.image}`;
  // La meta (balise, Open Graph, Twitter) peut être plus courte que le chapeau affiché.
  const description = metaDescriptionOf(loc);

  return {
    title: loc.title,
    description,
    keywords: loc.keywords,
    // Une edition passee remplacee par la suivante ne doit plus concurrencer
    // celle-ci dans l'index : on la desindexe tout en gardant ses liens suivis.
    ...(post.supersededBy ? { robots: { index: false, follow: true } } : {}),
    alternates: alternatesFor(locale, pathFor),
    openGraph: {
      title: loc.title,
      description,
      url,
      type: "article",
      publishedTime: post.date,
      // Sans dimensions : elles étaient déclarées 1200 × 630 pour toutes les images, quelle que
      // soit leur taille réelle ; mieux vaut laisser les réseaux les lire que d'en annoncer de fausses.
      images: [{ url: image, alt: loc.title }],
      ...openGraphLocales(locale),
    },
    twitter: {
      card: "summary_large_image",
      title: loc.title,
      description,
      images: [image],
    },
  };
}

export default async function BlogPost({
  params,
}: {
  params: Promise<{ locale: string; slug: string }>;
}) {
  const { locale: rawLocale, slug } = await params;
  const locale = rawLocale as Locale;
  const post = getPostBySlug(slug);
  if (!post) notFound();

  const loc = getLocalizedPost(post, locale);
  const loader = CONTENT[slug]?.[locale];
  if (!loader) notFound();
  const { default: Content } = await loader();

  const jsonLd = articleJsonLd({
    locale,
    pathFor: blogPostPath(post.slug),
    title: loc.title,
    description: loc.description,
    imageUrl: `${SITE_URL}${post.image}`,
    date: post.date,
  });

  const dateLocale = DATE_LOCALE[locale] ?? "fr-FR";
  const backLabel = BACK_LABEL[locale] ?? BACK_LABEL.fr;
  const isSoldOut = !!post.soldOut;
  const houseCta = HOUSE_CTA[locale] ?? HOUSE_CTA.fr;
  const nextPost = post.supersededBy ? getPostBySlug(post.supersededBy) : undefined;

  // L'événement de l'article, quand il en référence un — par sa clé. Le bloc de
  // réservation décide lui-même de s'afficher ou non selon la disponibilité réelle et la
  // date du jour ; il calcule sa fenêtre de séjour à partir de l'événement.
  // Édition passée (calculé au build, la page est statique) : ni JSON-LD `Event` (Google n'en
  // affiche jamais un passé, la Search Console le signale), ni bloc de réservation (son état
  // initial « Vérification des disponibilités… » partait dans le HTML puis disparaissait).
  const linkedEvent =
    post.event && !isPastEvent(post, todayInParis())
      ? findEventByKey(LE_MANS_EVENTS, post.event)
      : undefined;
  // `eventJsonLd` rend `null` tant que les dates ne sont pas officielles : on ne déclare
  // pas une date supposée à Google, qui l'afficherait comme un fait. Le test est dans le
  // socle, avec le champ qui le commande, pour qu'aucun appelant ne l'oublie.
  const eventNode = linkedEvent
    ? eventJsonLd(
        linkedEvent,
        { commune: "Le Mans", region: "Pays de la Loire" },
        // La description et l'image sont celles de l'article, dans la langue de la page : le socle
        // ne connaît pas l'i18n, c'est ici qu'on sait ce qu'on rend.
        { description: loc.description, imageUrl: `${SITE_URL}${post.image}` },
      )
    : null;

  return (
    <article className="mx-auto max-w-3xl px-6 py-12">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      {/* Deuxième bloc JSON-LD, indépendant du premier : deux nœuds sur une page sont
          valides et se lisent mieux qu'un `@graph` dont les entrées n'ont rien à se dire. */}
      {eventNode && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(eventNode) }}
        />
      )}
      <nav className="text-sm text-secondary">
        <Link href={`/${locale}/blog`} className="hover:text-foreground">
          {backLabel}
        </Link>
      </nav>

      <header className="mt-6">
        <time className="text-xs font-medium uppercase tracking-wide text-secondary">
          {new Date(post.date).toLocaleDateString(dateLocale, {
            day: "numeric",
            month: "long",
            year: "numeric",
          })}
        </time>
        <h1 className="mt-2 text-3xl font-bold leading-tight text-foreground sm:text-4xl">
          {loc.title}
        </h1>
        <p className="mt-3 text-lg text-secondary">{loc.description}</p>
        {linkedEvent && (
          <a
            href="#reserver-evenement"
            className="mt-4 inline-block rounded-full bg-primary px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-primary-dark"
          >
            {JUMP_TO_BOOKING[locale] ?? JUMP_TO_BOOKING.fr}
          </a>
        )}
      </header>

      {isSoldOut && (
        <div className="mt-6 rounded-xl border border-amber-200 bg-amber-50 px-5 py-4">
          <p className="font-semibold text-amber-900">
            {SOLD_OUT_TITLE[locale] ?? SOLD_OUT_TITLE.fr}
          </p>
          <p className="mt-1 text-sm text-amber-800">
            {(SOLD_OUT_BODY[locale] ?? SOLD_OUT_BODY.fr)(post.nextEdition ?? "")}
          </p>
          {nextPost && (
            <p className="mt-3 text-sm">
              <Link
                href={`/${locale}/blog/${nextPost.slug}`}
                className="font-semibold text-amber-900 underline underline-offset-2 hover:text-amber-950"
              >
                {(SUPERSEDED_CTA[locale] ?? SUPERSEDED_CTA.fr)(
                  getLocalizedPost(nextPost, locale).title,
                )}
              </Link>
            </p>
          )}
        </div>
      )}

      <figure className="mt-8">
        <div
          className="aspect-[16/9] w-full rounded-xl bg-cover bg-center"
          style={{ backgroundImage: `url(${post.image})` }}
        />
        {post.imageCredit && (
          <figcaption className="mt-2 text-right text-xs text-stone-500">
            {PHOTO_CREDIT_LABEL[locale] ?? PHOTO_CREDIT_LABEL.fr}{" "}
            <a
              href={post.imageCredit.sourceUrl}
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="underline underline-offset-2 hover:text-stone-700"
            >
              {post.imageCredit.author}
            </a>
            {" · "}
            <a
              href={post.imageCredit.licenseUrl}
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="underline underline-offset-2 hover:text-stone-700"
            >
              {post.imageCredit.license}
            </a>
          </figcaption>
        )}
      </figure>

      <div className="prose-article mt-10">
        <Content />
      </div>

      {linkedEvent && (
        <div id="reserver-evenement" className="scroll-mt-24">
          <EventBookingCTA locale={locale} event={linkedEvent} />
        </div>
      )}
      {post.familyDates && <FamilyDates locale={locale} />}
      {post.events && <EventDates locale={locale} eventKeys={post.events} />}
      {!linkedEvent && !post.familyDates && !post.events && (
        <aside className="mt-14 rounded-2xl border border-border bg-light-bg px-6 py-7">
          <p className="text-lg font-semibold text-foreground">{houseCta.title}</p>
          <p className="mt-2 text-sm text-secondary">{houseCta.text}</p>
          <Link
            href={`/${locale}#disponibilite`}
            className="mt-5 inline-block rounded-full bg-primary px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-primary-dark"
          >
            {houseCta.button}
          </Link>
        </aside>
      )}
    </article>
  );
}
