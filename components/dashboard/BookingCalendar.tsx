"use client";

import { useState, useMemo, useRef, useEffect } from "react";
import type { BookingListEntry } from "@sejour/socle/lib/booking-dto";
import { eventLinkRef, LE_MANS_EVENTS, shortEventLabel } from "@/lib/events";
import { findEventForStay, type LocalEvent } from "@sejour/socle/lib/events";
import { bandesPeriodes, PERIODES, type BandePeriode } from "@sejour/socle/lib/periodes";
import { CHANNEL_COLORS, normalizeChannel } from "@sejour/socle/lib/channels";
import { provisionalKind, type Provisional } from "@sejour/socle/lib/booking-status";
import {
  PERIOD_PALETTE,
  laneCount,
  periodTooltip,
  placeSegments,
  roundedEnds,
  type LaneBar,
  type Segment,
  WEEK_GRID,
} from "@sejour/socle/lib/calendar-lanes";
import { addMonths, daysInMonth, firstDayOfMonth, formatDate } from "@sejour/socle/lib/dates";
import { nightsBetween } from "@sejour/socle/lib/booking";
import { chartEuro } from "@sejour/socle/lib/chart-theme";
import GuestShareBlock from "@/components/dashboard/GuestShareBlock";
import PaymentLinksBlock from "@/components/dashboard/PaymentLinksBlock";
import type { DepartureBadge } from "@/lib/departure-detection";
import { GuestMessagesBookingPanel } from "@sejour/socle/components/GuestMessagesDashboard";
import {
  AGREED_RANGE,
  STANDARD_HOURS,
  rotationCheck,
  rotationNeighbours,
  type AgreedHours,
  type NeighbourStay,
} from "@/lib/stay-hours-rules";

/*
 * Un événement du circuit n'est pas une réservation, et ne doit pas se lire comme elle.
 *
 * Les deux familles partageaient la même grammaire — pilule pleine, fond saturé, texte
 * blanc, hauteurs voisines (20 px contre 24) — et l'indigo des événements pesait autant
 * que le #003580 de Booking juste en dessous. Un événement devient donc un libellé coloré
 * souligné d'un filet de 3 px, sans aplat : pas d'aplat, texte coloré, trait fin. Trois
 * différences cumulées valent mieux qu'un écart de teinte, la lecture tenant alors aussi
 * en niveaux de gris et pour un daltonien.
 */
const EVENT_LINE = "#818cf8";
const EVENT_TEXT = "#4338ca";

/*
 * Vacances scolaires et semaines de fêtes, en filet comme les événements.
 *
 * L'indigo reste aux événements du circuit : c'est déjà la couleur du badge « Événement »
 * dans les stats et dans la popup, la changer ici casserait une convention qui dépasse le
 * calendrier. Les vacances prennent donc l'émeraude — divergence assumée avec Albiez, où
 * elles sont en indigo faute d'événements à qui le disputer. Les fêtes gardent le rose des
 * deux tableaux de bord : Noël et le Jour de l'An sont la même information ici et là-bas.
 */
const PALETTE_PERIODE = {
  vacances: { line: "#34d399", text: "#047857" },
  vacancesLeMans: { line: "#fbbf24", text: "#b45309" },
  // Les fêtes viennent du socle : Noël et le Jour de l'An sont la même information ici et sur
  // l'autre tableau de bord, et c'est la seule entrée de la palette que les deux partagent.
  fete: PERIOD_PALETTE.fete,
} as const;

/**
 * Demandes et options : `UNCONFIRMED_STATUSES`, `HELD_STATUSES` et `provisionalKind` vivent
 * dans `@sejour/socle/lib/booking-status`.
 *
 * Ils ont quitté ce fichier pour une raison de fond : enfouis dans un composant client, ils
 * étaient inutilisables côté serveur — donc le filtre ci-dessous était le **seul** contrôle,
 * et le navigateur d'un `viewer` recevait les demandes et les options quand même. La route
 * les retire désormais de la réponse ; ce qui reste ici est une seconde ceinture.
 *
 * - `unconfirmed` (`request`, `inquiry`) : étiquette « ? », une demande qui peut se conclure.
 *   **`new` n'en est pas** depuis le 2026-09-12 : c'est le statut d'arrivée par défaut d'un
 *   canal OTA, déjà confirmé côté canal, et il s'affiche comme une réservation ordinaire.
 * - `held` (`black`) : étiquette « OPTION », des dates délibérément tenues.
 *
 * Les deux se ressemblent — même ardoise rayée, même absence en vue viewer — et ne se
 * distinguent que par leur étiquette.
 */

/**
 * Libellé d'une barre : le nom du client, puis le nombre de voyageurs.
 *
 * `title` n'est qu'un dernier recours : Beds24 y met la civilité aussi souvent que le nom
 * de société (voir le type `Beds24Booking`). Sur une option saisie à la main, c'est
 * pourtant la seule trace du client — « Spartner Travel » vaut mieux que « · 1 voy. », qui
 * est ce que l'ancien libellé affichait quand prénom et nom étaient vides.
 */
function label(b: BookingListEntry, guests: number): string {
  const nom = b.firstName || b.lastName || b.company || b.title || "";
  return nom ? `${nom} · ${guests} voy.` : `${guests} voy.`;
}

/** Étiquette portée en tête de barre, à la façon du 📝 des notes internes. */
const PROVISIONAL_MARK: Record<Provisional, string> = {
  unconfirmed: "?",
  held: "OPTION",
};

/**
 * Ardoise pour une réservation à confirmer, plus des rayures.
 *
 * La couleur seule ne suffit pas : « Autre » est déjà en gris `#9ca3af` et la vue viewer
 * peint tout en `#FF385C`. Les rayures, elles, ne ressemblent à aucune autre barre de la
 * grille et disent « provisoire » sans qu'on ait à consulter la légende.
 */
const UNCONFIRMED_COLOUR = "#94a3b8";
const UNCONFIRMED_STRIPES =
  "repeating-linear-gradient(45deg, rgba(255,255,255,0.38) 0 3px, transparent 3px 7px)";

/** Zone scolaire du Mans — académie de Nantes. */
const ZONE_LOCALE = "B";

/**
 * Les vacances de la zone B se distinguent des deux autres.
 *
 * C'est l'information utile au ménage : quand les écoles du Mans sont fermées, la personne
 * qui vient nettoyer a ses propres enfants à la maison. Les vacances des zones A et C
 * remplissent le logement sans rien changer à sa disponibilité ; celles de la zone B, si.
 * D'où l'ambre, qui tranche sur l'émeraude des autres zones.
 *
 * On lit `zones` et **jamais** `sources` : après l'absorption d'un week-end de bascule,
 * `sources` peut contenir une zone qui n'est plus dans le libellé — y compris la B.
 *
 * Les fêtes gardent le rose sans se poser la question : Noël et le Jour de l'An concernent
 * les trois zones, la distinction n'y voudrait rien dire.
 */
