import Stripe from "stripe";
import { getRedis, redisKey } from "@/lib/redis";

/**
 * Liens de paiement Stripe d'une réservation (supplément : départ tardif, lit d'appoint…).
 *
 * **Clé dédiée** `STRIPE_PAYMENT_LINKS_KEY` (clé restreinte : Products, Prices, Payment Links en
 * écriture, Checkout Sessions en lecture). Jamais de repli sur `STRIPE_SECRET_KEY`, la clé de
 * lecture des factures (`lib/stripe.ts`) : un privilège par usage, comme les voies Beds24.
 *
 * Chaque lien n'accepte **qu'un paiement** (`restrictions.completed_sessions.limit = 1`) et porte
 * `metadata.bookingId` et `metadata.kind`, recopiées sur le paiement : il apparaît dans
 * `/dashboard/invoices` avec sa description, et se facture comme les autres.
 *
 * Les liens d'une réservation sont rangés dans Redis, hachage `barbusse:payment-links:<id>`, un
 * champ par lien. L'état « payé » se relit chez Stripe à chaque affichage, il n'est pas stocké.
 * Rien du voyageur (nom, e-mail) n'est demandé, gardé ni rendu.
 */

export type LinkKind = "late-checkout" | "other";

export interface StoredPaymentLink {
  id: string;
  url: string;
  label: string;
  amountCents: number;
  kind: LinkKind;
  createdAt: string; // ISO
  active: boolean;
}

export type LinkStatus = "paid" | "open" | "inactive" | "unknown";

export interface PaymentLinkView extends StoredPaymentLink {
  status: LinkStatus;
  paidAt?: string; // ISO
}

export const AMOUNT_MIN_EUR = 1;
export const AMOUNT_MAX_EUR = 2000;
export const LABEL_MIN = 3;
export const LABEL_MAX = 80;

export function hasPaymentLinksKey(): boolean {
  return Boolean(process.env.STRIPE_PAYMENT_LINKS_KEY);
}

let client: Stripe | null = null;
function stripe(): Stripe {
  if (!client) {
    const key = process.env.STRIPE_PAYMENT_LINKS_KEY;
    if (!key) throw new Error("STRIPE_PAYMENT_LINKS_KEY is not set");
    client = new Stripe(key);
  }
  return client;
}

/** Saisie du formulaire : libellé et montant en euros (deux décimales au plus). */
export function validateLinkInput(
  body: unknown,
): { ok: true; value: { label: string; amountCents: number; kind: LinkKind } } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Corps invalide." };
  const { label, amount, kind } = body as Record<string, unknown>;
  if (typeof label !== "string") return { ok: false, error: "Libellé manquant." };
  const clean = label.replace(/\s+/g, " ").trim();
  if (clean.length < LABEL_MIN || clean.length > LABEL_MAX) {
    return { ok: false, error: `Libellé de ${LABEL_MIN} à ${LABEL_MAX} caractères.` };
  }
  if (typeof amount !== "number" || !Number.isFinite(amount)) return { ok: false, error: "Montant invalide." };
  const cents = Math.round(amount * 100);
  if (Math.abs(cents - amount * 100) > 1e-6) return { ok: false, error: "Deux décimales au plus." };
  if (amount < AMOUNT_MIN_EUR || amount > AMOUNT_MAX_EUR) {
    return { ok: false, error: `Montant de ${AMOUNT_MIN_EUR} à ${AMOUNT_MAX_EUR} €.` };
  }
  if (kind !== undefined && kind !== "late-checkout" && kind !== "other") return { ok: false, error: "Type inconnu." };
  return { ok: true, value: { label: clean, amountCents: cents, kind: (kind as LinkKind | undefined) ?? "other" } };
}

const storeKey = (bookingId: number) => redisKey("payment-links", bookingId);

function parseStored(v: unknown): StoredPaymentLink | null {
  const o = typeof v === "string" ? (() => { try { return JSON.parse(v); } catch { return null; } })() : v;
  if (!o || typeof o !== "object") return null;
  const r = o as Record<string, unknown>;
  if (typeof r.id !== "string" || typeof r.url !== "string" || typeof r.amountCents !== "number") return null;
  return {
    id: r.id,
    url: r.url,
    label: typeof r.label === "string" ? r.label : "",
    amountCents: r.amountCents,
    kind: r.kind === "late-checkout" ? "late-checkout" : "other",
    createdAt: typeof r.createdAt === "string" ? r.createdAt : "",
    active: r.active !== false,
  };
}

export async function readStoredLinks(bookingId: number): Promise<StoredPaymentLink[]> {
  const all = (await getRedis().hgetall<Record<string, unknown>>(storeKey(bookingId))) ?? {};
  return Object.values(all)
    .map(parseStored)
    .filter((l): l is StoredPaymentLink => l !== null)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function saveStoredLink(bookingId: number, link: StoredPaymentLink): Promise<void> {
  await getRedis().hset(storeKey(bookingId), { [link.id]: JSON.stringify(link) });
}

/** Crée produit, prix et lien à usage unique. Rend le lien enregistré. */
export async function createPaymentLink(input: {
  bookingId: number;
  label: string;
  amountCents: number;
  kind: LinkKind;
}): Promise<StoredPaymentLink> {
  const s = stripe();
  const metadata = { bookingId: String(input.bookingId), kind: input.kind };
  const product = await s.products.create({ name: input.label, metadata });
  const price = await s.prices.create({ product: product.id, unit_amount: input.amountCents, currency: "eur" });
  const link = await s.paymentLinks.create({
    line_items: [{ price: price.id, quantity: 1 }],
    restrictions: { completed_sessions: { limit: 1 } },
    metadata,
    payment_intent_data: { description: `Coliving Barbusse — ${input.label}`, metadata },
    after_completion: {
      type: "hosted_confirmation",
      hosted_confirmation: { custom_message: `Merci ! Paiement reçu : ${input.label}. — Coliving Barbusse` },
    },
  });
  const stored: StoredPaymentLink = {
    id: link.id,
    url: link.url,
    label: input.label,
    amountCents: input.amountCents,
    kind: input.kind,
    createdAt: new Date().toISOString(),
    active: true,
  };
  await saveStoredLink(input.bookingId, stored);
  return stored;
}

/** Désactive le lien chez Stripe (un lien ne se supprime pas), puis le note inactif. */
export async function deactivatePaymentLink(bookingId: number, link: StoredPaymentLink): Promise<void> {
  await stripe().paymentLinks.update(link.id, { active: false });
  await saveStoredLink(bookingId, { ...link, active: false });
}

/** Payé = une session terminée et réglée sur ce lien. Une panne Stripe rend `unknown`. */
export async function linkStatus(link: StoredPaymentLink): Promise<{ status: LinkStatus; paidAt?: string }> {
  try {
    const sessions = await stripe().checkout.sessions.list({ payment_link: link.id, limit: 10 });
    const paid = sessions.data.find((x) => x.status === "complete" && x.payment_status === "paid");
    if (paid) return { status: "paid", paidAt: new Date(paid.created * 1000).toISOString() };
    return { status: link.active ? "open" : "inactive" };
  } catch (e) {
    console.error("[payment-links] état illisible :", e instanceof Error ? e.message : e);
    return { status: "unknown" };
  }
}

export async function listPaymentLinks(bookingId: number): Promise<PaymentLinkView[]> {
  const links = await readStoredLinks(bookingId);
  return Promise.all(links.map(async (l) => ({ ...l, ...(await linkStatus(l)) })));
}
