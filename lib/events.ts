/**
 * Les événements datés du Mans — circuit Bugatti, hippodrome des Hunaudières.
 *
 * **Il ne reste ici que les données et les libellés.** Le type `LocalEvent` et les fonctions
 * (`findEventForStay`, `findEventOnDay`, `findEventByKey`, `stayWindow`, `eventJsonLd`) sont
 * montées dans `@sejour/socle/lib/events`, où Albiez tient l'autre moitié du couple : un
 * catalogue est une valeur, il ne monte jamais.
 *
 * Deux champs sont apparus au passage, et l'un remplace une jointure fragile :
 *
 * - `key` — clé stable, jamais affichée, c'est elle que porte `BlogPostMeta.event`. Les
 *   articles se raccordaient jusqu'ici par le **nom**, qui est de l'affichage : il se
 *   corrige, il finira par se traduire, et il n'avait rien à faire en clé étrangère. Sept
 *   réunions hippiques portaient d'ailleurs le même nom, donc la même « clé ».
 * - `confirmed` — `false` tant que l'organisateur n'a pas publié ses dates. Il remplace le
 *   suffixe « (à confirmer) » qu'on collait dans le nom et qu'il fallait ensuite reconnaître
 *   par sous-chaîne, et c'est lui qui autorise l'émission du JSON-LD `Event`.
 *
 * La commune n'est pas portée par les entrées : tout le catalogue se passe au Mans, et elle
 * est fournie une fois pour toutes à `eventJsonLd` par la page qui l'appelle.
 */
import { findEventForStay, type LocalEvent } from "@sejour/socle/lib/events";
import type { EventWatchConfig } from "@sejour/socle/lib/events-watch";

export type { LocalEvent };

/** L'organisateur de presque tout ce qui se court au Mans — une seule écriture pour le nommer. */
const ACO = { name: "Automobile Club de l'Ouest", url: "https://www.lemans.org/" };
/** Association loi 1901 qui organise les 24 Heures Rollers (24rollers.com, mentions légales). */
const TRIBU_ROLLERS = { name: "La Tribu Rollers", url: "https://www.24rollers.com/" };
/** Éditeur du site de la série (porschesprintchallenge.fr, mentions légales) — pas Porsche France. */
const PORSCHE_CLUB = { name: "Porsche Club Motorsport France", url: "https://www.porschesprintchallenge.fr/" };
const PORSCHE_SPRINT = { name: "Porsche Sprint Challenge France", url: "https://www.porschesprintchallenge.fr/" };

/**
 * Les événements connus du Mans et leurs dates.
 *
 * Une réservation est rattachée à un événement quand sa fenêtre `[arrivée, départ[` recouvre
 * la fenêtre de l'événement, marge comprise — voir `findEventForStay` dans le socle.
 */
