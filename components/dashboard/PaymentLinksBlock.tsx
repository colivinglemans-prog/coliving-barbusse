"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Liens de paiement Stripe d'une réservation (popup du calendrier, admin seulement).
 * Route : `/api/dashboard/bookings/[id]/payment-links` ; mécanique : `lib/stripe-links.ts`.
 *
 * Un départ tardif payé n'enregistre **rien** de lui-même : la popup rappelle seulement de
 * saisir l'heure convenue (décision de l'hôte du 2026-12-23 : l'heure seulement une fois payé).
 */

type LinkStatus = "paid" | "open" | "inactive" | "unknown";
interface LinkView {
  id: string;
  url: string;
  label: string;
  amountCents: number;
  kind: "late-checkout" | "other";
  createdAt: string;
  active: boolean;
  status: LinkStatus;
  paidAt?: string;
}

const euros = (cents: number) =>
  (cents / 100).toLocaleString("fr-FR", { style: "currency", currency: "EUR" });

const jourMois = (iso: string) =>
  new Date(iso).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", timeZone: "Europe/Paris" });

/** « dimanche 27/12 » depuis `YYYY-MM-DD` (jour affiché, composé à midi : pas de bascule de fuseau). */
function departureLabel(departure: string): string {
  const d = new Date(`${departure}T12:00:00`);
  const weekday = d.toLocaleDateString("fr-FR", { weekday: "long" });
  return `${weekday} ${departure.slice(8, 10)}/${departure.slice(5, 7)}`;
}

