import { addDays } from "@sejour/socle/lib/dates";
import { getBookingsWithArchive } from "./bookings";
import { withStayHours } from "./stay-hours";
import { sendWaterHeaterAlert } from "./alerts";
import { formatParisTime } from "./vacant-cut-format";
import { reheatMissing, vacantCutDecision, vacantCutMode, type VacantDecision } from "./vacant-cut";
import { readReheat, saveReheat, saveVacantDecision } from "./vacant-cut-state";

/** Départs relus en arrière (trou en cours) et arrivées relues en avant. */
const LOOKBACK_DAYS = 7;
const HORIZON_DAYS = 60;

/**
 * Passage de la coupure maison vide (lot 1.6), appelé par `water-heater-automation` toutes les
 * 15 min : décision écrite pour la route du Shelly, et alerte si un 300 L rallumé ne chauffe pas
 * dans les 3 h. Ne lève jamais : Beds24 illisible ⇒ rien d'écrit, la décision précédente expire
 * en 1 h et le 300 L reste alors alimenté.
 */
export async function runVacantCut(today: string, now: Date): Promise<(VacantDecision & { mode: string }) | null> {
  const mode = vacantCutMode(process.env.VACANT_CUT_MODE);
  let decision: VacantDecision | null = null;
  if (mode !== "off") {
    try {
      const stays = await withStayHours(
        getBookingsWithArchive({ arrivalTo: addDays(today, HORIZON_DAYS), departureFrom: addDays(today, -LOOKBACK_DAYS) }),
      );
      decision = vacantCutDecision(stays, today, now);
      await saveVacantDecision(decision);
    } catch (e) {
      console.error("[vacant-cut] réservations illisibles:", e instanceof Error ? e.message : e);
    }
  }

  // Rallumé depuis 3 h sans aucune chauffe mesurée par la pince C : une alerte, une seule fois.
  const reheat = await readReheat();
  if (reheatMissing(reheat, now)) {
    await sendWaterHeaterAlert(
      "300 L rallumé mais froid",
      `Le ballon de 300 L a été rallumé à ${formatParisTime(reheat!.since)} avant l'arrivée, mais la pince C ne mesure aucune chauffe depuis 3 h. Contacteur resté ouvert, disjoncteur du 300 L, ou pince C ? Vérifier au tableau.`,
      4,
    ).catch(() => {});
    await saveReheat({ ...reheat!, alerted: true });
  }
  return decision && { ...decision, mode };
}