function palettePeriode(band: BandePeriode) {
  if (band.type === "fete") return PALETTE_PERIODE.fete;
  return band.zones.includes(ZONE_LOCALE)
    ? PALETTE_PERIODE.vacancesLeMans
    : PALETTE_PERIODE.vacances;
}

/*
 * ⚠️ **Cinq helpers ont disparu d'ici, et l'un d'eux était faux.**
 *
 * `periodTooltip` était identique caractère pour caractère à celui d'Albiez : il est monté
 * dans `@sejour/socle/lib/calendar-lanes` avec le moteur de placement. `addMonths`,
 * `diffDays` et `formatEuro` avaient chacun leur jumeau ailleurs dans ce dépôt.
 *
 * `toDateStr(d) { return d.toISOString().split("T")[0] }` servait à savoir quel jour
 * entourer : `toISOString()` convertit en UTC, et pour un visiteur à l'est de Greenwich la
 * date recule d'un jour tôt le matin — entre minuit et 2 h à Paris l'été, la pastille du jour
 * se posait sur la veille. `formatDate` du socle compose la chaîne depuis `getFullYear` /
 * `getMonth` / `getDate` et ne passe jamais par UTC.
 */
const MONTH_NAMES = ["Janvier", "Février", "Mars", "Avril", "Mai", "Juin", "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"];
const DAY_NAMES = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"];

/* ── Types ─────────────────────────────────────────────────────────── */
/**
 * Les barres sont exprimées dans la forme qu'attend `placeSegments` : jours du mois, plus les
 * deux bornes qui disent si la barre s'arrête vraiment là ou si elle continue hors du mois.
 * Chacune ajoute ce que son rendu réclame — le canal et le caractère provisoire pour une
 * réservation, l'événement lui-même pour une barre de circuit.
 */
interface BookingSource {
  booking: BookingListEntry;
  channel: string;
  /** Réservation pas encore acquise : ardoise rayée, et absente de la vue viewer. */
  provisional: Provisional | null;
}

type BookingBar = LaneBar<BookingSource>;
type EventBar = LaneBar<LocalEvent>;

interface PopupData {
  booking: BookingListEntry;
  channel: string;
  colour: string;
  nights: number;
  /** Position de la carte sur desktop, relative au conteneur ; absente sur mobile (feuille modale). */
  anchor?: { top: number; left: number; maxHeight?: number };
}

/* ── Component ─────────────────────────────────────────────────────── */
interface BookingCalendarProps {
  bookings: BookingListEntry[];
  showPrices?: boolean;
  showChannels?: boolean;
  /** Débloque le bloc de partage voyageur (lien du guide + code de la serrure). */
  isAdmin?: boolean;
  onNotesUpdated?: (bookingId: number, notes: string) => void;
  /**
   * Les rattachements d'événement déliés à la main, en couples `<id>:<clé>` — voir
   * `lib/event-links.ts`. Vide par défaut : sans eux, l'étiquetage est celui de
   * l'heuristique seule, ce qui est l'état d'avant le bouton.
   */
  unlinkedEvents?: readonly string[];
  onEventLinkChanged?: (bookingId: number, eventKey: string, unlinked: boolean) => void;
  /**
   * État du code de chaque réservation sur la serrure (`/api/dashboard/nuki-status`). Admin
   * seulement : la page ne le passe pas en vue viewer. Absent = aucune pastille.
   */
  lockStatus?: Record<number, LockCodeStatus>;
  /**
   * Horaires convenus par réservation (`/api/dashboard/stay-status`), **admin et viewer** : la
   * personne du ménage doit lire « Départ tardif convenu à 16 h ». Absent = aucun accord.
   */
  stayHours?: Record<number, AgreedHours>;
  onStayHoursChanged?: (bookingId: number, hours: AgreedHours) => void;
  /**
   * État du départ estimé par l'observation (`/api/dashboard/stay-status`), **admin et viewer** :
   * la personne du ménage voit d'un coup d'œil si les voyageurs sont partis. Absent = rien.
   */
  departures?: Record<number, DepartureBadge>;
}

interface LockCodeStatus {
  state: "ok" | "pending" | "error";
  detail: string;
}

/** Pastille de serrure : vert = code posé, ambre = prochain passage, rouge = à regarder. */
const LOCK_DOT: Record<LockCodeStatus["state"], { colour: string; label: string }> = {
  ok: { colour: "#22c55e", label: "Serrure : code posé" },
  pending: { colour: "#f59e0b", label: "Serrure : en attente" },
  error: { colour: "#ef4444", label: "Serrure : problème" },
};

function LockDot({ status }: { status: LockCodeStatus }) {
  const dot = LOCK_DOT[status.state];
  return (
    <span
      className="mr-1 inline-block h-2 w-2 rounded-full align-middle ring-1 ring-white"
      style={{ backgroundColor: dot.colour }}
      aria-label={dot.label}
    />
  );
}

/**
 * Icône du départ, à l'extrémité « départ » de la barre, au gabarit de la pastille de serrure :
 * porte et coche vertes (partis), horloge orange (encore présents, le jour même), porte ouverte
 * rouge (partis sans verrouiller). C'est une **estimation** (phase d'observation).
 */
const DEPARTURE_ICON: Record<DepartureBadge["icon"], { colour: string; label: string }> = {
  gone: { colour: "#16a34a", label: "Voyageurs partis" },
  present: { colour: "#ea580c", label: "Voyageurs encore présents" },
  unlocked: { colour: "#dc2626", label: "Partis sans verrouiller" },
};

function DepartureMark({ badge }: { badge: DepartureBadge }) {
  const { colour, label } = DEPARTURE_ICON[badge.icon];
  return (
    <svg
      className="inline-block h-3 w-3 rounded-full bg-white p-[1px] align-[-2px] ring-1 ring-white"
      viewBox="0 0 24 24"
      fill="none"
      stroke={colour}
      strokeWidth={2.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-label={`${label} (estimation)`}
      role="img"
    >
      {badge.icon === "present" ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </>
      ) : badge.icon === "gone" ? (
        <>
          <path d="M5 21V4a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v6" />
          <path d="M3 21h11" />
          <path d="m14 17 3 3 5-6" />
        </>
      ) : (
        <>
          <path d="M5 21V4a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v17" />
          <path d="M3 21h16" />
          <path d="M5 3l8 3v15" />
        </>
      )}
    </svg>
  );
}

