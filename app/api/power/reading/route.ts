import { NextRequest, NextResponse } from "next/server";
import { constantTimeEqual } from "@sejour/socle/lib/cron-auth";
import { parseReading } from "@/lib/power-reading";
import { readLatestReading, savePowerReading } from "@/lib/power-reading-state";
import { journalReading } from "@/lib/power-journal-state";
import { vacantCutForShelly, vacantCutMode } from "@/lib/vacant-cut";
import { readVacantDecision } from "@/lib/vacant-cut-state";
import { hasRedis } from "@/lib/redis";

/**
 * Réception de la mesure du Shelly Pro 3EM du tableau (lot 1.B du délestage à 12 kVA,
 * `lib/power-reading.ts`). Le script v2 du Shelly l'appelle chaque minute.
 *
 * Authentification : en-tête `x-power-secret` = `SHELLY_PUSH_SECRET` (Production seulement, collé
 * aussi dans le script du Shelly). Variable absente ⇒ 401 et rien n'est écrit.
 * Un appel refusé n'écrit rien. La réponse ne renvoie jamais le corps reçu.
 *
 * Hors du `matcher` de `proxy.ts` : aucun cookie, seul le secret compte.
 */
export const maxDuration = 10;

/** Le corps attendu tient en ~100 octets ; au-delà, ce n'est pas le Shelly. */
const MAX_BODY = 2048;

export async function POST(request: NextRequest) {
  // `trim()` : une valeur collée dans Vercel avec un retour à la ligne refuserait tout.
  const secret = process.env.SHELLY_PUSH_SECRET?.trim();
  const given = request.headers.get("x-power-secret");
  // Secret absent (previews : il n'est posé qu'en Production) : 401 aussi, comme un mauvais secret
  // — le contrôle `security.webhooks` du socle attend 401 partout.
  if (!secret || !given || !constantTimeEqual(given, secret)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const text = await request.text();
  if (text.length > MAX_BODY) return NextResponse.json({ error: "too-large" }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "invalid-json" }, { status: 400 });
  }
  const reading = parseReading(body, new Date());
  if (!reading) return NextResponse.json({ error: "invalid-reading" }, { status: 400 });

  if (!hasRedis()) return NextResponse.json({ error: "no-store" }, { status: 503 });
  const prev = await readLatestReading();
  try {
    await savePowerReading(reading);
  } catch (e) {
    console.error("[power-reading] écriture:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "store-failed" }, { status: 503 });
  }
  // Journal du jour (lot 1.5) : ne lève jamais, la mesure est déjà enregistrée.
  await journalReading(reading, prev);
  // Coupure maison vide (lot 1.6) : rendue au Shelly dans la réponse, `true` seulement en `live`
  // et sur une décision récente. Le script v3 ne la garde que 2 h sans confirmation.
  const vacantCut = vacantCutForShelly(await readVacantDecision(), vacantCutMode(process.env.VACANT_CUT_MODE), new Date());
  return NextResponse.json({ ok: true, vacantCut });
}
