/**
 * Every image path written in the public pages points to a real file under `public/`, with the
 * exact case: Windows forgives a wrong case, Vercel (Linux) serves a 404. The build does not
 * check `src` strings, so a renamed photo would otherwise break silently.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");
const SOURCES = [
  ...readdirSync(join(ROOT, "components/public"))
    .filter((f) => f.endsWith(".tsx"))
    .map((f) => `components/public/${f}`),
  "app/[locale]/page.tsx",
  "app/[locale]/guide-arrivee/page.tsx",
  "lib/seo.ts",
];
// Spaces allowed: a file name with spaces must be checked too, not skipped.
const IMAGE_PATH = /\/images\/[^"'`$\n]+?\.(?:jpe?g|png|webp)/gi;

/** True if `rel` exists under `public/` with exactly this case, folder by folder. */
function existsExactCase(rel: string): boolean {
  const parts = rel.split("/").filter(Boolean);
  let dir = join(ROOT, "public");
  for (const part of parts) {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return false;
    }
    if (!entries.includes(part)) {
      return false;
    }
    dir = join(dir, part);
  }
  return true;
}

describe("photo paths", () => {
  const paths = new Set<string>();
  for (const file of SOURCES) {
    const text = readFileSync(join(ROOT, file), "utf-8");
    for (const match of text.matchAll(IMAGE_PATH)) {
      paths.add(match[0]);
    }
  }

  it("finds the photos of the bedrooms and of the gym", () => {
    expect([...paths].filter((p) => p.startsWith("/images/rooms/")).length).toBeGreaterThan(40);
    expect(paths.has("/images/house/salle-de-sport.jpg")).toBe(true);
  });

  it.each([...paths])("%s exists under public/", (p) => {
    expect(existsExactCase(p), `${p} (folder ${dirname(p)})`).toBe(true);
  });
});
