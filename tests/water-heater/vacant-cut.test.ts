import { describe, expect, it } from "vitest";
import {
  nextReheat,
  reheatMissing,
  vacantCutDecision,
  vacantCutForShelly,
  vacantCutMode,
  VACANT_DECISION_STALE_MS,
  type VacantStay,
} from "@/lib/vacant-cut";
import { vacantEvent } from "@/lib/power-journal";
import { parseReading, type PowerReading } from "@/lib/power-reading";

// Dates inventées (dépôt public). Décembre : Paris = UTC+1.
const paris = (day: string, hour: number, minute = 0) =>
  new Date(`${day}T${String(hour - 1).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00Z`);

const stays: VacantStay[] = [
  { arrival: "2026-12-18", departure: "2026-12-21" },
  { arrival: "2026-12-26", departure: "2026-12-28" },
];

describe("vacantCutDecision", () => {
  it("coupe à partir de 14 h le jour du départ, rallume 24 h avant l'arrivée suivante", () => {
    const at13 = vacantCutDecision(stays, "2026-12-21", paris("2026-12-21", 13, 50));
    expect(at13.cut).toBe(false);
    expect(at13.gapNights).toBe(5);
    expect(at13.from).toBe(paris("2026-12-21", 14).toISOString());
    expect(at13.until).toBe(paris("2026-12-25", 17).toISOString());

    expect(vacantCutDecision(stays, "2026-12-21", paris("2026-12-21", 14, 2)).cut).toBe(true);
    expect(vacantCutDecision(stays, "2026-12-23", paris("2026-12-23", 9)).cut).toBe(true);
    expect(vacantCutDecision(stays, "2026-12-25", paris("2026-12-25", 16, 59)).cut).toBe(true);
    expect(vacantCutDecision(stays, "2026-12-25", paris("2026-12-25", 17)).cut).toBe(false);
  });

  it("ne coupe jamais pendant un séjour", () => {
    const d = vacantCutDecision(stays, "2026-12-19", paris("2026-12-19", 3));
    expect(d.cut).toBe(false);
    expect(d.from).toBeNull();
  });

  it("ne coupe pas un trou de moins de 3 nuits", () => {
    const short: VacantStay[] = [
      { arrival: "2026-12-18", departure: "2026-12-21" },
      { arrival: "2026-12-23", departure: "2026-12-25" },
    ];
    const d = vacantCutDecision(short, "2026-12-21", paris("2026-12-21", 20));
    expect(d.cut).toBe(false);
    expect(d.gapNights).toBe(2);
    expect(d.nextArrival).toBe("2026-12-23");
  });

  it("coupe un trou d'exactement 3 nuits", () => {
    const three: VacantStay[] = [
      { arrival: "2026-12-18", departure: "2026-12-21" },
      { arrival: "2026-12-24", departure: "2026-12-26" },
    ];
    expect(vacantCutDecision(three, "2026-12-22", paris("2026-12-22", 10)).cut).toBe(true);
  });

  it("suit les heures convenues : départ tardif et arrivée anticipée", () => {
    const agreed: VacantStay[] = [
      { arrival: "2026-12-18", departure: "2026-12-21", departureHour: 16 },
      { arrival: "2026-12-26", departure: "2026-12-28", arrivalHour: 10 },
    ];
    const d = vacantCutDecision(agreed, "2026-12-21", paris("2026-12-21", 15));
    expect(d.cut).toBe(false);
    expect(d.from).toBe(paris("2026-12-21", 17).toISOString());
    expect(d.until).toBe(paris("2026-12-25", 10).toISOString());
  });

  it("ignore les annulées, garde les options et demandes", () => {
    const withCancelled: VacantStay[] = [
      ...stays,
      { arrival: "2026-12-22", departure: "2026-12-24", status: "cancelled" },
    ];
    expect(vacantCutDecision(withCancelled, "2026-12-22", paris("2026-12-22", 12)).cut).toBe(true);
    const withRequest: VacantStay[] = [...stays, { arrival: "2026-12-22", departure: "2026-12-24", status: "request" }];
    expect(vacantCutDecision(withRequest, "2026-12-22", paris("2026-12-22", 12)).cut).toBe(false);
  });

  it("sans arrivée connue, la coupure n'a pas de fin ; sans départ connu, pas de début", () => {
    const onlyPast: VacantStay[] = [{ arrival: "2026-12-18", departure: "2026-12-21" }];
    const d = vacantCutDecision(onlyPast, "2026-12-22", paris("2026-12-22", 12));
    expect(d).toMatchObject({ cut: true, until: null, nextArrival: null, gapNights: null });

    const onlyFuture: VacantStay[] = [{ arrival: "2026-12-30", departure: "2027-01-02" }];
    const e = vacantCutDecision(onlyFuture, "2026-12-22", paris("2026-12-22", 12));
    expect(e).toMatchObject({ cut: true, from: null, nextArrival: "2026-12-30" });
    expect(vacantCutDecision(onlyFuture, "2026-12-29", paris("2026-12-29", 17)).cut).toBe(false);
  });

  it("le jour d'une rotation (départ et arrivée le même jour), jamais de coupure", () => {
    const rotation: VacantStay[] = [
      { arrival: "2026-12-18", departure: "2026-12-21" },
      { arrival: "2026-12-21", departure: "2026-12-23" },
    ];
    expect(vacantCutDecision(rotation, "2026-12-21", paris("2026-12-21", 15)).cut).toBe(false);
  });
});

