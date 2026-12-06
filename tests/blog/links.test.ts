/**
 * Liens internes des articles du blog (socle v4.1.0, `testing/blog-links`).
 *
 * Chaque `href="/…"` écrit dans `lib/blog/content/{locale}/*.tsx` doit viser un article publié
 * ou une page du site, dans la langue du fichier, et chaque article doit renvoyer au moins une
 * fois vers une page qui vend : l'accueil (avec ou sans `#disponibilite`), les chambres ou les
 * séminaires.
 *
 * Les archives (`supersededBy`) restent en ligne en noindex : un lien doit viser leur
 * successeur, et elles sont dispensées de la règle de la page qui vend (on n'y touche plus).
 * `/tarifs` reste discrète et le guide d'arrivée n'est jamais lié depuis une page indexée.
 */
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { auditBlogLinks, formatBlogLinkIssues } from "@sejour/socle/testing/blog-links";
import { BLOG_POSTS } from "@/lib/blog/posts";
import { LOCALES } from "@/lib/i18n";

const contentDir = fileURLToPath(new URL("../../lib/blog/content/", import.meta.url));
const archived = BLOG_POSTS.filter((p) => p.supersededBy).map((p) => p.slug);

describe("liens internes des articles du blog", () => {
  it("visent une page existante, dans la bonne langue, et chaque article renvoie vers une page qui vend", () => {
    const issues = auditBlogLinks({
      contentDir,
      locales: LOCALES,
      articleSegment: "blog",
      slugs: BLOG_POSTS.filter((p) => !p.supersededBy).map((p) => p.slug),
      archivedSlugs: archived,
      pages: (l) => [`/${l}/blog`, `/${l}/sejour`, `/${l}/conditions`, `/${l}/mentions-legales`],
      anchors: [
        "disponibilite",
        "avis",
        "chambres",
        "equipements",
        "localisation",
        "evenements",
        "groupes",
        "pendant-le-sejour",
        "salle-de-sport",
      ],
      sellingPages: (l) => [`/${l}`, `/${l}/chambres`, `/${l}/seminaires`],
      forbidden: (l) => [`/${l}/tarifs`, `/${l}/guide-arrivee`],
      sellingExempt: archived,
    });
    expect(issues, formatBlogLinkIssues(issues)).toEqual([]);
  });
});