export const LE_MANS_EVENTS: LocalEvent[] = [
  // 2025
  { key: "24h-moto-2025", name: "24 Heures Moto 2025", start: "2025-04-18", end: "2025-04-20", confirmed: true },
  { key: "motogp-2025", name: "MotoGP France 2025", start: "2025-05-09", end: "2025-05-11", confirmed: true },
  { key: "24h-mans-2025", name: "24 Heures du Mans 2025", start: "2025-06-06", end: "2025-06-15", confirmed: true },
  { key: "24h-rollers-2025", name: "24 Heures Rollers 2025", start: "2025-07-05", end: "2025-07-06", confirmed: true },
  { key: "classic-2025", name: "Le Mans Classic 2025", start: "2025-07-03", end: "2025-07-06", confirmed: true },
  { key: "24h-camions-2025", name: "24 Heures Camions 2025", start: "2025-10-04", end: "2025-10-05", confirmed: true },

  // 2026 — Circuit du Mans (calendrier officiel lemans.org)
  { key: "karting-ouest-2026", name: "Championnat de l'Ouest Karting / Fun Cup 2026", start: "2026-03-28", end: "2026-03-29", confirmed: true },
  { key: "superbike-2026", name: "Superbike 2026", start: "2026-04-04", end: "2026-04-05", confirmed: true },
  { key: "mini-ogp-2026", name: "Championnat Mini OGP / E-TROTT 2026", start: "2026-04-11", end: "2026-04-12", confirmed: true },
  { key: "24h-moto-2026", name: "24 Heures Moto 2026", start: "2026-04-18", end: "2026-04-19", confirmed: true },
  { key: "rallye-sarthe-2026", name: "Rallye de la Sarthe 2026", start: "2026-05-02", end: "2026-05-02", confirmed: true },
  { key: "motogp-2026", name: "MotoGP France 2026", start: "2026-05-08", end: "2026-05-10", confirmed: true },
  // Champs JSON-LD relevés le 2026-12-20 (Search Console). Plateau : Sodi World Series
  // (sodiwseries.com, annonce des Finales 2026 au Mans). Pas d'`organizer` : aucune page ne dit
  // « organisé par ».
  {
    key: "sws-karting-2026", name: "SWS Karting Finals 2026", start: "2026-05-20", end: "2026-05-23", confirmed: true,
    performer: { name: "Sodi World Series", url: "https://www.sodiwseries.com/" },
  },
  { key: "test-24h-2026", name: "Journée Test 24 Heures du Mans 2026", start: "2026-06-01", end: "2026-06-07", confirmed: true },
  { key: "24h-mans-2026", name: "24 Heures du Mans 2026", start: "2026-06-11", end: "2026-06-15", confirmed: true },
  { key: "classic-2026", name: "Le Mans Classic 2026", start: "2026-07-02", end: "2026-07-05", confirmed: true },
  // Organisateur : association La Tribu Rollers (24rollers.com, mentions légales, 2026-12-20).
  {
    key: "24h-rollers-2026", name: "24 Heures Rollers 2026", start: "2026-07-11", end: "2026-07-12", confirmed: true,
    url: "https://www.24rollers.com/",
    organizer: TRIBU_ROLLERS,
  },
  { key: "rotax-karting-2026", name: "Rotax Max Challenge Karting 2026", start: "2026-07-15", end: "2026-07-18", confirmed: true },
  { key: "23h60-2026", name: "23H60 2026", start: "2026-08-21", end: "2026-08-23", confirmed: true },
  { key: "24h-velo-2026", name: "24 Heures Vélo 2026", start: "2026-08-29", end: "2026-08-30", confirmed: true },
  // Calendrier officiel lemans.org : "Porsche Sprint Challenge" seul (pas de F4 au Mans en 2026).
  {
    key: "porsche-sprint-2026", name: "Porsche Sprint Challenge France 2026", start: "2026-09-11", end: "2026-09-12", confirmed: true,
    url: "https://www.porschesprintchallenge.fr/",
    organizer: PORSCHE_CLUB,
    performer: PORSCHE_SPRINT,
  },
  // Les entrées reliées à un article portent en plus l'organisateur, le plateau et la billetterie
  // officielle : ce sont les champs `organizer`, `performer` et `offers` du nœud JSON-LD `Event`
  // que la Search Console réclame. Toujours l'organisateur véritable, jamais nous ; toujours sa
  // billetterie, jamais notre maison. Sources : lemans.org, 24h-camions.com (2026-09-13).
  {
    key: "mondial-karting-2026", name: "Championnat du Monde Karting KZ 2026", start: "2026-09-16", end: "2026-09-20", confirmed: true,
    url: "https://www.lemans.org/",
    organizer: ACO,
    performer: { name: "FIA Karting", url: "https://www.fiakarting.com/" },
    // Pas de `tickets` : l'accès était gratuit (lemans-karting.com, 2026-09-10). Les 12 € relevés
    // le 2026-09-13 venaient de l'édition 2015 — le nœud déclarait une vente qui n'existait pas.
  },
  {
    key: "24h-camions-2026", name: "24 Heures Camions 2026", start: "2026-09-26", end: "2026-09-27", confirmed: true,
    url: "https://www.24h-camions.com/",
    organizer: ACO,
    performer: { name: "FIA European Truck Racing Championship", url: "https://www.fiaetrc.com/" },
    // 53 € = billet plein tarif enceinte générale, prix en vigueur depuis le 1er juillet 2026
    // (40 € membres ACO, gratuit moins de 16 ans) — 24h-camions.com, relevé le 2026-09-13.
    // Billetterie ouverte le 9 décembre 2025 à 10 h (newsroom.lemans.org, 2025-12-08).
    tickets: { url: "https://ticket.24h-camions.com/", price: { amount: 53, currency: "EUR" }, validFrom: "2025-12-09" },
  },
  { key: "iame-karting-2026", name: "Euro Challenge IAME 2026", start: "2026-10-07", end: "2026-10-11", confirmed: true },
  { key: "slalom-aco-2026", name: "Inter Écurie / Slalom ACO 2026", start: "2026-11-07", end: "2026-11-08", confirmed: true },
  { key: "tte-2026", name: "Trophée Tourisme Endurance 2026", start: "2026-11-13", end: "2026-11-15", confirmed: true },
  // Hippodrome des Hunaudières 2026 (réunions hippiques)
  { key: "hippodrome-2026", name: "Réunion hippique Hunaudières", start: "2026-03-04", end: "2026-03-04", confirmed: true },
  { key: "hippodrome-2026-03-10", name: "Réunion hippique Hunaudières", start: "2026-03-10", end: "2026-03-10", confirmed: true },
  { key: "hippodrome-2026-03-21", name: "Réunion hippique Hunaudières", start: "2026-03-21", end: "2026-03-21", confirmed: true },
  { key: "hippodrome-2026-04-05", name: "Réunion hippique Hunaudières", start: "2026-04-05", end: "2026-04-05", confirmed: true },
  { key: "hippodrome-2026-05-03", name: "Réunion hippique Hunaudières", start: "2026-05-03", end: "2026-05-03", confirmed: true },
  { key: "hippodrome-2026-05-08", name: "Réunion hippique Hunaudières", start: "2026-05-08", end: "2026-05-08", confirmed: true },
  { key: "hippodrome-2026-05-21", name: "Réunion hippique Hunaudières", start: "2026-05-21", end: "2026-05-21", confirmed: true },
  // GP Explorer : plus d’édition. La 3e (« The Last Race », 3-5 octobre 2025) était la
  // dernière ; ne rien attendre pour 2026 ou après.

  // 2027 — uniquement les dates officiellement annoncées par les organisateurs.
  // Le calendrier complet du circuit (lemans.org) paraît habituellement en octobre
  // pour l'année suivante : revenir le compléter à ce moment-là.
  { key: "exclusive-drive-2027", name: "Exclusive Drive 2027", start: "2027-03-19", end: "2027-03-21", confirmed: true },
  // Dates du calendrier officiel de l'ACO du 2026-10-13 (lemans.org), relevé le 2026-12-08. Le week-end de la
  // Fun Cup qui suit les pré-tests n'a pas de date publiée : pas d'entrée.
  // Organisateur et plateau : calendrier FSBK 2027 publié par la FFM, repris par lerepairedesmotards.com
  // (« 19 - 21 mars : Le Mans (72) - Moto-Club ASM 24 Heures ACO »), relevé le 2026-12-20. Course du
  // 19 au 21, l'ACO ouvre le circuit le 18 : on garde ses dates.
  {
    key: "superbike-2027", name: "Superbike 2027", start: "2027-03-18", end: "2027-03-21", confirmed: true,
    organizer: { name: "Moto-Club ASM 24 Heures ACO" },
    performer: { name: "Championnat de France Superbike", url: "https://www.ffmoto.org/" },
  },
  { key: "pre-tests-24h-moto-2027", name: "Pré-tests 24 Heures Motos 2027", start: "2027-03-23", end: "2027-03-24", confirmed: true },
  // 50e édition, dates officielles annoncées par l'ACO le 2026-09-29. La projection
  // d'avant (16-19 avril) était fausse d'une semaine.
  {
    key: "24h-moto-2027", name: "24 Heures Moto 2027", start: "2027-04-08", end: "2027-04-11", confirmed: true,
    url: "https://www.24h-motos.com/",
    organizer: ACO,
    performer: { name: "FIM Endurance World Championship", url: "https://www.fimewc.com/" },
  },
  // Calendrier MotoGP 2027 publié par Dorna le 2026-09-25 : course le dimanche 16 mai.
  // Le 7-9 mai que diffusaient les revendeurs de billets était faux.
  // Organisateur : PHA (SAS, mentions légales de gpfrancemoto.com, relevé le 2026-12-20). Billetterie
  // officielle sans prix déclaré : le billet de base est en promotion jusqu'au 16 avril (125 € au lieu
  // de 130 €), un prix figé dans une page statique serait faux une partie de l'année.
  {
    key: "motogp-2027", name: "MotoGP France 2027", start: "2027-05-14", end: "2027-05-16", confirmed: true,
    url: "https://www.gpfrancemoto.com/",
    organizer: { name: "PHA", url: "https://www.gpfrancemoto.com/" },
    tickets: { url: "https://www.gpfrancemoto.com/fr/offres/enceinte-generale" },
    performer: { name: "FIM MotoGP World Championship", url: "https://www.motogp.com/" },
  },
  // Semaine des essais 2027 transposée de 2026 (du lundi au dimanche avant la course) : dates non
  // officielles, d'où le rappel de `events-watch` tant que `confirmed` vaut false.
  { key: "test-24h-2027", name: "Journée Test 24 Heures du Mans 2027", start: "2027-05-31", end: "2027-06-06", confirmed: false },
  {
    key: "24h-mans-2027", name: "24 Heures du Mans 2027", start: "2027-06-09", end: "2027-06-13", confirmed: true,
    url: "https://www.24h-lemans.com/",
    organizer: ACO,
    performer: { name: "FIA World Endurance Championship", url: "https://www.fiawec.com/" },
  },
  {
    key: "classic-2027", name: "Le Mans Classic Heritage 2027", start: "2027-07-01", end: "2027-07-04", confirmed: true,
    url: "https://www.lemansclassic.com/",
    // Co-organisé avec l'ACO ; Peter Auto porte l'événement et sa billetterie.
    organizer: { name: "Peter Auto", url: "https://www.peterauto.fr/" },
    // Série invitée nommée sur lemansclassic.com (« support grids », relevé le 2026-12-20) ; billetterie
    // de l'ACO ouverte, prix 2027 pas encore publiés.
    performer: { name: "Group C Racing" },
    tickets: { url: "https://ticket.lemansclassic.com/" },
  },
  // Calendrier ACO du 2026-10-13, relevé le 2026-12-08.
  // Entrée du public gratuite (24rollers.com/en/accespublic : « free entry for all », relevé le 2026-12-20).
  {
    key: "24h-rollers-2027", name: "24 Heures Rollers 2027", start: "2027-07-10", end: "2027-07-11", confirmed: true,
    url: "https://www.24rollers.com/",
    organizer: TRIBU_ROLLERS,
    tickets: { url: "https://www.24rollers.com/en/accespublic", price: { amount: 0, currency: "EUR" } },
  },
  { key: "rotax-karting-2027", name: "Rotax Max Challenge International Trophy 2027", start: "2027-07-14", end: "2027-07-17", confirmed: true },
  {
    // Dates annoncées par l'organisateur (« Rendez-vous les 28 & 29 août 2027 »), relevé du 2026-11-08.
    key: "24h-velo-2027", name: "24 Heures Vélo 2027", start: "2027-08-28", end: "2027-08-29", confirmed: true,
    url: "https://www.24heuresvelo.fr/",
    // Mentions légales de 24heuresvelo.fr (relevé le 2026-12-20). Pas de plateau : course ouverte.
    organizer: { name: "OC Sport Outdoor", url: "https://www.24heuresvelo.fr/" },
  },
  // Automne 2027 : calendrier officiel de l'ACO du 2026-10-13 (lemans.org, « L'Automobile Club de
  // l'Ouest dévoile son calendrier 2027 »), relevé le 2026-12-08. Ajoutés avant de rouvrir les ventes
  // de septembre à décembre 2027 dans Beds24 (décision de l'exploitant du 2026-12-08).
  { key: "23h60-2027", name: "23H60 2027", start: "2027-08-21", end: "2027-08-22", confirmed: true },
  {
    key: "porsche-sprint-2027", name: "Porsche Sprint Challenge France 2027", start: "2027-09-10", end: "2027-09-11", confirmed: true,
    url: "https://www.porschesprintchallenge.fr/",
    organizer: PORSCHE_CLUB,
    performer: PORSCHE_SPRINT,
  },
  {
    // 42e édition, « les 18 et 19 septembre » (ACO et 24h-camions.com).
    key: "24h-camions-2027", name: "24 Heures Camions 2027", start: "2027-09-18", end: "2027-09-19", confirmed: true,
    url: "https://www.24h-camions.com/",
    organizer: ACO,
    performer: { name: "FIA European Truck Racing Championship", url: "https://www.fiaetrc.com/" },
  },
  { key: "iame-karting-2027", name: "Eurocup IAME 2027", start: "2027-10-06", end: "2027-10-10", confirmed: true },
  { key: "slalom-aco-2027", name: "Inter Écurie / Slalom ACO 2027", start: "2027-10-16", end: "2027-10-17", confirmed: true },
  // Organisateur : TTE, Le Mans (trophee-endurance.fr, mentions légales, relevé le 2026-12-20).
  {
    key: "tte-2027", name: "Trophée Tourisme Endurance 2027", start: "2027-11-05", end: "2027-11-07", confirmed: true,
    url: "https://www.trophee-endurance.fr/",
    organizer: { name: "Trophée Tourisme Endurance", url: "https://www.trophee-endurance.fr/" },
  },
];

