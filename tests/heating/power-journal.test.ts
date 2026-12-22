/** Journal du délestage (lot 1.5, `lib/power-journal.ts`). Données inventées. */
import { describe, expect, it } from "vitest";
import { nextPowerDay, parisDate, shedEvent } from "@/lib/power-journal";
import type { PowerReading } from "@/lib/power-reading";

const r = (at: string, a: number, shed = false, peakA = a): PowerReading => ({ at, a, b: 0, c: 0, peakA, shed });

describe("parisDate", () => {
  it("le jour de Paris, pas celui d'UTC", () => {
    expect(parisDate("2030-01-15T22:59:00Z")).toBe("2030-01-15");
    expect(parisDate("2030-01-15T23:01:00Z")).toBe("2030-01-16");
    expect(parisDate("2030-07-15T22:01:00Z")).toBe("2030-07-16");
  });
});

describe("nextPowerDay", () => {
  it("garde la pointe et son heure, compte les minutes délestées et les mesures", () => {
    let day = nextPowerDay(null, r("2030-01-15T19:00:00Z", 30));
    day = nextPowerDay(day, r("2030-01-15T19:01:00Z", 44, true, 47.5));
    day = nextPowerDay(day, r("2030-01-15T19:02:00Z", 33, true));
    expect(day).toEqual({ date: "2030-01-15", maxA: 47.5, maxAt: "2030-01-15T19:01:00Z", shedMinutes: 2, readings: 3 });
  });

  it("un nouveau jour de Paris repart de zéro", () => {
    const day = nextPowerDay(
      { date: "2030-01-15", maxA: 50, maxAt: "x", shedMinutes: 9, readings: 900 },
      r("2030-01-15T23:05:00Z", 12),
    );
    expect(day).toMatchObject({ date: "2030-01-16", maxA: 12, shedMinutes: 0, readings: 1 });
  });
});

describe("shedEvent", () => {
  it("relais fermé puis ouvert : coupé (avec la pointe), puis rendu", () => {
    expect(shedEvent(r("t0", 30), r("t1", 44, true, 46.2))).toEqual({ at: "t1", kind: "shed-on", detail: "46,2 A" });
    expect(shedEvent(r("t1", 28, true), r("t2", 27))).toEqual({ at: "t2", kind: "shed-off", detail: "27,0 A" });
  });

  it("pas de changement, ou pas de mesure précédente : rien", () => {
    expect(shedEvent(r("t0", 30, true), r("t1", 31, true))).toBeNull();
    expect(shedEvent(null, r("t1", 46, true))).toBeNull();
  });
});
