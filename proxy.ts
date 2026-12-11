import { createDashboardProxy } from "@sejour/socle/lib/proxy";
import { localeFromAcceptLanguage } from "@sejour/socle/lib/locales";
import { auth } from "@/lib/auth";

/**
 * Proxy du site — anciennement `middleware.ts`, renommé pour Next 16 où l'ancien nom est
 * déprécié.
 *
 * Quatre responsabilités sans rapport entre elles, que Next oblige à loger dans le même
 * fichier. Elles sont ici des **données** passées au socle, plus six tests en ligne répétés :
 *
 * 1. `/` → la langue du visiteur.
 * 2. Les anciennes URLs, préfixées par leur langue depuis l'i18n.
 * 3. Le cookie du dashboard, pages **et** routes d'API.
 * 4. Le bornage du rôle `viewer`.
 *
 * ⚠️ Ce fichier tourne en runtime edge. Il n'importe que `@/lib/auth`, qui ne tire pas
 * `next/headers` — les helpers de cookie sont dans un module à part, réservé aux routes Node.
 */
export const proxy = createDashboardProxy({
  auth,
  restrictedRole: "viewer",

  /**
   * La racine part vers la langue du visiteur.
   *
   * C'était une `app/page.tsx` qui lisait les en-têtes et testait `startsWith` sur le
   * **premier** tag seulement : un navigateur annonçant `fr;q=0.2, de` partait sur `/fr`,
   * et un `de-AT` sur `/fr` aussi, faute de couper la région. `localeFromAcceptLanguage`
   * fait le vrai tri par poids `q=` de la RFC 9110, sur la langue de base.
   *
   * Le déplacer ici a un second effet, qui est la raison principale : la racine de `app/`
   * ne contient plus de page, ce qui permet à `app/[locale]/layout.tsx` d'être un layout
   * racine et de rendre `<html lang={locale}>`.
   */
  localeRedirect: { path: "/", negotiate: localeFromAcceptLanguage },

  /**
   * Ce que `viewer` a le droit d'atteindre : le calendrier, le chauffage et le chauffe-eau —
   * lecture **et** contrôle pour ces deux derniers, c'est intentionnel et documenté.
   *
   * **Liste blanche, là où le middleware tenait une liste noire de quatre préfixes.** Une
   * liste noire oublie : c'est exactement ainsi que `/api/dashboard/bookings` est resté
   * ouvert. Une route ajoutée demain est fermée au rôle restreint tant qu'on ne l'a pas
   * inscrite ici.
   *
   * `/api/dashboard/bookings` y figure parce que le calendrier s'en nourrit ; c'est la route
   * elle-même qui décide de ce qu'elle projette selon le rôle, et ses cinq sous-routes
   * (`[id]/notes`, `[id]/nuki-code`, `[id]/messages`, `[id]/stay-hours`, `[id]/event-link`)
   * refusent le rôle restreint chacune de leur côté (`denyNonAdmin`). Le proxy
   * ouvre la porte, il ne dit pas ce qui passe dessous.
   */
  allowedPaths: [
    "/dashboard/calendar",
    "/dashboard/heating",
    "/dashboard/water-heater",
    "/api/dashboard/bookings",
    "/api/dashboard/calendar",
    // Lecture seule (GET) : les déliements réservation/événement. L'écriture est sous
    // `/api/dashboard/bookings/[id]/event-link`, et c'est cette route qui la refuse au viewer.
    "/api/dashboard/event-links",
    // Préfixe : couvre toutes les sous-routes du chauffage. Le proxy laisse passer, chaque route
    // décide (2026-11-20) : `GET heating`, `GET heating/lock`, `GET heating/summer-mode` et
    // `POST heating/control` restent ouverts au viewer ; `lock` POST, `pilot-lock`,
    // `summer-mode` POST, `add-device` et `scan` sont admin seulement (`denyNonAdmin`).
    "/api/dashboard/heating",
    "/api/dashboard/water-heater",
    "/api/dashboard/properties",
    // Lecture seule (GET, 2026-11-16) : horaires convenus par réservation — identifiant et heures,
    // aucune donnée de voyageur. La personne du ménage doit lire « Départ tardif convenu à 16 h ».
    // L'écriture est sous `/api/dashboard/bookings/[id]/stay-hours`, refusée au viewer par la route.
    "/api/dashboard/stay-status",
  ],

  protectedPaths: ["/dashboard", "/api/dashboard"],
  publicPaths: ["/dashboard/login"],
  loginPath: "/dashboard/login",
  restrictedHome: "/dashboard/calendar",

  /**
   * `/:locale/reservation` a disparu en avril 2026 : la page d'accueil de chaque langue
   * embarque déjà le calendrier de disponibilités.
   *
   * ⚠️ Les **cinq** locales sont couvertes. Le `matcher` n'en déclarait que deux (`fr`, `en`)
   * alors que la regex interne en gérait cinq : `/it`, `/de` et `/es/reservation` n'étaient
   * jamais redirigés et rendaient un 404. Le matcher ci-dessous est désormais aligné.
   */
  legacyRedirects: [
    { from: /^\/(fr|en|it|de|es)\/reservation(?:\/.*)?$/, to: "/$1" },
    { from: /^\/reservation(?:\/.*)?$/, to: "/fr" },
    { from: /^(\/blog(?:\/.*)?)$/, to: "/fr$1" },
    { from: /^(\/chambres(?:\/.*)?)$/, to: "/fr$1" },
    // Pages sans préfixe de langue, qui rendaient la 404 nue de Next (audit SEO du 2026-11-08).
    { from: /^(\/(?:seminaires|conditions|guide-arrivee|tarifs|mentions-legales))\/?$/, to: "/fr$1" },
  ],
});

export const config = {
  matcher: [
    "/",
    "/blog/:path*",
    "/chambres/:path*",
    "/seminaires",
    "/conditions",
    "/guide-arrivee",
    "/tarifs",
    "/mentions-legales",
    "/reservation/:path*",
    "/fr/reservation/:path*",
    "/en/reservation/:path*",
    "/it/reservation/:path*",
    "/de/reservation/:path*",
    "/es/reservation/:path*",
    "/dashboard",
    "/dashboard/:path*",
    "/api/dashboard/:path*",
    // Chemins encodés (socle v4.2.0, 2026-12-11) : recopie littérale de `ENCODED_PATH_MATCHERS`
    // (`@sejour/socle/lib/proxy`), Next n'acceptant qu'une constante ici. Next compare le matcher
    // au chemin **brut** : sans eux, `/dashboard%2Fstats`, `/dashboard%5Cfiscal`,
    // `/%64ashboard/invoices` ou `….rsc` rendaient la coquille du dashboard sans cookie. Le proxy
    // les classe sur le chemin décodé (`classifyPath`) et refuse en 400 un chemin protégé fabriqué.
    // Ordre : percent-encoding ou `\` (hors chunks `/_next/static/`), segment `.`/`..`, segment vide.
    "/((?!_next/static/).*[%\\\\].*)",
    "/((?:.*/)?\\.\\.?(?:/.*)?)",
    "/((?:.*/)?/.*)",
  ],
};