/**
 * Les seuils de la veille des dates, lus par `/api/cron/events-watch` — voir
 * `@sejour/socle/lib/events-watch` pour ce que chaque règle fait.
 *
 * Un week-end de course se réserve des mois à l'avance : quatre mois avant une date projetée,
 * il est temps qu'elle soit officielle. Le calendrier complet du circuit paraît en octobre
 * pour l'année suivante — d'où la fenêtre d'automne, et le seuil de dix entrées en dessous
 * duquel le catalogue de l'année suivante n'a visiblement pas encore été recopié.
 */
export const EVENTS_WATCH: EventWatchConfig = {
  deadlineDays: 120,
  catalogGap: { from: "10-01", minEvents: 10 },
  publicationWindows: [
    {
      from: "10-01",
      to: "12-31",
      note: "le calendrier de l'année suivante du circuit paraît en octobre sur lemans.org.",
      url: "https://www.lemans.org/",
    },
  ],
};

/**
 * Libellé court pour l'affichage en calendrier (« 24h Mans », « MotoGP », « Classic »).
 *
 * Reste ici, et y restera : c'est une table de noms propres du Mans, c'est-à-dire une
 * donnée. Un événement dont les dates ne sont pas encore officielles est suffixé « ? » —
 * l'information vient maintenant de `confirmed` et non plus d'une sous-chaîne du nom.
 */
