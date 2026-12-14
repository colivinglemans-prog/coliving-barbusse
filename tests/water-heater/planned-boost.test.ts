import { describe, expect, it, vi } from "vitest";
import {
  boostIsPlanned,
  eveningCold,
  isArrivalDay,
  plannedActive,
  plannedRecent,
  rechargeDecision,
  RECHARGE,
  type PlannedBoost,
} from "@/lib/water-heater-planned";
import { applyWaterHeaterCommands } from "@/lib/water-heater-commands";

// Données inventées. 15 h à Paris (UTC+1 en hiver).
const NOW = new Date("2030-01-15T14:00:00Z");
const at = (h: number, m = 0) => h * 60 + m;
const base = {
  current: null as PlannedBoost | null,
  guests: 12,
  arrivalDay: false,
  minuteOfDay: at(15),
  water: 45 as number | undefined,
  radiatorsW: 3000 as number | null,
  now: NOW,
};
const running = (over: Partial<PlannedBoost> = {}): PlannedBoost => ({
  reason: "recharge",
  startedAt: "2030-01-15T13:00:00Z",
  until: "2030-01-15T16:00:00Z",
  stopAtC: 55,
  ...over,
});

describe("rechargeDecision — démarrage", () => {
  it("eau à 45 °C à 15 h, voyageurs, radiateurs à 3 kW : lancée jusqu'à 55 °C, 3 h au plus", () => {
    const d = rechargeDecision(base);
    expect(d.action).toBe("start");
    if (d.action !== "start") return;
    expect(d.boost).toMatchObject({ reason: "recharge", stopAtC: 55, startedAt: NOW.toISOString() });
    // 15 h + 3 h = 18 h, la fin de la plage : 17:00Z.
    expect(d.boost.until).toBe("2030-01-15T17:00:00.000Z");
  });

  it("lancée à 16 h 30 : arrêtée à 18 h, fin de la plage, pas à 19 h 30", () => {
    const d = rechargeDecision({ ...base, minuteOfDay: at(16, 30), now: new Date("2030-01-15T15:30:00Z") });
    expect(d.action === "start" && d.boost.until).toBe("2030-01-15T17:00:00.000Z");
  });

  it("eau à 50 °C ou plus : rien", () => {
    expect(rechargeDecision({ ...base, water: 50 }).action).toBe("none");
  });

  it("hors de la plage 14 h-18 h : rien", () => {
    expect(rechargeDecision({ ...base, minuteOfDay: at(13, 53) }).action).toBe("none");
    expect(rechargeDecision({ ...base, minuteOfDay: at(18, 8) }).action).toBe("none");
  });

  it("jour d'arrivée : le matin (10 h-14 h), pas l'après-midi", () => {
    expect(rechargeDecision({ ...base, arrivalDay: true, minuteOfDay: at(10, 8) }).action).toBe("start");
    expect(rechargeDecision({ ...base, arrivalDay: true, minuteOfDay: at(15) }).action).toBe("none");
    const d = rechargeDecision({ ...base, arrivalDay: true, minuteOfDay: at(12, 38), now: new Date("2030-01-15T11:38:00Z") });
    expect(d.action === "start" && d.boost.until).toBe("2030-01-15T13:00:00.000Z"); // 14 h à Paris
  });

  it("radiateurs estimés à 6 kW ou plus, ou inconnus : rien", () => {
    expect(rechargeDecision({ ...base, radiatorsW: RECHARGE.maxRadiatorsW }).action).toBe("none");
    expect(rechargeDecision({ ...base, radiatorsW: null }).action).toBe("none");
  });

  it("maison vide, ou sondes aberrantes : rien", () => {
    expect(rechargeDecision({ ...base, guests: 0 }).action).toBe("none");
    expect(rechargeDecision({ ...base, water: undefined }).action).toBe("none");
  });
});