const BADGE: Record<LinkStatus, { text: (l: LinkView) => string; cls: string }> = {
  paid: { text: (l) => `Payé le ${l.paidAt ? jourMois(l.paidAt) : "?"}`, cls: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  open: { text: () => "En attente", cls: "bg-amber-50 text-amber-700 border-amber-200" },
  inactive: { text: () => "Désactivé", cls: "bg-gray-50 text-gray-500 border-gray-200" },
  unknown: { text: () => "État illisible", cls: "bg-red-50 text-red-600 border-red-200" },
};

export default function PaymentLinksBlock({
  bookingId,
  departure,
  hasAgreedDeparture,
}: {
  bookingId: number;
  departure: string;
  hasAgreedDeparture: boolean;
}) {
  const endpoint = `/api/dashboard/bookings/${bookingId}/payment-links`;
  const [links, setLinks] = useState<LinkView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [amount, setAmount] = useState("");
  const [kind, setKind] = useState<"late-checkout" | "other">("other");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const fallbackRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(endpoint)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
        return data as { links: LinkView[] };
      })
      .then((data) => {
        if (!cancelled) setLinks(data.links);
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : "Erreur de chargement");
      });
    return () => {
      cancelled = true;
    };
  }, [endpoint]);

  // Presse-papier refusé (mode app) : texte sélectionné pour une copie à la main.
  useEffect(() => {
    if (fallback && fallbackRef.current) {
      fallbackRef.current.focus();
      fallbackRef.current.select();
    }
  }, [fallback]);

  async function copy(id: string, text: string) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(text);
      setFallback(null);
      setCopied(id);
      setTimeout(() => setCopied((c) => (c === id ? null : c)), 1500);
    } catch {
      setCopied(null);
      setFallback(text);
    }
  }

  function presetLateCheckout() {
    setKind("late-checkout");
    setLabel(`Départ tardif — ${departureLabel(departure)}`);
    setFormOpen(true);
    setError(null);
  }

  async function create() {
    const value = Number(amount.replace(",", "."));
    if (!label.trim() || !Number.isFinite(value)) {
      setError("Libellé et montant requis.");
      return;
    }
    if (!window.confirm(`Créer un lien Stripe de ${euros(Math.round(value * 100))} : « ${label.trim()} » ?`)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label, amount: value, kind }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setLinks((prev) => [...(prev ?? []), data.link as LinkView]);
      setFormOpen(false);
      setLabel("");
      setAmount("");
      setKind("other");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Création impossible");
    } finally {
      setBusy(false);
    }
  }

  async function deactivate(link: LinkView) {
    if (!window.confirm(`Désactiver le lien « ${link.label} » ? Il n'acceptera plus de paiement.`)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`${endpoint}?link=${encodeURIComponent(link.id)}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setLinks((prev) => (prev ?? []).map((l) => (l.id === link.id ? { ...l, active: false, status: "inactive" } : l)));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Désactivation impossible");
    } finally {
      setBusy(false);
    }
  }

  const latePaid = (links ?? []).some((l) => l.kind === "late-checkout" && l.status === "paid");

  return (
    <div className="col-span-2 border-t border-gray-100 pt-3" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-gray-500">Liens de paiement</p>
        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={presetLateCheckout}
            className="rounded-full border border-gray-200 px-3 py-1 text-xs font-medium text-gray-600 hover:bg-gray-100"
          >
            Départ tardif
          </button>
          <button
            type="button"
            onClick={() => {
              setKind("other");
              setFormOpen((o) => !o);
              setError(null);
            }}
            className="rounded-full border border-gray-200 px-3 py-1 text-xs font-medium text-gray-600 hover:bg-gray-100"
          >
            Autre
          </button>
        </div>
      </div>

      {loadError && <p className="mt-1 text-[10px] text-red-600">{loadError}</p>}
      {!links && !loadError && <p className="mt-1 text-xs text-gray-400">…</p>}

      {latePaid && !hasAgreedDeparture && (
        <p className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          Départ tardif payé : enregistrer l&apos;heure de départ convenue ci-dessous (chauffage, ballon, serrure).
        </p>
      )}

      {links && links.length > 0 && (
        <ul className="mt-2 flex flex-col gap-2">
          {links.map((l) => (
            <li key={l.id} className="rounded-lg border border-gray-100 px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-gray-800">
                  {l.label} · {euros(l.amountCents)}
                </span>
                <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${BADGE[l.status].cls}`}>
                  {BADGE[l.status].text(l)}
                </span>
              </div>
              {l.active && l.status !== "paid" && (
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => copy(l.id, l.url)}
                    className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                      copied === l.id
                        ? "border-emerald-500 bg-emerald-50 text-emerald-700"
                        : "border-gray-200 text-gray-600 hover:bg-gray-100"
                    }`}
                  >
                    {copied === l.id ? "Copié ✓" : "Copier le lien"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => deactivate(l)}
                    className="rounded-full border border-gray-200 px-3 py-1 text-xs text-gray-500 hover:bg-gray-100 disabled:opacity-50"
                  >
                    Désactiver
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {formOpen && (
        <div className="mt-2 flex flex-col gap-2 rounded-lg border border-gray-200 p-3">
          <input
            type="text"
            value={label}
            maxLength={80}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Libellé (vu par le voyageur)"
            className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs"
          />
          <div className="flex items-center gap-2">
            <input
              type="text"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="Montant"
              className="w-28 rounded-lg border border-gray-200 px-3 py-1.5 text-xs"
            />
            <span className="text-xs text-gray-500">€</span>
            <button
              type="button"
              disabled={busy}
              onClick={create}
              className="ml-auto rounded-full border border-rose-300 bg-rose-50 px-3 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
            >
              {busy ? "…" : "Créer le lien"}
            </button>
          </div>
          <p className="text-[10px] text-gray-400">Un seul paiement par lien. Il apparaîtra dans Factures.</p>
        </div>
      )}

      {error && <p className="mt-1 text-[10px] text-red-600">{error}</p>}

      {fallback && (
        <textarea
          ref={fallbackRef}
          readOnly
          value={fallback}
          rows={2}
          onClick={(e) => e.currentTarget.select()}
          className="mt-2 w-full rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        />
      )}
    </div>
  );
}