describe("mode et réponse au Shelly", () => {
  it("observe par défaut", () => {
    expect(vacantCutMode(undefined)).toBe("observe");
    expect(vacantCutMode("n'importe quoi")).toBe("observe");
    expect(vacantCutMode(" LIVE ")).toBe("live");
    expect(vacantCutMode("off")).toBe("off");
  });

  it("ne demande la coupure qu'en live, sur une décision récente", () => {
    const now = paris("2026-12-22", 12);
    const decision = vacantCutDecision(stays, "2026-12-22", now);
    expect(vacantCutForShelly(decision, "live", now)).toBe(true);
    expect(vacantCutForShelly(decision, "observe", now)).toBe(false);
    expect(vacantCutForShelly(decision, "off", now)).toBe(false);
    expect(vacantCutForShelly(null, "live", now)).toBe(false);
    const late = new Date(now.getTime() + VACANT_DECISION_STALE_MS);
    expect(vacantCutForShelly(decision, "live", late)).toBe(false);
    expect(vacantCutForShelly({ ...decision, cut: false }, "live", now)).toBe(false);
  });
});

describe("chauffe après le rallumage", () => {
  it("note la chauffe puis la fin de chauffe", () => {
    let s = { since: "2026-12-25T16:00:00Z" };
    const a = nextReheat(s, 0.03, "2026-12-25T16:01:00Z");
    expect(a.event).toBeNull();
    const b = nextReheat(a.state, 12.4, "2026-12-25T16:20:00Z");
    expect(b.event).toBe("heating");
    const c = nextReheat(b.state, 12.1, "2026-12-25T17:00:00Z");
    expect(c.event).toBeNull();
    const d = nextReheat(c.state, 0.03, "2026-12-25T20:10:00Z");
    expect(d.event).toBe("hot");
    expect(d.state).toMatchObject({ heatedAt: "2026-12-25T16:20:00Z", hotAt: "2026-12-25T20:10:00Z" });
    s = d.state;
    expect(nextReheat(s, 12, "2026-12-26T08:00:00Z").event).toBeNull();
  });

  it("alerte une fois, 3 h après un rallumage sans chauffe", () => {
    const since = "2026-12-25T16:00:00Z";
    expect(reheatMissing({ since }, new Date("2026-12-25T18:59:00Z"))).toBe(false);
    expect(reheatMissing({ since }, new Date("2026-12-25T19:00:00Z"))).toBe(true);
    expect(reheatMissing({ since, alerted: true }, new Date("2026-12-25T20:00:00Z"))).toBe(false);
    expect(reheatMissing({ since, heatedAt: "2026-12-25T16:05:00Z" }, new Date("2026-12-25T20:00:00Z"))).toBe(false);
    expect(reheatMissing(null, new Date())).toBe(false);
  });
});

describe("mesure du Shelly : champ vacant", () => {
  const now = new Date("2026-12-22T11:00:00Z");
  const body = { a: 3, b: 0.5, c: 0.03, peakA: 3.2, shed: false };

  it("accepte un vacant booléen, refuse le reste", () => {
    expect(parseReading({ ...body, vacant: true }, now)?.vacant).toBe(true);
    expect(parseReading(body, now)?.vacant).toBeUndefined();
    expect(parseReading({ ...body, vacant: "oui" }, now)).toBeNull();
  });

  it("journalise la coupure et le rallumage", () => {
    const r = (vacant: boolean | undefined, at: string): PowerReading => ({ ...body, at, vacant });
    expect(vacantEvent(null, r(true, "2026-12-22T11:00:00Z"))).toBeNull();
    expect(vacantEvent(r(undefined, "a"), r(false, "b"))).toBeNull();
    expect(vacantEvent(r(false, "a"), r(true, "b"))).toEqual({ at: "b", kind: "vacant-on" });
    expect(vacantEvent(r(true, "a"), r(false, "c"))).toEqual({ at: "c", kind: "vacant-off" });
  });
});
