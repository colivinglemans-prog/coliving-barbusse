import { NextRequest, NextResponse } from "next/server";
import { verifyCronAuth } from "@sejour/socle/lib/cron-auth";
import { sendNtfy } from "@/lib/ntfy";
import { modes, runCron } from "@/lib/messages/engine";
import { getJson, getRedis, hasRedis, redisKey, setJson } from "@/lib/redis";
import { nextLiveSince, undeliveredFindings } from "@sejour/socle/lib/guest-messaging/alerts";
import type { TemplateMode } from "@sejour/socle/lib/guest-messaging/types";
import { TEMPLATES } from "@/lib/messages/templates";
import { reportAlerts } from "@/lib/alert-memory";
import { beat } from "@/lib/heartbeat";

/**
 * Une alerte par réservation, modèle et motif toutes les 6 h au plus (chef-de-stand) : un code pas
 * encore sur la serrure resterait sinon « bloqué » à chaque passage, de J-5 16h au soir de l'arrivée.
 */
async function firstTime(key: string, ttlSeconds = 6 * 3600): Promise<boolean> {
  if (!hasRedis()) return true;
  return Boolean(await getRedis().set(redisKey("messages", "alert", key), 1, { nx: true, ex: ttlSeconds }));
}

/** Instant du passage en `live` de chaque modèle (`nextLiveSince`, socle v4.5.0). */
async function readLiveSince(m: Record<string, TemplateMode>, now: Date): Promise<Record<string, string>> {
  if (!hasRedis()) return {};
  const key = redisKey("messages", "live-since");
  const prev = (await getJson<Record<string, string>>(key).catch(() => null)) ?? {};
  const next = nextLiveSince(prev, m, now);
  if (JSON.stringify(next) !== JSON.stringify(prev)) await setJson(key, next).catch(() => {});
  return next;
}

/** Échecs rejoués d'eux-mêmes : règle des deux relevés (alerte au 2e passage qui les voit). */
async function secondSighting(key: string): Promise<boolean> {
  if (!hasRedis()) return true;
  const k = redisKey("messages", "seen", key);
  const first = await getRedis().set(k, 1, { nx: true, ex: 3600 });
  return !first;
}

/**
 * Messages automatiques aux voyageurs — appelé par cron-job.org **toutes les 10 minutes**
 * (Bearer `CRON_SECRET`). Le plan est recalculé à chaque passage ; seuls les modèles en mode
 * `live` (`MESSAGES_MODES`) envoient, et `MESSAGES_KILL_SWITCH=1` coupe tout.
 *
 * Verrou Redis par passage (`barbusse:messages:cron:lock`), en plus du départage du moteur.
 * Plafond de 5 envois par passage : au-delà, rien ne part et une alerte prévient — un pic est le
 * signe d'un bug, pas d'une journée chargée.
 *
 * ntfy ne reçoit que des identifiants et des issues : jamais un prénom, un e-mail, un texte ni un
 * code.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// cron-job.org coupe à 30 s.
export const maxDuration = 30;

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }
  const { killSwitch, modes: m } = modes();
  // Passages sautés par décision : le planificateur est vivant, le battement le dit.
  if (killSwitch) {
    await beat("messages-voyageurs", "ok");
    return NextResponse.json({ ok: true, disabled: true });
  }
  if (!Object.values(m).some((x) => x === "live" || x === "test")) {
    // Rien en réel : inutile de dépenser des crédits Beds24, l'écran de suivi calcule le plan lui-même.
    await beat("messages-voyageurs", "ok");
    return NextResponse.json({ ok: true, live: 0 });
  }

  try {
    const result = await runCron();
    await clearFailures();
    await beat("messages-voyageurs", "ok");
    // Un autre passage tient le verrou Redis : rien à faire, ce n'est pas une erreur.
    if ("locked" in result) return NextResponse.json({ ok: true, locked: true });
    const failed = result.results.filter((r) => r.outcome === "failed");
    const blocked = result.results.filter((r) => r.outcome === "blocked");
    // Plafond dépassé : une alerte à l'ouverture, pas une toutes les 10 min (2026-11-10). Pas de
    // confirmation sur deux passages : un plafond dépassé n'est pas un état passager.
    await reportAlerts(
      "messages-cap",
      result.aborted
        ? [{ id: "cap", priority: 4, line: `${result.aborted.due} messages dus pour un plafond de ${result.aborted.cap} : rien n'est parti. À vérifier dans le dashboard.` }]
        : [],
      (subject, body, priority) => sendNtfy(body, { title: subject, priority, tags: ["warning"] }),
      {
        title: () => "Barbusse — messages voyageurs bloqués",
        recoveredTitle: "Barbusse — messages voyageurs débloqués",
        recoveredBody: "Le plafond par passage n'est plus dépassé.",
        confirmAfter: 1,
      },
    ).catch((e) => console.error("[messages-voyageurs] alerte plafond:", e instanceof Error ? e.message : e));
    if (!result.aborted) {
      // Alerte « message non envoyé » (socle v4.5.0, décision du 2026-12-13) : manqué, jamais
      // livrable, bloqué, code pas prêt le jour de l'arrivée, échec, orphelin — une seule fois
      // jusqu'à la fin du séjour, un seul ntfy par passage. Échec puis orphelin : même incident.
      const now = new Date();
      const since = await readLiveSince(m, now).catch(() => ({}) as Record<string, string>);
      const findings = undeliveredFindings({ bookings: result.bookings, templates: TEMPLATES, plan: result.plan, results: result.results, modes: m, liveSince: since, now });
      const lines: string[] = [];
      for (const f of findings) {
        if (f.kind === "failed" && f.retryable && !(await secondSighting(f.key))) continue;
        const key = f.kind === "failed" || f.kind === "orphan" ? `${f.bookingId}:${f.templateId}:incident` : f.key;
        if (await firstTime(key, f.ttlSeconds)) lines.push(f.line);
      }
      if (lines.length) await sendNtfy(lines.join("\n"), { title: "Barbusse — message voyageur non envoyé", priority: 4, tags: ["warning"] });
    }
    return NextResponse.json({
      ok: !result.aborted && failed.length === 0,
      planned: result.planned,
      sent: result.results.filter((r) => r.outcome === "sent").length,
      tested: result.results.filter((r) => r.outcome === "tested").length,
      blocked: blocked.length,
      failed: failed.length,
      aborted: result.aborted ?? null,
    });
  } catch (e) {
    console.error(JSON.stringify({ scope: "guest-message", event: "failed", reason: "cron", error: e instanceof Error ? e.name : typeof e }));
    // Règle des alertes (2026-11-10) : un échec isolé — Beds24 lent, quota de 5 min partagé avec
    // les autres crons — ne doit pas faire écrire cron-job.org. 502 seulement au 2e échec de suite :
    // une vraie panne reste signalée, 10 min plus tard. Le passage suivant rattrape tout.
    await beat("messages-voyageurs", "error");
    const failures = await countFailure();
    return NextResponse.json({ ok: false, error: "indisponible", failures }, { status: failures >= 2 ? 502 : 200 });
  }
}

const FAILURES = () => redisKey("messages", "cron", "failures");

/** Échecs consécutifs du passage (1 h de mémoire). Sans Redis : 2, soit un 502 comme avant. */
async function countFailure(): Promise<number> {
  if (!hasRedis()) return 2;
  try {
    const n = await getRedis().incr(FAILURES());
    await getRedis().expire(FAILURES(), 3600);
    return n;
  } catch {
    return 2;
  }
}

async function clearFailures(): Promise<void> {
  if (hasRedis()) await getRedis().del(FAILURES()).catch(() => {});
}
