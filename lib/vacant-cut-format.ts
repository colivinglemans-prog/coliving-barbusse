/** « 22/12 à 17 h 05 », heure de Paris, pour les alertes de la coupure maison vide. */
export function formatParisTime(iso: string): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", timeZone: "Europe/Paris" });
  const [h, m] = d
    .toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" })
    .split(":");
  return `${day} à ${Number(h)} h ${m}`;
}