export function shortEventLabel(event: LocalEvent): string {
  const base = baseEventLabel(event.name);
  return event.confirmed ? base : `${base} ?`;
}

function baseEventLabel(name: string): string {
  if (name.includes("24 Heures du Mans")) return "24h Mans";
  if (name.includes("24 Heures Moto")) return "24h Moto";
  if (name.includes("MotoGP")) return "MotoGP";
  if (name.includes("Le Mans Classic")) return "Classic";
  if (name.includes("24 Heures Rollers")) return "24h Rollers";
  if (name.includes("24 Heures Camions")) return "24h Camions";
  if (name.includes("Marathon")) return "Marathon";
  if (name.includes("GP Explorer")) return "GP Explorer";
  if (name.includes("Hunaudières") || name.includes("hippique")) return "Hippodrome";
  if (name.includes("SWS Karting")) return "SWS Karting";
  if (name.includes("Rotax")) return "Rotax Karting";
  if (name.includes("IAME")) return "IAME Karting";
  if (name.includes("Monde Karting")) return "Mondial Karting";
  if (name.includes("Championnat de l'Ouest Karting")) return "Karting Ouest";
  if (name.includes("Fun Cup")) return "Fun Cup";
  if (name.includes("Superbike")) return "Superbike";
  if (name.includes("Mini OGP")) return "Mini OGP";
  if (name.includes("Rallye")) return "Rallye Sarthe";
  if (name.includes("23H60")) return "23H60";
  if (name.includes("Vélo")) return "24h Vélo";
  if (name.includes("Porsche")) return "Porsche Sprint";
  if (name.includes("Inter Écurie") || name.includes("Slalom")) return "Slalom ACO";
  if (name.includes("Trophée Tourisme")) return "TTE";
  if (name.includes("Exclusive Drive")) return "Exclusive Drive";
  return name;
}

