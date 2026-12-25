// Chambres restées vides (observation, décision de l'hôte du 25/12/2026) : relit le journal des
// températures (`barbusse:heating:temps`, 14 jours) et affiche, par chambre et par jour, les relevés
// en mode présence et ceux où quelqu'un est détecté (`roomPresence`, `lib/heating-temps.ts`), avec
// le nombre de voyageurs des séjours vendus de la période. Lecture seule.
//
// Usage (depuis la racine du dépôt, Git Bash ; l'alias `@/` sert à la lecture des voyageurs) :
//   JITI_ALIAS="{\"@/\":\"$(pwd -W)/\"}" node --env-file=.env.local node_modules/jiti/lib/jiti-cli.mjs \
//     scripts/room-presence.ts [AAAA-MM-JJ [AAAA-MM-JJ]]
// Sans date : les 14 derniers jours (tout le journal). Requiert KV_REST_API_URL et
// KV_REST_API_READ_ONLY_TOKEN (ou KV_REST_API_TOKEN). Le journal est lu sans rien écrire ; la
// lecture des voyageurs passe par `lib/bookings` (Beds24, un peu de quota), dont le magasin de
// jetons peut écrire son jeton d'accès Beds24 dans Redis si `KV_REST_API_TOKEN` est présent.
//
// Limites : la présence ne se lit que de 7 h à 20 h (mode présence) ; « jamais vue » ne veut pas
// dire « vide » (un voyageur levé avant 7 h et rentré après 20 h n'est jamais vu) ; « jamais
// lisible » (aucun relevé en présence) n'est pas « sans présence ».
import zones from "../data/heatzy-zones.json";
import { presenceStepDelays, roomPresence, type TempsEntry } from "../lib/heating-temps";

const parisDay = (t: number) => new Date(t).toLocaleDateString("sv-SE", { timeZone: "Europe/Paris" });
const args = process.argv.slice(2);
const from = args[0] ?? parisDay(Date.now() - 13 * 24 * 3600_000);
const to = args[1] ?? args[0] ?? parisDay(Date.now());
if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
  console.error("Usage : … scripts/room-presence.ts [AAAA-MM-JJ [AAAA-MM-JJ]]");
  process.exit(1);
}
const url = process.env.KV_REST_API_URL;
const token = process.env.KV_REST_API_READ_ONLY_TOKEN ?? process.env.KV_REST_API_TOKEN;
if (!url || !token) {
  console.error("KV_REST_API_URL / KV_REST_API_READ_ONLY_TOKEN manquants (node --env-file=.env.local …).");
  process.exit(1);
}

const res = await fetch(`${url}/lrange/barbusse:heating:temps/0/-1`, { headers: { Authorization: `Bearer ${token}` } });
if (!res.ok) {
  console.error(`Upstash a répondu ${res.status}`);
  process.exit(1);
}
const { result = [] } = (await res.json()) as { result?: unknown[] };
const entries = result.map((raw) => (typeof raw === "string" ? JSON.parse(raw) : raw)) as TempsEntry[];
const presence = roomPresence(entries, { from, to });

// Les neuf chambres seulement (pas le couloir, pas les pièces de vie).
const rooms = (zones as { zones: Array<{ devices: Array<{ did: string; name: string }> }> }).zones
  .flatMap((z) => z.devices)
  .filter((d) => d.name.startsWith("Chambre"));
const days = [...new Set(Object.values(presence).flatMap((d) => Object.keys(d)))].sort();
if (days.length === 0) {
  console.log(`Aucun relevé de maison occupée du ${from} au ${to} (le journal garde 14 jours).`);
  process.exit(0);
}

const clock = (iso?: string) =>
  iso ? new Date(iso).toLocaleTimeString("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" }) : "";
console.log(`Présence vue par chambre (relevés avec présence / relevés lisibles), du ${from} au ${to}\n`);
console.log(["Chambre".padEnd(11), ...days.map((d) => d.slice(5).padEnd(16))].join(" "));
for (const room of rooms) {
  const cells = days.map((day) => {
    const d = presence[room.did]?.[day];
    if (!d || d.readable === 0) return "jamais lisible".padEnd(16);
    const seen = d.present > 0 ? ` ${clock(d.firstSeen)}-${clock(d.lastSeen)}` : " aucune";
    return `${d.present}/${d.readable}${seen}`.padEnd(16);
  });
  console.log([room.name.padEnd(11), ...cells].join(" "));
}

// Délais du Heatzy : de la dernière présence vue à chaque palier inférieur (précision 15 min).
const inRange = entries.filter((e) => {
  const d = parisDay(Date.parse(e.at));
  return d >= from && d <= to;
});
const delays = presenceStepDelays(inRange);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? null : s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
console.log("\nDélai après la dernière présence vue (minutes, précision 15 min) :");
for (const step of ["cft1", "cft2", "eco"] as const) {
  const xs = delays[step];
  console.log(
    `  → ${step.padEnd(4)} : ${xs.length === 0 ? "aucune mesure" : `médiane ${median(xs)}, min ${Math.min(...xs)}, max ${Math.max(...xs)} (${xs.length} mesure(s))`}`,
  );
}

try {
  const { getBookingsWithArchive } = await import("../lib/bookings");
  const { countsAsSold } = await import("@sejour/socle/lib/booking-status");
  const stays = (await getBookingsWithArchive({ arrivalTo: to, departureFrom: from })).filter((b) => countsAsSold(b.status));
  for (const b of stays) {
    console.log(`\nSéjour du ${b.arrival} au ${b.departure} : ${(b.numAdult ?? 0) + (b.numChild ?? 0)} voyageur(s)`);
  }
} catch (e) {
  console.log(`\nVoyageurs : non lus (${e instanceof Error ? e.message : "Beds24 indisponible"})`);
}
console.log("\n« jamais lisible » : aucun relevé en mode présence (confort, délestage, hors ligne) ; ce n'est pas « vide ».");