describe("rechargeDecision — en cours", () => {
  it("marche forcée de la relance en cours : la recharge ne la gère pas, ni ne s'empile", () => {
    const kick = running({ reason: "kick", stopAtC: 40 });
    expect(rechargeDecision({ ...base, current: kick, radiatorsW: 9000 }).action).toBe("none");
  });

  const cur = { ...base, current: running(), water: 50 };

  it("eau sous 55 °C, avant l'échéance : continue, même au-dessus de 50 °C", () => {
    expect(rechargeDecision(cur).action).toBe("keep");
  });

  it("arrêtée à 55 °C", () => {
    expect(rechargeDecision({ ...cur, water: 55 })).toEqual({ action: "stop", reason: "eau à 55 °C" });
  });

  it("arrêtée à l'échéance", () => {
    expect(rechargeDecision({ ...cur, now: new Date("2030-01-15T16:00:00Z") }).action).toBe("stop");
  });

  it("arrêtée si les radiateurs dépassent 6 kW ou deviennent inconnus", () => {
    expect(rechargeDecision({ ...cur, radiatorsW: 6500 }).action).toBe("stop");
    expect(rechargeDecision({ ...cur, radiatorsW: null }).action).toBe("stop");
  });

  it("arrêtée si les voyageurs partent", () => {
    expect(rechargeDecision({ ...cur, guests: 0 }).action).toBe("stop");
  });

  it("une recharge finie ne redémarre que sur une eau sous 50 °C", () => {
    const ended = running({ endedAt: "2030-01-15T13:45:00Z" });
    expect(rechargeDecision({ ...base, current: ended, water: 52 }).action).toBe("none");
    expect(rechargeDecision({ ...base, current: ended, water: 45 }).action).toBe("start");
  });
});

describe("marche forcée planifiée : à qui est le boost, et l'appoint excusé", () => {
  it("en cours : active, récente, le boost est le sien", () => {
    expect(plannedActive(running())).toBe(true);
    expect(plannedRecent(running(), NOW)).toBe(true);
    expect(boostIsPlanned(running(), "2030-01-15T13:08:00Z")).toBe(true);
  });

  it("finie depuis moins de 2 h : appoint encore excusé ; plus de 2 h : non", () => {
    const ended = running({ endedAt: "2030-01-15T13:00:00Z" });
    expect(plannedActive(ended)).toBe(false);
    expect(plannedRecent(ended, new Date("2030-01-15T14:59:00Z"))).toBe(true);
    expect(plannedRecent(ended, new Date("2030-01-15T15:01:00Z"))).toBe(false);
  });

  it("un boost vu après la fin a été lancé à la main", () => {
    const ended = running({ endedAt: "2030-01-15T13:00:00Z" });
    expect(boostIsPlanned(ended, "2030-01-15T12:08:00Z")).toBe(true);
    expect(boostIsPlanned(ended, "2030-01-15T13:23:00Z")).toBe(false);
    expect(boostIsPlanned(null, "2030-01-15T13:23:00Z")).toBe(false);
  });
});

describe("isArrivalDay", () => {
  it("un séjour qui commence aujourd'hui", () => {
    expect(isArrivalDay([{ arrival: "2030-01-15", departure: "2030-01-17" }], "2030-01-15")).toBe(true);
    expect(isArrivalDay([{ arrival: "2030-01-14", departure: "2030-01-17" }], "2030-01-15")).toBe(false);
  });
});

describe("eveningCold — eau froide à 18 h", () => {
  it("sous 40 °C à 18 h avec des voyageurs", () => {
    expect(eveningCold({ hour: 18, guests: 12, water: 38 })).toBe(true);
  });

  it("à une autre heure, à 40 °C, maison vide ou sondes aberrantes : rien", () => {
    expect(eveningCold({ hour: 19, guests: 12, water: 30 })).toBe(false);
    expect(eveningCold({ hour: 18, guests: 12, water: 40 })).toBe(false);
    expect(eveningCold({ hour: 18, guests: 0, water: 30 })).toBe(false);
    expect(eveningCold({ hour: 18, guests: 12, water: undefined })).toBe(false);
  });
});

describe("applyWaterHeaterCommands — allumage du boost planifié", () => {
  const cmd = () => ({
    setBoostMode: vi.fn(async () => {}),
    setDHWMode: vi.fn(async () => {}),
    setTargetTemperature: vi.fn(async () => {}),
    setAbsenceMode: vi.fn(async () => {}),
  });

  it("boost éteint, attendu allumé : allumé, rien d'autre", async () => {
    const c = cmd();
    const status = { boostActive: false, mode: "manualEcoActive", targetTemperature: 60, absenceActive: false };
    const r = await applyWaterHeaterCommands(
      status,
      { boost: true, mode: "manualEcoActive", targetTemperature: 60, absence: false },
      c,
    );
    expect(c.setBoostMode).toHaveBeenCalledWith(true);
    expect(c.setDHWMode).not.toHaveBeenCalled();
    expect(c.setTargetTemperature).not.toHaveBeenCalled();
    expect(r.applied).toEqual(["boost off → on (marche forcée planifiée)"]);
  });

  it("boost déjà allumé : rien de renvoyé", async () => {
    const c = cmd();
    const status = { boostActive: true, mode: "manualEcoActive", targetTemperature: 60, absenceActive: false };
    await applyWaterHeaterCommands(status, { boost: true, mode: "manualEcoActive", targetTemperature: 60, absence: false }, c);
    expect(c.setBoostMode).not.toHaveBeenCalled();
  });
});