/**
 * La forme stockée d'un rattachement délié : `<id de réservation>:<clé d'événement>`.
 *
 * Vit ici plutôt que dans `lib/event-links.ts` — qui écrit ces couples dans Redis — parce que
 * le calendrier du tableau de bord est un composant client : lui faire importer le module de
 * stockage embarquerait le client Upstash dans le bundle du navigateur.
 */
export function eventLinkRef(bookingId: number, eventKey: string): string {
  return `${bookingId}:${eventKey}`;
}

/**
 * L'événement d'une réservation, **déliements honorés**.
 *
 * Le seul point d'entrée à utiliser pour étiqueter une réservation : le calendrier et le
 * repère des statistiques doivent dire la même chose, et deux appels séparés à
 * `findEventForStay` suivis de deux filtres écrits à la main finissent toujours par diverger.
 *
 * Délier ne fait **pas** repêcher le candidat suivant : la croix de la popup dit « cette
 * réservation n'a rien à voir avec cet événement », pas « propose-m'en un autre ». Une
 * réservation déliée n'a donc plus d'événement, jusqu'à ce que le catalogue bouge.
 */
export function eventForStay(
  bookingId: number,
  arrival: string,
  departure: string,
  unlinked: readonly string[] = [],
): LocalEvent | undefined {
  const event = findEventForStay(LE_MANS_EVENTS, arrival, departure);
  if (!event) return undefined;
  return unlinked.includes(eventLinkRef(bookingId, event.key)) ? undefined : event;
}
