"use client";

import Image from "next/image";
import { useState } from "react";
import { useTranslation } from "@/lib/i18n";
import Lightbox, { type LightboxPhoto } from "./Lightbox";

const ROOM_PHOTOS = [
  [
    "/images/rooms/chambre-1/01-chambre-1.jpg",
    "/images/rooms/chambre-1/02-chambre-1.jpg",
    "/images/rooms/chambre-1/03-chambre-1.jpg",
    "/images/rooms/chambre-1/04-chambre-1.jpg",
    "/images/rooms/chambre-1/05-chambre-1-salle-de-douche.jpg",
    "/images/rooms/chambre-1/06-chambre-1-salle-de-douche.jpg",
  ],
  [
    "/images/rooms/chambre-2/01-chambre-2.jpg",
    "/images/rooms/chambre-2/02-chambre-2.jpg",
    "/images/rooms/chambre-2/03-chambre-2.jpg",
    "/images/rooms/chambre-2/04-chambre-2-salle-de-douche.jpg",
    "/images/rooms/chambre-2/05-chambre-2-salle-de-douche.jpg",
  ],
  [
    "/images/rooms/chambre-3/01-chambre-3.jpg",
    "/images/rooms/chambre-3/02-chambre-3.jpg",
    "/images/rooms/chambre-3/03-chambre-3-salle-de-douche.jpg",
    "/images/rooms/chambre-3/04-chambre-3.jpg",
    "/images/rooms/chambre-3/05-chambre-3-salle-de-douche.jpg",
  ],
  [
    "/images/rooms/chambre-4/01-chambre-4.jpg",
    "/images/rooms/chambre-4/02-chambre-4-salle-de-douche.jpg",
    "/images/rooms/chambre-4/03-chambre-4.jpg",
    "/images/rooms/chambre-4/04-chambre-4.jpg",
    "/images/rooms/chambre-4/05-chambre-4-salle-de-douche.jpg",
  ],
  [
    "/images/rooms/chambre-5/01-chambre-5.jpg",
    "/images/rooms/chambre-5/02-chambre-5.jpg",
    "/images/rooms/chambre-5/03-chambre-5.jpg",
    "/images/rooms/chambre-5/04-chambre-5-salle-de-douche.jpg",
    "/images/rooms/chambre-5/05-chambre-5-salle-de-douche.jpg",
  ],
  [
    "/images/rooms/chambre-6/01-chambre-6.jpg",
    "/images/rooms/chambre-6/02-chambre-6.jpg",
    "/images/rooms/chambre-6/03-chambre-6-salle-de-douche.jpg",
    "/images/rooms/chambre-6/04-chambre-6.jpg",
    "/images/rooms/chambre-6/05-chambre-6-salle-de-douche.jpg",
  ],
  [
    "/images/rooms/chambre-7/01-chambre-7.jpg",
    "/images/rooms/chambre-7/02-chambre-7-salle-de-douche.jpg",
    "/images/rooms/chambre-7/03-chambre-7-salle-de-douche.jpg",
    "/images/rooms/chambre-7/04-chambre-7.jpg",
  ],
  [
    "/images/rooms/chambre-8/01-chambre-8.jpg",
    "/images/rooms/chambre-8/02-chambre-8.jpg",
    "/images/rooms/chambre-8/03-chambre-8.jpg",
    "/images/rooms/chambre-8/04-chambre-8.jpg",
    "/images/rooms/chambre-8/05-chambre-8-salle-de-douche.jpg",
    "/images/rooms/chambre-8/06-chambre-8-salle-de-douche.jpg",
    "/images/rooms/chambre-8/07-chambre-8.jpg",
    "/images/rooms/chambre-8/08-chambre-8.jpg",
    "/images/rooms/chambre-8/09-chambre-8-clic-clac.jpg",
    "/images/rooms/chambre-8/10-chambre-8-clic-clac.jpg",
  ],
  [
    "/images/rooms/chambre-9/01-chambre-9.jpg",
    "/images/rooms/chambre-9/02-chambre-9.jpg",
    "/images/rooms/chambre-9/03-chambre-9.jpg",
    "/images/rooms/chambre-9/04-chambre-9.jpg",
    "/images/rooms/chambre-9/05-chambre-9.jpg",
    "/images/rooms/chambre-9/06-chambre-9-salle-de-douche.jpg",
    "/images/rooms/chambre-9/07-chambre-9-salle-de-douche.jpg",
    "/images/rooms/chambre-9/08-chambre-9-clic-clac.jpg",
    "/images/rooms/chambre-9/09-chambre-9-clic-clac.jpg",
  ],
];

