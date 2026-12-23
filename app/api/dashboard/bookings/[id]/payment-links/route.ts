import { NextRequest, NextResponse } from "next/server";
import { guard } from "@/lib/auth";
import { getBookingById } from "@/lib/beds24";
import { PROPERTY_ID } from "@/lib/beds24-property";
import { hasRedis } from "@/lib/redis";
import {
  createPaymentLink,
  deactivatePaymentLink,
  hasPaymentLinksKey,
  listPaymentLinks,
  readStoredLinks,
  validateLinkInput,
} from "@/lib/stripe-links";
import { isExcludedStatus } from "@sejour/socle/lib/booking-status";

/**
 * Liens de paiement Stripe d'une réservation (`lib/stripe-links.ts`) : lister avec leur état
 * (`GET`), créer (`POST { label, amount, kind? }`, montant en euros), désactiver
 * (`DELETE ?link=plink_…`).
 *
 * **Admin seulement** (`guard.denyNonAdmin`) : le proxy laisse passer le viewer sous
 * `/api/dashboard/bookings`, la garde est donc ici. Écritures : même origine et JSON exigés,
 * comme `stay-hours`. Création : réservation de la maison (303771), ni annulée ni bloquée (404).
 * Sans Redis ou sans `STRIPE_PAYMENT_LINKS_KEY` : 503, **sans aucun appel Stripe**.
 * Rien du voyageur dans la réponse ni les journaux.
 */
async function parseId(params: Promise<{ id: string }>): Promise<number | null> {
  const { id: idStr } = await params;
  const id = Number(idStr);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function sameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  try {
    return !!origin && new URL(origin).host === request.nextUrl.host;
  } catch {
    return false;
  }
}

function unavailable(): NextResponse | null {
  if (!hasRedis()) return NextResponse.json({ error: "Stockage indisponible." }, { status: 503 });
  if (!hasPaymentLinksKey()) {
    return NextResponse.json({ error: "Clé Stripe des liens absente (STRIPE_PAYMENT_LINKS_KEY)." }, { status: 503 });
  }
  return null;
}

async function admit(
  req: NextRequest,
  params: Promise<{ id: string }>,
  write: boolean,
): Promise<NextResponse | number> {
  const refus = await guard.denyNonAdmin(req);
  if (refus) return refus;
  if (write && !sameOrigin(req)) return NextResponse.json({ error: "Origine refusée." }, { status: 403 });
  const id = await parseId(params);
  if (id === null) return NextResponse.json({ error: "Identifiant de réservation invalide" }, { status: 400 });
  return id;
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admitted = await admit(req, params, false);
  if (admitted instanceof NextResponse) return admitted;
  const down = unavailable();
  if (down) return down;
  try {
    return NextResponse.json({ links: await listPaymentLinks(admitted) });
  } catch (e) {
    console.error("[payment-links] lecture impossible :", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Lecture impossible" }, { status: 500 });
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admitted = await admit(req, params, true);
  if (admitted instanceof NextResponse) return admitted;
  const id = admitted;
  if (!req.headers.get("content-type")?.includes("application/json")) {
    return NextResponse.json({ error: "JSON attendu." }, { status: 415 });
  }
  const parsed = validateLinkInput(await req.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const down = unavailable();
  if (down) return down;

  try {
    const booking = await getBookingById(id, { fresh: true });
    if (!booking || booking.propertyId !== PROPERTY_ID || isExcludedStatus(booking.status)) {
      return NextResponse.json({ error: "Réservation introuvable" }, { status: 404 });
    }
    const link = await createPaymentLink({ bookingId: id, ...parsed.value });
    return NextResponse.json({ ok: true, link: { ...link, status: "open" } });
  } catch (e) {
    console.error("[payment-links] création impossible :", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Création du lien impossible" }, { status: 502 });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admitted = await admit(req, params, true);
  if (admitted instanceof NextResponse) return admitted;
  const id = admitted;
  const linkId = req.nextUrl.searchParams.get("link") ?? "";
  if (!/^plink_[A-Za-z0-9]+$/.test(linkId)) return NextResponse.json({ error: "Lien invalide." }, { status: 400 });
  const down = unavailable();
  if (down) return down;

  try {
    const link = (await readStoredLinks(id)).find((l) => l.id === linkId);
    if (!link) return NextResponse.json({ error: "Lien introuvable" }, { status: 404 });
    await deactivatePaymentLink(id, link);
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[payment-links] désactivation impossible :", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Désactivation impossible" }, { status: 502 });
  }
}
