import { describe, expect, it } from "vitest";
import { presenceStepDelays, roomPresence, tempsEntry, type TempsEntry } from "@/lib/heating-temps";
import type { RadiatorReading } from "@/lib/radiator-load";

/*
 * Chambres restées vides (observation, décision de l'hôte du 25/12/2026) : présence lue dans le
 * journal des températures. Dates et chambres inventées (hiver, UTC+1).
 */

type Room = TempsEntry["rooms"][number];
const room = (mode: string | null, derog: number | undefined, extra: Partial<Room> = {}): Room => ({
  did: "c3",
  zoneId: "1er",
  c: 16,
  mode,
  cftC: 18,
  ...(derog !== undefined && { derog }),
  ...extra,
});
const entry = (hhmm: string, r: Room, situation = "occupied", day = "2030-12-26"): TempsEntry => ({
  at: new Date(`${day}T${String(Number(hhmm.slice(0, 2)) - 1).padStart(2, "0")}:${hhmm.slice(3)}:00Z`).toISOString(),
  situation,
  rooms: [r],
});

describe("tempsEntry — derog_mode enregistré", () => {
  it("présent si lu, absent hors ligne", () => {
    const r: RadiatorReading = { did: "c3", name: "c3", zoneId: "1er", online: true, attrs: { cur_temp: 160, mode: "cft1", derog_mode: 3, cft_temp: 180 } };
    expect(tempsEntry({ at: new Date(), situation: "occupied", readings: [r], held: new Set() }).rooms[0].derog).toBe(3);
    expect(tempsEntry({ at: new Date(), situation: "occupied", readings: [{ ...r, online: false }], held: new Set() }).rooms[0]).not.toHaveProperty("derog");
  });
});

describe("roomPresence", () => {
  it("le premier relevé après un retour en présence ne compte pas (palier encore « cft »)", () => {
    const p = roomPresence([
      entry("06:47", room("cft", 0)), // nuit en confort
      entry("07:02", room("cft", 3)), // retour en présence : palier périmé
      entry("07:17", room("eco", 3)),
      entry("07:32", room("eco", 3)),
    ]);
    expect(p.c3["2030-12-26"]).toEqual({ readable: 2, present: 0, tiers: { eco: 2 } });
  });

  it("présence vue : compteurs, paliers, première et dernière heure", () => {
    const p = roomPresence([
      entry("18:02", room("eco", 3)),
      entry("18:17", room("cft", 3)),
      entry("18:32", room("cft", 3)),
      entry("18:47", room("cft1", 3)),
    ]);
    const d = p.c3["2030-12-26"];
    expect(d.readable).toBe(3);
    expect(d.present).toBe(2);
    expect(d.tiers).toEqual({ cft: 2, cft1: 1 });
    expect(d.firstSeen).toBe("2030-12-26T17:17:00.000Z");
    expect(d.lastSeen).toBe("2030-12-26T17:32:00.000Z");
  });

  it("retour de délestage (éco, derog 0) : le relevé suivant ne compte pas", () => {
    const p = roomPresence([
      entry("17:02", room("eco", 3)),
      entry("17:17", room("eco", 0)), // délestée
      entry("17:32", room("eco", 3)), // palier périmé
      entry("17:47", room("cft", 3)),
    ]);
    // 17 h 02 : pas de relevé précédent, ne compte pas ; 17 h 32 : palier périmé.
    expect(p.c3["2030-12-26"]).toMatchObject({ readable: 1, present: 1 });
  });

  it("override en confort, hors ligne : jamais lisible, distinct de « sans présence »", () => {
    const p = roomPresence([entry("10:02", room("cft", 0)), entry("10:17", room(null, undefined)), entry("10:32", room("cft", 0))]);
    expect(p.c3["2030-12-26"]).toEqual({ readable: 0, present: 0, tiers: {} });
  });

  it("double passage à moins de 10 min : un seul relevé", () => {
    const p = roomPresence([entry("10:02", room("eco", 3)), entry("10:17", room("eco", 3)), entry("10:20", room("eco", 3)), entry("10:32", room("eco", 3))]);
    expect(p.c3["2030-12-26"].readable).toBe(2);
  });

  it("par jour de Paris ; maison non occupée et plage hors bornes ignorées", () => {
    const p = roomPresence(
      [
        entry("19:47", room("eco", 3), "occupied", "2030-12-25"),
        entry("20:02", room("cft", 0), "occupied", "2030-12-25"), // nuit en confort
        entry("08:02", room("eco", 3), "occupied", "2030-12-26"),
        entry("08:17", room("eco", 3), "occupied", "2030-12-26"),
        entry("12:02", room("eco", 3), "turnaround", "2030-12-27"),
        entry("12:17", room("eco", 3), "turnaround", "2030-12-27"),
      ],
      { from: "2030-12-26" },
    );
    expect(Object.keys(p.c3)).toEqual(["2030-12-26"]);
    expect(p.c3["2030-12-26"].readable).toBe(1);
  });

  it("borne « to » ; relevé hors ligne entre deux relevés en présence : le suivant ne compte pas", () => {
    const p = roomPresence(
      [
        entry("10:02", room("eco", 3)),
        entry("10:17", room("eco", 3)),
        entry("10:32", room(null, undefined)), // hors ligne
        entry("10:47", room("cft", 3)), // précédent illisible : ne compte pas
        entry("11:02", room("cft", 3)),
        entry("10:02", room("eco", 3), "occupied", "2030-12-27"),
      ],
      { to: "2030-12-26" },
    );
    expect(Object.keys(p.c3)).toEqual(["2030-12-26"]);
    expect(p.c3["2030-12-26"]).toMatchObject({ readable: 2, present: 1 });
  });

  it("override en présence : lu comme les autres (le radiateur reste en mode présence)", () => {
    const p = roomPresence([entry("10:02", room("eco", 3, { held: true })), entry("10:17", room("cft", 3, { held: true }))]);
    expect(p.c3["2030-12-26"]).toMatchObject({ readable: 1, present: 1 });
  });
});

describe("presenceStepDelays — délais du Heatzy après la dernière présence", () => {
  it("cft à 10 h 17, cft1 à 10 h 47, cft2 à 11 h 17, éco à 12 h 02", () => {
    const d = presenceStepDelays([
      entry("10:02", room("cft", 3)),
      entry("10:17", room("cft", 3)),
      entry("10:32", room("cft", 3)),
      entry("10:47", room("cft1", 3)),
      entry("11:02", room("cft1", 3)),
      entry("11:17", room("cft2", 3)),
      entry("12:02", room("eco", 3)),
      entry("12:17", room("eco", 3)),
    ]);
    // Depuis le dernier cft (10 h 32) ; le premier relevé (10 h 02) n'a pas de précédent.
    expect(d).toEqual({ cft1: [15], cft2: [45], eco: [90] });
  });

  it("une sortie du mode présence (confort de nuit, hors ligne) coupe la mesure", () => {
    const d = presenceStepDelays([
      entry("19:17", room("cft", 3)),
      entry("19:32", room("cft", 3)),
      entry("20:02", room("cft", 0)),
      entry("07:02", room("eco", 3), "occupied", "2030-12-27"),
      entry("07:17", room("eco", 3), "occupied", "2030-12-27"),
    ]);
    expect(d).toEqual({ cft1: [], cft2: [], eco: [] });
  });
});