function RoomCarousel({
  photos,
  name,
  prevLabel,
  nextLabel,
  onZoom,
  priority = false,
}: {
  photos: string[];
  name: string;
  prevLabel: string;
  nextLabel: string;
  onZoom: (index: number) => void;
  /** Charge la première photo sans attendre le défilement (image principale de la page). */
  priority?: boolean;
}) {
  const [index, setIndex] = useState(0);

  const prev = () => setIndex((i) => (i === 0 ? photos.length - 1 : i - 1));
  const next = () => setIndex((i) => (i === photos.length - 1 ? 0 : i + 1));

  return (
    <div className="group relative aspect-[4/3] overflow-hidden bg-gray-100">
      <button
        type="button"
        onClick={() => onZoom(index)}
        className="absolute inset-0 cursor-zoom-in"
        aria-label={name}
      >
        <Image
          src={encodeURI(photos[index])}
          alt={`${name} — photo ${index + 1}`}
          fill
          priority={priority && index === 0}
          className="object-cover"
          sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
        />
      </button>
      {photos.length > 1 && (
        <>
          <button
            onClick={prev}
            className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-white/80 p-1.5 opacity-0 shadow transition-opacity hover:bg-white group-hover:opacity-100"
            aria-label={prevLabel}
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <button
            onClick={next}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-white/80 p-1.5 opacity-0 shadow transition-opacity hover:bg-white group-hover:opacity-100"
            aria-label={nextLabel}
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </button>
          {/* Dots */}
          <div className="absolute bottom-2 left-1/2 flex -translate-x-1/2 gap-1">
            {photos.map((_, i) => (
              <span
                key={i}
                className={`block h-1.5 w-1.5 rounded-full transition-colors ${
                  i === index ? "bg-white" : "bg-white/50"
                }`}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * `firstPhotoPriority` : sur `/chambres`, la photo de la chambre 1 est l'image principale du
 * premier écran, et elle était chargée en différé (`loading="lazy"`) — Lighthouse mobile la
 * mesurait comme LCP retardé (audit du 2026-11-08). Sur l'accueil, la section est plus bas : on
 * n'y touche pas.
 */
export default function SleepingArrangement({ firstPhotoPriority = false }: { firstPhotoPriority?: boolean } = {}) {
  const { t } = useTranslation();
  const [lightbox, setLightbox] = useState<{ photos: LightboxPhoto[]; index: number } | null>(null);

  return (
    <div id="chambres" className="mx-auto max-w-6xl border-b border-border px-6 py-8">
      <h2 className="text-xl font-semibold text-foreground">{t.sleeping.title}</h2>
      <p className="mt-1 text-sm text-secondary">{t.sleeping.capacity}</p>
      <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {ROOM_PHOTOS.map((photos, i) => {
          const roomName = `${t.sleeping.room} ${i + 1}`;
          const lbPhotos: LightboxPhoto[] = photos.map((src, p) => ({
            src,
            alt: t.sleeping.photoAlt(roomName, p + 1),
          }));
          return (
            <div
              key={i}
              className="overflow-hidden rounded-xl border border-border"
            >
              <RoomCarousel
                photos={photos}
                name={roomName}
                prevLabel={t.sleeping.prevPhoto}
                nextLabel={t.sleeping.nextPhoto}
                onZoom={(idx) => setLightbox({ photos: lbPhotos, index: idx })}
                priority={firstPhotoPriority && i === 0}
              />
              <div className="p-4">
                <h3 className="font-medium text-foreground">{roomName}</h3>
                <p className="mt-1 text-sm text-secondary">{i >= 7 ? t.sleeping.doubleBedSofa : t.sleeping.doubleBed}</p>
                <p className="mt-2 text-xs text-secondary">{t.sleeping.features}</p>
              </div>
            </div>
          );
        })}
      </div>

      <Lightbox
        photos={lightbox?.photos ?? []}
        index={lightbox?.index ?? null}
        onChange={(idx) => setLightbox((cur) => (cur && idx !== null ? { ...cur, index: idx } : null))}
      />
    </div>
  );
}