/* ── Notes editor (admin editable, viewer read-only) ────────────── */
function NotesEditor({
  bookingId,
  initialNotes,
  editable,
  onSaved,
}: {
  bookingId: number;
  initialNotes: string;
  editable: boolean;
  onSaved: (notes: string) => void;
}) {
  const [value, setValue] = useState(initialNotes);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<"idle" | "saved" | "error">("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const prevBookingIdRef = useRef(bookingId);

  // Reset only when opening a *different* booking — not when our own onSaved
  // bubbles up and changes initialNotes (otherwise the ✓ vert flashes off)
  useEffect(() => {
    if (prevBookingIdRef.current !== bookingId) {
      prevBookingIdRef.current = bookingId;
      setValue(initialNotes);
      setStatus("idle");
      setErrorMsg("");
    }
  }, [bookingId, initialNotes]);

  if (!editable) {
    // Viewer mode: read-only display
    if (!initialNotes.trim()) return null;
    return (
      <div className="col-span-2">
        <p className="text-xs text-gray-400">Note interne</p>
        <p className="mt-0.5 whitespace-pre-wrap rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {initialNotes}
        </p>
      </div>
    );
  }

  async function handleSave() {
    setSaving(true);
    setStatus("idle");
    setErrorMsg("");
    try {
      const res = await fetch(`/api/dashboard/bookings/${bookingId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notes: value }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      onSaved(value);
      setStatus("saved");
      setTimeout(() => setStatus("idle"), 2000);
    } catch (e) {
      setStatus("error");
      setErrorMsg(e instanceof Error ? e.message : "erreur inconnue");
    } finally {
      setSaving(false);
    }
  }

  const dirty = value !== initialNotes;

  return (
    <div className="col-span-2">
      <div className="flex items-center justify-between">
        <p className="text-xs text-gray-400">Note interne (ménage, infos…)</p>
        {status === "saved" && <span className="text-[10px] text-emerald-600">✓ enregistré</span>}
        {status === "error" && <span className="text-[10px] text-red-600">✗ erreur</span>}
      </div>
      <textarea
        value={value}
        onChange={(e) => setValue(e.target.value)}
        rows={3}
        className="mt-1 w-full resize-y rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 placeholder-amber-400 focus:border-amber-400 focus:outline-none focus:ring-1 focus:ring-amber-400"
        onClick={(e) => e.stopPropagation()}
      />
      {status === "error" && errorMsg && (
        <p className="mt-1 text-[10px] text-red-600">{errorMsg}</p>
      )}
      {dirty && (
        <div className="mt-2 flex justify-end gap-2">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setValue(initialNotes);
            }}
            disabled={saving}
            className="rounded-md px-3 py-1 text-xs text-gray-600 hover:bg-gray-100 disabled:opacity-50"
          >
            Annuler
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleSave();
            }}
            disabled={saving}
            className="rounded-md bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {saving ? "…" : "Enregistrer"}
          </button>
        </div>
      )}
    </div>
  );
}

/* ── Horaires convenus (arrivée anticipée, départ tardif) ─────────── */
/** « Arrivée anticipée à 14 h · Départ tardif convenu à 16 h », ou `null` sans accord. */
function agreedLabel(h: AgreedHours | undefined): string | null {
  if (!h) return null;
  const parts = [
    h.arrivalHour !== undefined ? `Arrivée anticipée à ${h.arrivalHour} h` : null,
    h.departureHour !== undefined ? `Départ tardif convenu à ${h.departureHour} h` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

const hourRange = (min: number, max: number) => Array.from({ length: max - min + 1 }, (_, i) => min + i);

/**
 * Les deux sélecteurs de la popup. **Admin** : modifiables, enregistrés par
 * `/api/dashboard/bookings/[id]/stay-hours` (qui refuse un départ postérieur à l'arrivée du séjour
 * suivant). **Viewer** : lecture seule, et rien du tout sans accord.
 *
 * L'accord change le chauffage, le ballon, la fenêtre du code de la serrure et les messages
 * voyageurs (`lib/stay-hours.ts`).
 */
function StayHoursEditor({
  stay,
  hours,
  neighbours,
  table,
  editable,
  onSaved,
}: {
  stay: NeighbourStay;
  hours: AgreedHours | undefined;
  neighbours: NeighbourStay[];
  table: Record<number, AgreedHours>;
  editable: boolean;
  onSaved: (hours: AgreedHours) => void;
}) {
  const [arrival, setArrival] = useState<number | undefined>(hours?.arrivalHour);
  const [departure, setDeparture] = useState<number | undefined>(hours?.departureHour);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  // La saisie est enregistrée mais la serrure n'a pas pu être recalée tout de suite.
  const [syncDeferred, setSyncDeferred] = useState(false);

  if (!editable) {
    const text = agreedLabel(hours);
    if (!text) return null;
    return (
      <div className="col-span-2">
        <p className="text-xs text-gray-400">Horaires convenus</p>
        <p className="mt-0.5 rounded-lg bg-sky-50 px-3 py-2 text-xs font-medium text-sky-900">{text}</p>
      </div>
    );
  }

  const draft: AgreedHours = {
    ...(arrival !== undefined ? { arrivalHour: arrival } : {}),
    ...(departure !== undefined ? { departureHour: departure } : {}),
  };
  // Même contrôle que la route : refus si l'arrivée suivante (ou le départ précédent) le contredit,
  // avertissement quand une rotation tombe le même jour (en rouge sous 3 h de ménage).
  const check = rotationCheck(stay, draft, neighbours, table);
  const dirty = arrival !== hours?.arrivalHour || departure !== hours?.departureHour;
  // L'accord **enregistré** est contredit par une réservation arrivée depuis (alerte
  // `stay-hours-conflict` côté synchro) : le dire tel quel, sans attendre une modification.
  const contradicted = !dirty && Boolean(check.error);

  async function save() {
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const empty = arrival === undefined && departure === undefined;
      const res = await fetch(`/api/dashboard/bookings/${stay.bookingId}/stay-hours`, {
        method: empty ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        body: empty ? undefined : JSON.stringify({ arrivalHour: arrival ?? null, departureHour: departure ?? null }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      const data = await res.json().catch(() => ({}));
      setSyncDeferred(Boolean(data.syncDeferred));
      onSaved(draft);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "erreur inconnue");
    } finally {
      setSaving(false);
    }
  }

  const select = (
    value: number | undefined,
    set: (v: number | undefined) => void,
    hoursList: number[],
    standard: number,
    label: string,
  ) => (
    <label className="flex flex-col gap-0.5 text-xs text-gray-500">
      {label}
      <select
        value={value === undefined ? "" : String(value)}
        onChange={(e) => set(e.target.value === "" ? undefined : Number(e.target.value))}
        onClick={(e) => e.stopPropagation()}
        className="rounded-md border border-gray-200 bg-white px-2 py-1 text-xs text-gray-900"
      >
        <option value="">Standard ({standard} h)</option>
        {hoursList.map((h) => (
          <option key={h} value={h}>
            {h} h
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="col-span-2">
      <div className="flex items-center justify-between">
        <p className="text-xs text-gray-400">Horaires convenus</p>
        {saved && <span className="text-[10px] text-emerald-600">✓ enregistré</span>}
      </div>
      <div className="mt-1 grid grid-cols-2 gap-2">
        {select(arrival, setArrival, hourRange(AGREED_RANGE.arrival.min, AGREED_RANGE.arrival.max), STANDARD_HOURS.arrival, "Arrivée anticipée")}
        {select(departure, setDeparture, hourRange(AGREED_RANGE.departure.min, AGREED_RANGE.departure.max), STANDARD_HOURS.departure, "Départ tardif")}
      </div>
      {check.error && (
        <p className="mt-1 text-[10px] text-red-600">
          {contradicted ? `Accord contredit par une réservation arrivée depuis : ${check.error}` : check.error}
        </p>
      )}
      {!check.error && check.warning && (
        <p className={`mt-1 text-[10px] ${check.severe ? "font-medium text-red-600" : "text-amber-700"}`}>{check.warning}</p>
      )}
      {error && <p className="mt-1 text-[10px] text-red-600">{error}</p>}
      {syncDeferred && (
        <p className="mt-1 text-[10px] text-amber-700">
          Enregistré. Le code de la serrure sera recalé au prochain passage horaire de la synchronisation.
        </p>
      )}
      {dirty && (
        <div className="mt-2 flex justify-end gap-2">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setArrival(hours?.arrivalHour);
              setDeparture(hours?.departureHour);
            }}
            disabled={saving}
            className="rounded-md px-3 py-1 text-xs text-gray-600 hover:bg-gray-100 disabled:opacity-50"
          >
            Annuler
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              save();
            }}
            disabled={saving || Boolean(check.error)}
            className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            {saving ? "…" : "Enregistrer"}
          </button>
        </div>
      )}
    </div>
  );
}

/** Repère de la barre : une petite horloge quand un horaire a été convenu. */
function AgreedHoursMark({ label }: { label: string }) {
  return (
    <svg
      className="mr-0.5 inline-block h-3 w-3 align-[-2px]"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.5}
      aria-label={label}
      role="img"
    >
      <circle cx="12" cy="12" r="9" />
      <path strokeLinecap="round" d="M12 7v5l3 2" />
    </svg>
  );
}

/* ── Étiquette d'événement, avec sa croix de déliement ───────────── */
/**
 * L'événement rattaché à une réservation, et de quoi démentir le rattachement.
 *
 * Le rattachement est une **heuristique de dates** (`findEventForStay`, marge de deux jours)
 * et elle se trompe : une semaine de chantier qui mord sur le week-end des 24 Heures se
 * retrouve étiquetée « 24h Mans ». La croix écrit le démenti, qui vaut pour le calendrier
 * **et** pour le repère des statistiques — c'est la même liste qui est lue des deux côtés.
 *
 * Le bloc reste affiché après le déliement, en gris et sans pastille : un clic malheureux se
 * rattrape sur place, et l'événement démenti reste lisible. Il disparaît pour de bon au
 * rechargement, l'heuristique n'ayant alors plus rien à proposer.
 *
 * **Le rôle restreint voit l'étiquette, jamais la croix.** Délier change des nombres qu'il ne
 * voit pas ; la route d'écriture le refuse de toute façon.
 */
function EventLink({
  bookingId,
  event,
  unlinked,
  editable,
  onChanged,
}: {
  bookingId: number;
  event: LocalEvent;
  unlinked: boolean;
  editable: boolean;
  onChanged: (unlinked: boolean) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function toggle(next: boolean) {
    setSaving(true);
    setError("");
    try {
      const res = await fetch(`/api/dashboard/bookings/${bookingId}/event-link`, {
        method: next ? "POST" : "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventKey: event.key }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      onChanged(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "erreur inconnue");
    } finally {
      setSaving(false);
    }
  }

  if (unlinked && !editable) return null;

  return (
    <div className="col-span-2">
      <p className="text-xs text-gray-400">Événement</p>
      <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
        <span
          className={
            unlinked
              ? "inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-400 line-through"
              : "inline-flex items-center rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700"
          }
        >
          {event.name}
        </span>

        {editable && !unlinked && (
          <button
            type="button"
            title="Délier — cette réservation n'a rien à voir avec cet événement"
            aria-label={`Délier de « ${event.name} »`}
            disabled={saving}
            onClick={(e) => {
              e.stopPropagation();
              toggle(true);
            }}
            className="rounded-full p-0.5 text-indigo-400 hover:bg-indigo-100 hover:text-indigo-700 disabled:opacity-50"
          >
            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        )}

        {editable && unlinked && (
          <button
            type="button"
            disabled={saving}
            onClick={(e) => {
              e.stopPropagation();
              toggle(false);
            }}
            className="text-[10px] font-medium text-gray-500 underline underline-offset-2 hover:text-gray-700 disabled:opacity-50"
          >
            {saving ? "…" : "Rétablir"}
          </button>
        )}
      </div>
      {error && <p className="mt-1 text-[10px] text-red-600">{error}</p>}
    </div>
  );
}

export default function BookingCalendar({ bookings, showPrices = true, showChannels = true, isAdmin = true, onNotesUpdated, unlinkedEvents = [], onEventLinkChanged, lockStatus, stayHours = {}, onStayHoursChanged, departures = {} }: BookingCalendarProps) {
  // Un couple {année, mois} plutôt qu'une `Date` : le calendrier public du site le fait déjà,
  // et `addMonths` du socle travaille sur ce couple — plus aucun objet `Date` à promener.
  const [month, setMonth] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [popup, setPopup] = useState<PopupData | null>(null);
  // Messages au voyageur repliés par défaut : dépliés, ils faisaient déborder la fenêtre vers le bas
  // (2026-11-16). Ouverts pour une seule réservation à la fois, refermés en changeant de séjour.
  const [messagesOpenFor, setMessagesOpenFor] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Close popup on click outside
  useEffect(() => {
    if (!popup) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest("[data-popup]") && !target.closest("[data-bar]")) {
        setPopup(null);
      }
    };
    document.addEventListener("click", handler);
    return () => document.removeEventListener("click", handler);
  }, [popup]);

  const year = month.year;
  const mo = month.month;
  const dayCount = daysInMonth(year, mo);
  // Jour de la semaine du 1er, lundi = 0.
  const firstDow = firstDayOfMonth(year, mo);

  const firstDateStr = `${year}-${String(mo + 1).padStart(2, "0")}-01`;
  const lastDateStr = `${year}-${String(mo + 1).padStart(2, "0")}-${String(dayCount).padStart(2, "0")}`;

  /* ── Compute bars for visible bookings ───────────────────────────── */
  const bars: BookingBar[] = useMemo(() => {
    return bookings
      .filter((b) => {
        // Booking overlaps the month if arrival < end-of-month AND departure > start-of-month
        return b.arrival <= lastDateStr && b.departure > firstDateStr;
      })
      // Ni une demande ni une option n'existent pour le rôle viewer. Le vrai filtre est
      // côté serveur, dans /api/dashboard/bookings : la réponse ne les porte déjà plus.
      // Celui-ci reste comme seconde ceinture, et sert la « vue viewer » de l'admin, qui
      // prévisualise avec des données complètes.
      .filter((b) => isAdmin || provisionalKind(b.status) === null)
      .map((b) => {
        const channel = normalizeChannel(b.referer, b.channel);
        const provisional = provisionalKind(b.status);
        const guests = b.numAdult + b.numChild;
        // Comparaisons de chaînes ISO, plus d'objets `Date` : le jour de départ est inclus
        // dans la barre, où il n'occupe que la moitié gauche de sa case.
        const startsHere = b.arrival >= firstDateStr;
        const endsHere = b.departure <= lastDateStr;
        const startDay = startsHere ? Number(b.arrival.slice(8, 10)) : 1;
        const endDay = endsHere ? Number(b.departure.slice(8, 10)) : dayCount;

        return {
          source: { booking: b, channel, provisional },
          colour: provisional
            ? UNCONFIRMED_COLOUR
            : showChannels
              ? (CHANNEL_COLORS[channel] ?? "#9ca3af")
              : "#FF385C",
          startDay,
          endDay: Math.max(startDay, endDay),
          startsHere,
          endsHere,
          label: label(b, guests),
        };
      })
      .sort((a, b) => a.startDay - b.startDay);
    // `isAdmin` et `showChannels` sont bien des dépendances : ils décident quelles
    // réservations entrent dans la liste et de quelle couleur. Sans eux, basculer en
    // « Vue viewer » gardait les barres du rendu précédent — les couleurs de canal
    // restaient affichées, et les réservations à confirmer avec.
  }, [bookings, firstDateStr, lastDateStr, dayCount, isAdmin, showChannels]);

  /* ── Build weeks (rows) with booking bar assignments ──────────── */
  const totalCells = firstDow + dayCount;
  const weeks = Math.ceil(totalCells / 7);

  /*
   * Le placement en lanes vient du socle. Il était écrit ici **deux fois en ligne** — une
   * fois pour les réservations, une fois pour les événements — puis regroupé par semaine par
   * un second `useMemo` qui recalculait les mêmes bornes pour retrouver, par recherche
   * linéaire, le segment qu'il venait de produire. `placeSegments` rend directement la carte
   * par semaine : les deux `useMemo` et leur recherche disparaissent.
   */
  const placementsByWeek = useMemo(
    () => placeSegments(bars, firstDow, "half-day"),
    [bars, firstDow],
  );

  /* ── Compute event bars (Le Mans events, indigo) ─────────────────── */
  const eventBars: EventBar[] = useMemo(() => {
    return LE_MANS_EVENTS
      .filter((ev) => ev.start <= lastDateStr && ev.end >= firstDateStr)
      .map((ev) => {
        const startsHere = ev.start >= firstDateStr;
        const endsHere = ev.end <= lastDateStr;
        const startDay = startsHere ? Number(ev.start.slice(8, 10)) : 1;
        const endDay = endsHere ? Number(ev.end.slice(8, 10)) : dayCount;
        return {
          source: ev,
          colour: EVENT_LINE,
          startDay,
          endDay: Math.max(startDay, endDay),
          startsHere,
          endsHere,
          label: shortEventLabel(ev),
        };
      })
      .sort((a, b) => a.startDay - b.startDay);
  }, [firstDateStr, lastDateStr, dayCount]);

  /* ── Compute school-holiday bands (vacances scolaires + fêtes) ───── */
  /*
   * Une seule ligne suffit, et `placeSegments` la rend : `bandesPeriodes` a déjà fusionné les
   * zones d'une même période (« Noël A+B+C ») et découpé aux jours où la composition change
   * (« Hiver A » → « Hiver A+B »), donc deux bandes ne se chevauchent jamais et toutes
   * retombent sur la ligne 0 — contrairement aux événements du circuit, qui peuvent être
   * simultanés et réclament de vraies lanes.
   *
   * Les bandes se relaient en demi-journées, comme deux séjours dont l'un part le jour où
   * l'autre arrive : une composition prend effet à la moitié de son premier jour et cesse à
   * la moitié du jour où elle change. D'où une fin portée au *lendemain* du dernier jour de
   * la composition, et la granularité `half-day`.
   */
  const periodSegmentsByWeek = useMemo(() => {
    const bars = bandesPeriodes(PERIODES, firstDateStr, lastDateStr).map((band) => {
      // Hors du mois, le jour de transition n'est pas dessinable : la bande court alors
      // jusqu'au bord droit, où elle vaut pour toute la dernière journée.
      const transitionInMonth = band.fin < lastDateStr;
      const palette = palettePeriode(band);
      return {
        source: band,
        colour: palette.line,
        label: band.libelle,
        startDay: Number(band.debut.slice(8, 10)),
        endDay: transitionInMonth ? Number(band.fin.slice(8, 10)) + 1 : dayCount,
        startsHere: band.debutReel,
        endsHere: transitionInMonth,
      };
    });
    return placeSegments(bars, firstDow, "half-day");
  }, [firstDateStr, lastDateStr, dayCount, firstDow]);

  /*
   * Les événements, eux, tiennent sur des cases pleines : ils occupent des journées
   * entières, là où une réservation libère la maison le matin de son départ. Un événement
   * d'un seul jour — « Marathon », une réunion hippique — se réduirait d'ailleurs à rien si
   * on lui retirait une demi-case de chaque côté.
   */
  const eventPlacementsByWeek = useMemo(
    () => placeSegments(eventBars, firstDow, "full-day"),
    [eventBars, firstDow],
  );

  function handleBarClick(seg: Segment<BookingSource>, e: React.MouseEvent) {
    e.stopPropagation();
    // Mesuré ici, au clic, et non au rendu : React interdit de lire une ref pendant le rendu.
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const container = containerRef.current;
    let anchor: PopupData["anchor"];
    if (window.innerWidth >= 1024 && container) {
      const cr = container.getBoundingClientRect();
      anchor = {
        top: Math.min(rect.bottom - cr.top + 8, container.clientHeight - 40),
        left: Math.max(0, Math.min(rect.left - cr.left, container.clientWidth - 288)),
        // Hauteur bornée à l'écran sous la barre (défilement interne), jamais moins de 320 px :
        // la fenêtre débordait vers le bas, hors du cadre (2026-11-16).
        maxHeight: Math.max(320, window.innerHeight - rect.bottom - 24),
      };
    }
    setPopup({
      booking: seg.source.booking,
      channel: seg.source.channel,
      colour: seg.colour,
      nights: nightsBetween(seg.source.booking.arrival, seg.source.booking.departure),
      anchor,
    });
  }

  return (
    <div ref={containerRef} className="relative">
      {/* Header: month navigation */}
      <div className="mb-6 flex items-center justify-between">
        <button
          onClick={() => setMonth((m) => addMonths(m.year, m.month, -1))}
          className="rounded-lg border border-gray-200 p-2 text-gray-600 hover:bg-gray-50"
        >
          <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
          </svg>
        </button>
        <h2 className="text-lg font-semibold text-gray-900">
          {MONTH_NAMES[mo]} {year}
        </h2>
        <button
          onClick={() => setMonth((m) => addMonths(m.year, m.month, 1))}
          className="rounded-lg border border-gray-200 p-2 text-gray-600 hover:bg-gray-50"
        >
          <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
        </button>
      </div>

      {/* Day names header */}
      <div className="grid grid-cols-7 border-b border-gray-300 pb-2">
        {DAY_NAMES.map((d) => (
          <div key={d} className="text-center text-xs font-medium text-gray-500">
            {d}
          </div>
        ))}
      </div>

      {/* Weeks */}
      {Array.from({ length: weeks }, (_, w) => {
        const weekBars = placementsByWeek.get(w) ?? [];
        const barRows = laneCount(weekBars);
        const weekPeriods = periodSegmentsByWeek.get(w) ?? [];
        const weekEvents = eventPlacementsByWeek.get(w) ?? [];
        const eventRows = laneCount(weekEvents);

        return (
          <div key={w} className={WEEK_GRID.row}>
            {/*
             * Filets de colonnes, en position absolue et non sur les cases : une case ne
             * couvre que la ligne des numéros, et le trait s'arrêtait donc avant les barres
             * — impossible d'aligner à l'œil la fin d'un séjour sur son jour. Hors flux, la
             * couche traverse toute la hauteur de la semaine. Elle ne peut pas être faite
             * d'éléments de grille étendus sur `grid-row: 1 / -1` : le placement automatique
             * refuse les cellules déjà occupées et repousserait les sept cases en deuxième
             * ligne. Placée *avant* les barres dans le DOM, elle passe au-dessus des fonds
             * de cases et en dessous des séjours : les filets ne coupent aucune pilule.
             */}
            <div className="pointer-events-none absolute inset-0 grid grid-cols-7" aria-hidden>
              {Array.from({ length: 7 }, (_, col) => (
                <div key={col} className={col < 6 ? WEEK_GRID.columnRule : ""} />
              ))}
            </div>

            {/* Day number row */}
            {Array.from({ length: 7 }, (_, col) => {
              const dayIdx = w * 7 + col - firstDow;
              const day = dayIdx + 1;
              const isInMonth = day >= 1 && day <= dayCount;
              const today = formatDate(new Date());
              const cellDate = isInMonth ? `${year}-${String(mo + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}` : "";
              const isToday = cellDate === today;

              return (
                <div
                  key={col}
                  className={`relative min-h-[2.5rem] px-1.5 pt-1 ${!isInMonth ? "bg-gray-50/50" : ""}`}
                >
                  {isInMonth && (
                    <span
                      className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs ${
                        isToday
                          ? "bg-primary font-bold text-white"
                          : "text-gray-700"
                      }`}
                    >
                      {day}
                    </span>
                  )}
                </div>
              );
            })}

            {/* Vacances scolaires et fêtes — au-dessus des événements : les bandes durent
                des semaines, les événements des jours, les séjours des nuits. Du plus large
                au plus précis en descendant vers les réservations. */}
            {weekPeriods.length > 0 && (
              <div className="col-span-7 px-0.5 pt-0.5">
                <div className="relative mt-0.5 h-[1.15rem]">
                  {weekPeriods.map((ps) => {
                    const cellW = 100 / 7;
                    const halfCell = cellW / 2;
                    // Mêmes demi-cellules que les séjours : une composition qui cesse
                    // n'occupe que la moitié gauche de son jour de bascule, celle qui prend
                    // le relais que la moitié droite.
                    const insetStart = ps.startsHere ? halfCell : 0;
                    const insetEnd = ps.endsHere ? halfCell : 0;
                    return (
                      <div
                        key={`${ps.source.debut}-${ps.startCol}`}
                        className="absolute top-0 h-full"
                        style={{
                          left: `${ps.startCol * cellW + insetStart}%`,
                          width: `${(ps.endCol - ps.startCol + 1) * cellW - insetStart - insetEnd}%`,
                        }}
                        title={periodTooltip(ps.source)}
                      >
                        <div
                          className="truncate px-1 text-left text-[10px] font-semibold uppercase leading-[0.85rem] tracking-wide"
                          style={{ color: palettePeriode(ps.source).text }}
                        >
                          {ps.isFirstSegment && ps.label}
                        </div>
                        {/* Les 3 px de retrait s'ajoutent à la demi-cellule : sans eux les
                            deux filets se toucheraient pile au milieu du samedi de bascule
                            et n'en feraient qu'un. */}
                        <div
                          className="h-[3px] rounded-full"
                          style={{
                            backgroundColor: ps.colour,
                            marginLeft: ps.startsHere ? 3 : 0,
                            marginRight: ps.endsHere ? 3 : 0,
                          }}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Event bars (indigo) */}
            {eventRows > 0 && (
              <div className="col-span-7 px-0.5 pt-0.5">
                {Array.from({ length: eventRows }, (_, lane) => {
                  const laneEvents = weekEvents.filter((e) => e.row === lane);
                  return (
                    <div key={lane} className="relative mt-0.5 h-[1.15rem]">
                      {laneEvents.map((ep) => {
                        const cellW = 100 / 7;
                        const left = `${ep.startCol * cellW}%`;
                        const width = `${(ep.endCol - ep.startCol + 1) * cellW}%`;
                        return (
                          <div
                            key={`${ep.source.name}-${ep.source.start}-${ep.startCol}`}
                            className="absolute top-0 h-full"
                            style={{ left, width }}
                            title={ep.source.name}
                          >
                            {/* Le libellé n'apparaît que sur le premier segment ; les
                                semaines suivantes ne portent que le filet, à la même
                                hauteur. */}
                            <div
                              className="truncate px-1 text-left text-[10px] font-semibold uppercase leading-[0.85rem] tracking-wide"
                              style={{ color: EVENT_TEXT }}
                            >
                              {ep.isFirstSegment && ep.label}
                            </div>
                            {/* Le filet se retire de 3 px du côté où l'événement s'arrête
                                vraiment, et file jusqu'au bord de la semaine quand il
                                continue : c'est ce qui remplace l'arrondi des pilules, et
                                ce qui empêche deux événements qui se suivent — « Classic »
                                puis « 24h Rollers » début juillet — de n'en faire qu'un. */}
                            <div
                              className="h-[3px] rounded-full"
                              style={{
                                backgroundColor: ep.colour,
                                marginLeft: ep.startsHere ? 3 : 0,
                                marginRight: ep.endsHere ? 3 : 0,
                              }}
                            />
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Booking bar rows */}
            {barRows > 0 && (
              <div className={WEEK_GRID.barsBlock}>
                {Array.from({ length: barRows }, (_, lane) => {
                  const laneBars = weekBars.filter((b) => b.row === lane);
                  return (
                    <div key={lane} className="relative mt-0.5 h-6">
                      {laneBars.map((seg) => {
                        const bp = seg.source;
                        const lock = isAdmin ? lockStatus?.[bp.booking.id] : undefined;
                        const agreed = agreedLabel(stayHours[bp.booking.id]);
                        // Icône du départ : sur le dernier segment seulement, côté « départ ».
                        const departure = seg.endsHere ? departures[bp.booking.id] : undefined;
                        const cellW = 100 / 7; // width of one cell in %
                        const halfCell = cellW / 2;
                        // Half-cell inset on arrival day, half-cell trim on departure day
                        const insetStart = seg.startsHere ? halfCell : 0;
                        const insetEnd = seg.endsHere ? halfCell : 0;
                        const left = `${seg.startCol * cellW + insetStart}%`;
                        const width = `${(seg.endCol - seg.startCol + 1) * cellW - insetStart - insetEnd}%`;

                        return (
                          <button
                            key={`${bp.booking.id}-${seg.startCol}`}
                            data-bar
                            onClick={(e) => handleBarClick(seg, e)}
                            className={`absolute top-0 h-full cursor-pointer overflow-hidden truncate px-1.5 text-left text-[11px] font-medium text-white transition-opacity hover:opacity-90 ${departure ? "pr-5" : ""} ${roundedEnds(
                              seg.startsHere,
                              seg.endsHere,
                            )}`}
                            style={{
                              left,
                              width,
                              backgroundColor: seg.colour,
                              // Les rayures se superposent à l'aplat : la couleur seule ne
                              // suffit pas à dire « provisoire » dans une grille qui a déjà
                              // un canal « Autre » en gris.
                              backgroundImage: bp.provisional ? UNCONFIRMED_STRIPES : undefined,
                            }}
                            title={[
                              bp.provisional === "held"
                                ? `Option — dates tenues (${bp.booking.status})`
                                : bp.provisional === "unconfirmed"
                                  ? `À confirmer (${bp.booking.status})`
                                  : null,
                              seg.label,
                              lock ? `${LOCK_DOT[lock.state].label} — ${lock.detail}` : null,
                              agreed,
                              departure?.line,
                              bp.booking.notes ? `📝 ${bp.booking.notes}` : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          >
                            {lock && <LockDot status={lock} />}
                            {agreed && <AgreedHoursMark label={agreed} />}
                            {bp.provisional && (
                              <span
                                className="inline font-bold"
                                aria-label={bp.provisional === "held" ? "Option" : "À confirmer"}
                              >
                                {PROVISIONAL_MARK[bp.provisional]}
                              </span>
                            )}
                            {bp.booking.notes && (
                              <span className="inline" aria-label="Note interne">📝</span>
                            )}
                            {seg.isFirstSegment && (
                              <span className="hidden sm:inline">
                                {bp.provisional || bp.booking.notes ? " " : ""}
                                {seg.label}
                              </span>
                            )}
                            {departure && (
                              <span className="absolute right-1 top-1/2 -translate-y-1/2 leading-none">
                                <DepartureMark badge={departure} />
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}

      {/* Legend — l'événement y figure quel que soit le rôle : les filets sont apparus
          dans la grille, ils doivent être nommés même quand les canaux sont masqués. */}
      <div className="mt-4 flex flex-wrap gap-4">
        <div className="flex items-center gap-1.5 text-xs text-gray-500">
          <span
            className="inline-block h-[3px] w-6 rounded-full"
            style={{ backgroundColor: EVENT_LINE }}
          />
          Événement circuit
        </div>
        <div className="flex items-center gap-1.5 text-xs text-gray-500">
          <span
            className="inline-block h-[3px] w-6 rounded-full"
            style={{ backgroundColor: PALETTE_PERIODE.vacancesLeMans.line }}
          />
          Vacances Le Mans (zone B)
        </div>
        <div className="flex items-center gap-1.5 text-xs text-gray-500">
          <span
            className="inline-block h-[3px] w-6 rounded-full"
            style={{ backgroundColor: PALETTE_PERIODE.vacances.line }}
          />
          Vacances zones A / C
        </div>
        <div className="flex items-center gap-1.5 text-xs text-gray-500">
          <span
            className="inline-block h-[3px] w-6 rounded-full"
            style={{ backgroundColor: PALETTE_PERIODE.fete.line }}
          />
          Fêtes
        </div>
        {isAdmin &&
          (
            [
              ["unconfirmed", "À confirmer (?)"],
              ["held", "Option, dates tenues (OPTION)"],
            ] as const
          ).map(([kind, libelle]) => (
            <div key={kind} className="flex items-center gap-1.5 text-xs text-gray-500">
              <span
                className="inline-block h-3 w-3 rounded"
                style={{
                  backgroundColor: UNCONFIRMED_COLOUR,
                  backgroundImage: UNCONFIRMED_STRIPES,
                }}
              />
              {libelle}
            </div>
          ))}
        {showChannels &&
          Object.entries(CHANNEL_COLORS).map(([name, colour]) => (
            <div key={name} className="flex items-center gap-1.5 text-xs text-gray-500">
              <span className="inline-block h-3 w-3 rounded" style={{ backgroundColor: colour }} />
              {name}
            </div>
          ))}
      </div>

      {/* Popup — bottom-sheet on mobile, floating card on desktop */}
      {popup && (
        <>
          {/* Backdrop */}
          <div
            className="fixed inset-0 z-40 bg-black/30"
            onClick={() => setPopup(null)}
          />
          <div
            data-popup
            className="fixed left-1/2 top-1/2 z-50 max-h-[calc(100vh-2rem)] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl bg-white p-5 shadow-xl lg:inset-auto lg:absolute lg:left-auto lg:top-auto lg:w-72 lg:translate-x-0 lg:translate-y-0 lg:overflow-y-auto lg:rounded-xl lg:p-4 lg:ring-1 lg:ring-gray-200"
            style={popup.anchor}
          >
            <div className="mb-4 flex items-start justify-between gap-3">
              <div className="flex items-start gap-2">
                {showChannels && <span className="mt-1.5 inline-block h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: popup.colour }} />}
                <div>
                  {showPrices && popup.booking.title && (
                    <p className="text-xs font-medium uppercase tracking-wide text-indigo-600">
                      {popup.booking.title}
                    </p>
                  )}
                  <h4 className="text-base font-semibold text-gray-900">
                    {popup.booking.firstName} {popup.booking.lastName}
                  </h4>
                  {showPrices && (popup.booking.email || popup.booking.mobile || popup.booking.phone) && (
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-gray-500">
                      {popup.booking.email && (
                        <a
                          href={`mailto:${popup.booking.email}`}
                          className="hover:text-indigo-600"
                          onClick={(e) => e.stopPropagation()}
                        >
                          ✉ {popup.booking.email}
                        </a>
                      )}
                      {(popup.booking.mobile || popup.booking.phone) && (
                        <a
                          href={`tel:${popup.booking.mobile || popup.booking.phone}`}
                          className="hover:text-indigo-600"
                          onClick={(e) => e.stopPropagation()}
                        >
                          ☏ {popup.booking.mobile || popup.booking.phone}
                        </a>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <button onClick={() => setPopup(null)} className="shrink-0 rounded-full p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600">
                <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            {/* Le statut ne s'affiche que s'il vaut la peine d'être dit : une réservation
                confirmée est le cas normal, l'annoncer noierait celle qui ne l'est pas. */}
            {provisionalKind(popup.booking.status) && (
              <p className="mb-3 rounded-lg bg-slate-100 px-3 py-2 text-xs font-medium text-slate-700">
                {provisionalKind(popup.booking.status) === "held"
                  ? "Option — les dates sont tenues, l'affaire n'est pas faite."
                  : "À confirmer — rien n'est vendu à ce stade."}{" "}
                Statut Beds24 « {popup.booking.status} ». Elle n&apos;apparaît ni dans les
                revenus, ni dans la taxe de séjour, ni sur le planning du rôle viewer, et
                n&apos;y entrera qu&apos;en passant en « confirmed ».
              </p>
            )}

            <div className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <p className="text-xs text-gray-400">Dates</p>
                <p className="mt-0.5 font-medium text-gray-900">
                  {new Date(popup.booking.arrival).toLocaleDateString("fr-FR", { day: "numeric", month: "short" })}
                  {" → "}
                  {new Date(popup.booking.departure).toLocaleDateString("fr-FR", { day: "numeric", month: "short" })}
                </p>
                <p className="text-xs text-gray-400">
                  {popup.nights} nuit{popup.nights > 1 ? "s" : ""}
                  {popup.booking.arrivalTime && ` · arr. ${popup.booking.arrivalTime}`}
                </p>
              </div>

              <div>
                <p className="text-xs text-gray-400">Voyageurs</p>
                <p className="mt-0.5 font-medium text-gray-900">
                  {popup.booking.numAdult} adulte{popup.booking.numAdult > 1 ? "s" : ""}
                </p>
                {popup.booking.numChild > 0 && (
                  <p className="text-xs text-gray-400">{popup.booking.numChild} enfant{popup.booking.numChild > 1 ? "s" : ""}</p>
                )}
              </div>

              {/* `price` est absent du DTO servi au rôle restreint : le `?? 0` n'est pas une
                  valeur de repli mais la trace que ce bloc ne s'affiche jamais sans lui. */}
              {showPrices && popup.booking.price !== undefined && (
                <div>
                  <p className="text-xs text-gray-400">Montant</p>
                  <p className="mt-0.5 font-medium text-gray-900">{chartEuro(popup.booking.price)}</p>
                </div>
              )}

              {showChannels && (
                <div>
                  <p className="text-xs text-gray-400">Canal</p>
                  <p className="mt-0.5 font-medium text-gray-900">{popup.channel}</p>
                </div>
              )}

              {(() => {
                // `findEventForStay` et non `eventForStay` : c'est le seul endroit qui veut
                // l'événement proposé par l'heuristique **même quand il a été délié**, pour
                // pouvoir l'afficher barré et offrir « Rétablir ». Partout ailleurs, c'est
                // `eventForStay` qui tranche.
                const event = findEventForStay(
                  LE_MANS_EVENTS,
                  popup.booking.arrival,
                  popup.booking.departure,
                );
                if (!event) return null;
                return (
                  <EventLink
                    key={eventLinkRef(popup.booking.id, event.key)}
                    bookingId={popup.booking.id}
                    event={event}
                    unlinked={unlinkedEvents.includes(eventLinkRef(popup.booking.id, event.key))}
                    editable={isAdmin}
                    onChanged={(unlinked) =>
                      onEventLinkChanged?.(popup.booking.id, event.key, unlinked)
                    }
                  />
                );
              })()}

              {popup.channel === "Direct" && popup.booking.comments && popup.booking.comments.trim() && (
                <div className="col-span-2">
                  <p className="text-xs text-gray-400">Remarque voyageur</p>
                  <p className="mt-0.5 whitespace-pre-wrap rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-900">
                    {popup.booking.comments}
                  </p>
                </div>
              )}

              {/* État du départ, estimé : visible du viewer (la personne du ménage). */}
              {departures[popup.booking.id] && (
                <div className="col-span-2 flex items-start gap-2 text-xs text-gray-600">
                  <span className="mt-0.5">
                    <DepartureMark badge={departures[popup.booking.id]} />
                  </span>
                  <span>{departures[popup.booking.id].line}</span>
                </div>
              )}

              {isAdmin && lockStatus?.[popup.booking.id] && (
                <div className="col-span-2 flex items-start gap-2 text-xs text-gray-600">
                  <span className="mt-0.5">
                    <LockDot status={lockStatus[popup.booking.id]} />
                  </span>
                  <span>
                    <span className="font-medium">{LOCK_DOT[lockStatus[popup.booking.id].state].label}</span>
                    {" — "}
                    {lockStatus[popup.booking.id].detail}
                  </span>
                </div>
              )}

              {isAdmin && (
                <GuestShareBlock
                  bookingId={popup.booking.id}
                  firstName={popup.booking.firstName}
                  country={popup.booking.country}
                />
              )}

              {isAdmin && popup.booking.id > 0 && (
                <PaymentLinksBlock
                  key={`payment-links-${popup.booking.id}`}
                  bookingId={popup.booking.id}
                  departure={popup.booking.departure}
                  hasAgreedDeparture={stayHours[popup.booking.id]?.departureHour != null}
                />
              )}

              {/* Messages automatiques de ce séjour : envoyés, prévus, bloqués. Réservations Beds24 seulement. */}
              {isAdmin && popup.booking.id > 0 && (
                <div>
                  <button
                    type="button"
                    onClick={() => setMessagesOpenFor((id) => (id === popup.booking.id ? null : popup.booking.id))}
                    aria-expanded={messagesOpenFor === popup.booking.id}
                    className="flex w-full items-center justify-between rounded-lg border border-gray-200 px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-gray-500 hover:bg-gray-50"
                  >
                    <span>Messages au voyageur</span>
                    <span aria-hidden="true">{messagesOpenFor === popup.booking.id ? "▾" : "▸"}</span>
                  </button>
                  {messagesOpenFor === popup.booking.id && (
                    <div className="mt-2">
                      <GuestMessagesBookingPanel
                        bookingId={popup.booking.id}
                        accent="#334155"
                        endpoint="/api/dashboard/messages"
                        previewEndpoint="/api/dashboard/messages/apercu"
                        sendEndpoint="/api/dashboard/messages/envoyer"
                      />
                    </div>
                  )}
                </div>
              )}

              {popup.booking.id > 0 && (
                <StayHoursEditor
                  key={`stay-hours-${popup.booking.id}`}
                  stay={{ bookingId: popup.booking.id, arrival: popup.booking.arrival, departure: popup.booking.departure }}
                  hours={stayHours[popup.booking.id]}
                  // Même définition que la route et la synchro : voisins vendus (`countsAsSold`).
                  neighbours={rotationNeighbours(
                    { bookingId: popup.booking.id, arrival: popup.booking.arrival, departure: popup.booking.departure },
                    bookings,
                  )}
                  table={stayHours}
                  editable={isAdmin}
                  onSaved={(hours) => onStayHoursChanged?.(popup.booking.id, hours)}
                />
              )}

              <NotesEditor
                bookingId={popup.booking.id}
                initialNotes={popup.booking.notes ?? ""}
                editable={showPrices}
                onSaved={(newNotes) => {
                  setPopup((p) => (p ? { ...p, booking: { ...p.booking, notes: newNotes } } : p));
                  onNotesUpdated?.(popup.booking.id, newNotes);
                }}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
