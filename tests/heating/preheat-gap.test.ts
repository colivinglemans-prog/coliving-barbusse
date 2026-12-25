import { describe, expect, it } from "vitest";
import {
  alreadyInComfort,
  coldestRoom,
  comfortStartMinute,
  minuteLabel,
  PREHEAT_GAP_MODE,
  preheatDecision,
} from "@/lib/heating-preheat";
import { expectedHeatingMode, resetTarget, type StayDates } from "@/lib/heating-schedule";
import { tempsEntry, zoneRates, type TempsEntry } from "@/lib/heating-temps";
import type { RadiatorReading } from "@/lib/radiator-load";
import type { HeatzyZone } from "@/lib/types";

/*
 * Préchauffe selon l'écart (décision de l'hôte du 25/12/2026) : relevés réels du 25/12 à 15 h 53
 * (chambres 5 et 9 à 11 °C) ; consignes de `data/heatzy-zones.json` (confort 19 °C, 20 °C au
 * dernier étage).
 */

const reading = (did: string, zoneId: string, c: number | null, extra: Partial<RadiatorReading> = {}): RadiatorReading => ({
  did,
  name: did,
  zoneId,
  online: true,
  attrs: c === null ? null : { cur_temp: Math.round(c * 10), mode: "eco", cft_temp: 190 },
  ...extra,
});

const zone = (id: string, dids: string[], extra: Partial<HeatzyZone> = {}): HeatzyZone => ({
  id,
  label: id,
  defaultMode: "fro",
  cftTemp: 190,
  ecoTemp: 150,
  devices: dids.map((did) => ({ did, name: did, defaultMode: "fro" as const })),
  ...extra,
});

describe("comfortStartMinute — arrivée à 17 h, 1 °C/h, 30 min de marge", () => {
  it.each([
    [1, 15 * 60], // 1 h 30 → bornée au plus tard : 15 h, comme avant
    [2, 14 * 60 + 30], // 2 h 30 avant
    [3, 13 * 60 + 30], // 3 h 30 avant
    [5, 11 * 60 + 30], // 5 h 30 avant
    [8, 11 * 60], // 8 h 30 → bornée au plus tôt : 11 h
    [12, 11 * 60],
  ])("écart de %i °C → %i min", (gapC, expected) => {
    expect(comfortStartMinute({ checkInHour: 17, gapC })).toBe(expected);
  });

  it("pièce déjà chaude (écart nul ou négatif) : 15 h, comme avant", () => {
    expect(comfortStartMinute({ checkInHour: 17, gapC: 0 })).toBe(15 * 60);
    expect(comfortStartMinute({ checkInHour: 17, gapC: -2 })).toBe(15 * 60);
  });

  it("décalage des étages appliqué aux deux bornes", () => {
    expect(comfortStartMinute({ checkInHour: 17, gapC: 12, staggerMinutes: -15 })).toBe(10 * 60 + 45);
    expect(comfortStartMinute({ checkInHour: 17, gapC: 0, staggerMinutes: 15 })).toBe(15 * 60 + 15);
  });

  it("arrivée anticipée à 8 h : au plus tôt 2 h ; arrivée à 5 h : bornée à minuit", () => {
    expect(comfortStartMinute({ checkInHour: 8, gapC: 12 })).toBe(2 * 60);
    expect(comfortStartMinute({ checkInHour: 5, gapC: 12, staggerMinutes: -15 })).toBe(0);
  });

  it("vitesse mesurée plus rapide : départ plus tard", () => {
    expect(comfortStartMinute({ checkInHour: 17, gapC: 8, rateCPerH: 2 })).toBe(12 * 60 + 30);
  });

  it("libellé", () => {
    expect(minuteLabel(11 * 60)).toBe("11 h");
    expect(minuteLabel(11 * 60 + 5)).toBe("11 h 05");
  });
});

describe("alreadyInComfort — repli quand la mémoire est illisible (relecture Fable)", () => {
  const z = zone("dernier", ["c7", "c8", "c9"]);
  const inMode = (did: string, mode: string, extra: Partial<RadiatorReading> = {}): RadiatorReading => ({
    did,
    name: did,
    zoneId: "dernier",
    online: true,
    attrs: { cur_temp: 120, mode, cft_temp: 200 },
    ...extra,
  });

  it("une chambre verrouillée en hors-gel n'empêche pas de reconnaître la zone partie", () => {
    const r = [inMode("c7", "fro"), inMode("c8", "cft"), inMode("c9", "cft")];
    expect(alreadyInComfort(z, r, new Set(["c7"]))).toBe(true);
  });

  it("cft1 / cft2 comptent comme confort ; un override en confort ne compte pas", () => {
    expect(alreadyInComfort(z, [inMode("c8", "cft2")], new Set())).toBe(true);
    expect(alreadyInComfort(z, [inMode("c8", "cft"), inMode("c9", "eco")], new Set(["c8"]))).toBe(false);
  });

  it("zone en éco, hors ligne ou d'une autre zone : non", () => {
    expect(alreadyInComfort(z, [inMode("c8", "eco"), inMode("c9", "fro")], new Set())).toBe(false);
    expect(alreadyInComfort(z, [inMode("c8", "cft", { online: false })], new Set())).toBe(false);
    expect(alreadyInComfort(z, [inMode("c8", "cft", { zoneId: "1er" })], new Set())).toBe(false);
  });
});

describe("coldestRoom — pièces retenues", () => {
  const z = zone("dernier", ["c7", "c8", "c9"]);

  it("la plus froide des chambres (25/12 : chambre 9 à 10,9 °C)", () => {
    const r = [reading("c7", "dernier", 15.4), reading("c8", "dernier", 16.2), reading("c9", "dernier", 10.9)];
    expect(coldestRoom(z, r, new Set())).toEqual({ name: "c9", c: 10.9 });
  });

  it("écarte verrouillés et overrides, hors ligne, lectures aberrantes ou absentes", () => {
    const r = [
      reading("c7", "dernier", 15.4),
      reading("c8", "dernier", 2),
      reading("c9", "dernier", 10.9),
    ];
    expect(coldestRoom(z, r, new Set(["c9"]))).toEqual({ name: "c7", c: 15.4 });
    expect(coldestRoom(z, [reading("c9", "dernier", 10.9, { online: false })], new Set())).toBeNull();
    expect(coldestRoom(z, [reading("c9", "dernier", null)], new Set())).toBeNull();
    expect(coldestRoom(z, [reading("c9", "dernier", 35)], new Set())).toBeNull();
  });

  it("écarte les vérandas (`preheatIgnore`), un radiateur hors alertes ou non appairé", () => {
    const rdc: HeatzyZone = {
      ...zone("rdc", []),
      devices: [
        { did: "salon", name: "Salon", defaultMode: "fro" },
        { did: "verG", name: "Véranda G", defaultMode: "fro", preheatIgnore: true },
        { did: "verD", name: "Véranda D", defaultMode: "fro", alerts: false },
        { did: "x", name: "X", defaultMode: "fro", unpaired: true },
      ],
    };
    const r = [reading("salon", "rdc", 17.7), reading("verG", "rdc", 9), reading("verD", "rdc", 8), reading("x", "rdc", 7)];
    expect(coldestRoom(rdc, r, new Set())?.c).toBe(17.7);
  });

  it("ne lit que les radiateurs de la zone", () => {
    expect(coldestRoom(z, [reading("c9", "1er", 10)], new Set())).toBeNull();
  });
});

describe("preheatDecision", () => {
  const z = zone("dernier", ["c9"], { cftTemp: 200, staggerMinutes: -15 });
  const base = {
    zone: z,
    readings: [reading("c9", "dernier", 10.9)],
    excluded: new Set<string>(),
    checkInHour: 17,
    started: false,
    now: new Date("2026-12-25T09:45:00Z"),
  };

  it("25/12, chambre 9 à 10,9 °C pour 20 °C : départ à 10 h 45 (au plus tôt, décalage −15)", () => {
    expect(preheatDecision({ ...base, situation: "arrival-morning", minuteOfDay: 10 * 60 + 30 })).toMatchObject({
      kind: "wait",
      startMinute: 10 * 60 + 45,
      gapC: 9.1,
    });
    const d = preheatDecision({ ...base, situation: "arrival-morning", minuteOfDay: 10 * 60 + 47 });
    expect(d.kind).toBe("start");
    if (d.kind === "start") expect(d.entry).toMatchObject({ coldest: "c9", coldestC: 10.9, gapC: 9.1, startMinute: 645 });
  });

  it("zone déjà partie : gardée, même si l'écart s'est resserré", () => {
    expect(
      preheatDecision({ ...base, readings: [reading("c9", "dernier", 19.5)], situation: "preheat-eco", minuteOfDay: 13 * 60, started: true }),
    ).toEqual({ kind: "keep" });
  });

  it("hors des situations de préchauffe : rien (rotation, occupé, départ, maison vide)", () => {
    for (const situation of ["turnaround", "occupied", "checkout", "vacant", "preheat-cft"] as const) {
      expect(preheatDecision({ ...base, situation, minuteOfDay: 12 * 60, started: true })).toEqual({ kind: "none" });
    }
  });

  it("aucune lecture valable : rien, la zone garde les heures fixes", () => {
    expect(preheatDecision({ ...base, readings: [], situation: "arrival-morning", minuteOfDay: 12 * 60 })).toEqual({ kind: "none" });
  });
});

describe("expectedHeatingMode / resetTarget avec une zone partie en confort", () => {
  const TODAY = "2026-12-25";
  const arrival: StayDates[] = [{ arrival: TODAY, departure: "2026-12-27" }];
  const rotation: StayDates[] = [
    { arrival: "2026-12-22", departure: TODAY },
    { arrival: TODAY, departure: "2026-12-27" },
  ];
  const z = { staggerMinutes: 0 };

  it("sans l'option : inchangé (hors-gel à 11 h, éco à 13 h, confort à 15 h)", () => {
    expect(expectedHeatingMode(arrival, TODAY, 11, z, 0).mode).toBe("fro");
    expect(expectedHeatingMode(arrival, TODAY, 13, z, 0).mode).toBe("eco");
    expect(expectedHeatingMode(arrival, TODAY, 15, z, 0).mode).toBe("cft");
  });

  it("partie en confort : confort à 11 h et 13 h ; maison occupée à 18 h : règle normale", () => {
    expect(expectedHeatingMode(arrival, TODAY, 11, z, 0, true).mode).toBe("cft");
    expect(expectedHeatingMode(arrival, TODAY, 13, z, 0, true).mode).toBe("cft");
    expect(expectedHeatingMode(arrival, TODAY, 18, z, 0, true)).toEqual(expectedHeatingMode(arrival, TODAY, 18, z, 0));
  });

  it("jour de rotation : éco inchangé, même avec l'option (décision de l'hôte)", () => {
    expect(expectedHeatingMode(rotation, TODAY, 12, z, 0, true).mode).toBe("eco");
    expect(resetTarget(rotation, TODAY, 12, z, { defaultMode: "fro" }, 12, true).mode).toBe("eco");
  });

  it("1er étage (+15 min) parti en confort : confort sans trou de 15 h 00 à 15 h 14 (relecture Fable)", () => {
    const first = { staggerMinutes: 15 };
    for (const [h, m] of [[14, 54], [15, 0], [15, 9], [15, 14], [15, 24]] as const) {
      expect(expectedHeatingMode(arrival, TODAY, h, first, m, true).mode).toBe("cft");
      expect(resetTarget(arrival, TODAY, h, first, { defaultMode: "fro" }, m, true).mode).toBe("cft");
    }
    // Sans l'option : le retard d'un quart d'heure du 1er reste (éco à 15 h 09).
    expect(expectedHeatingMode(arrival, TODAY, 15, first, 9).mode).toBe("eco");
    // Dernier étage (−15) : confort aussi juste avant 15 h.
    expect(expectedHeatingMode(arrival, TODAY, 14, { staggerMinutes: -15 }, 50, true).mode).toBe("cft");
  });

  it("reset de 12 h 12 : ne remet pas en éco une zone partie à 11 h", () => {
    expect(resetTarget(arrival, TODAY, 12, z, { defaultMode: "fro" }, 12)).toEqual({ mode: "eco", occupied: true });
    expect(resetTarget(arrival, TODAY, 12, z, { defaultMode: "fro" }, 12, true)).toEqual({ mode: "cft", occupied: true });
    // 8 h 12 : sans l'option, hors-gel par défaut ; partie, confort.
    expect(resetTarget(arrival, TODAY, 8, z, { defaultMode: "fro" }, 12, true)).toEqual({ mode: "cft", occupied: true });
  });
});

describe("journal des températures et vitesse mesurée", () => {
  const entry = (at: string, c: number, extra: Partial<TempsEntry["rooms"][number]> = {}): TempsEntry => ({
    at,
    situation: "preheat-eco",
    rooms: [{ did: "c9", zoneId: "dernier", c, mode: "cft", cftC: 20, ...extra }],
  });

  it("une montée de 11 à 14 °C en 2 h : 1,5 °C/h", () => {
    const entries = [11, 11.75, 12.5, 13.25, 14].map((c, i) => entry(`2026-12-25T${10 + Math.floor(i / 2)}:${i % 2 === 0 ? "00" : "30"}:00Z`, c));
    expect(zoneRates(entries)).toEqual({ dernier: { rateCPerH: 1.5, runs: 1 } });
  });

  it("ignorée : trop courte, pièce tenue à la main, hors-gel, trou de relevés", () => {
    expect(zoneRates([entry("2026-12-25T10:00:00Z", 11), entry("2026-12-25T10:30:00Z", 13)])).toEqual({});
    expect(
      zoneRates([entry("2026-12-25T10:00:00Z", 11, { held: true }), entry("2026-12-25T12:00:00Z", 14, { held: true })]),
    ).toEqual({});
    expect(zoneRates([entry("2026-12-25T10:00:00Z", 11, { mode: "fro" }), entry("2026-12-25T12:00:00Z", 14, { mode: "fro" })])).toEqual({});
    expect(zoneRates([entry("2026-12-25T10:00:00Z", 11), entry("2026-12-25T12:00:00Z", 14)])).toEqual({});
  });

  it("s'arrête à 1 °C sous la consigne", () => {
    const entries = [
      entry("2026-12-25T10:00:00Z", 16),
      entry("2026-12-25T10:30:00Z", 17),
      entry("2026-12-25T11:00:00Z", 18),
      entry("2026-12-25T11:30:00Z", 19.5),
    ];
    // 19,5 n'est plus à plus de 1 °C sous 20 : la montée compte de 10 h à 11 h (2 °C/h).
    expect(zoneRates(entries)).toEqual({ dernier: { rateCPerH: 2, runs: 1 } });
  });

  it("entrée d'un passage : températures en dixièmes, radiateur hors ligne à null, tenu marqué", () => {
    const e = tempsEntry({
      at: new Date("2026-12-25T14:53:00Z"),
      situation: "preheat-cft",
      outdoorC: 2.5,
      readings: [reading("c9", "dernier", 10.9), reading("c5", "1er", 11.3, { online: false })],
      held: new Set(["c9"]),
    });
    expect(e.rooms).toEqual([
      { did: "c9", zoneId: "dernier", c: 10.9, mode: "eco", cftC: 19, held: true },
      { did: "c5", zoneId: "1er", c: null, mode: null, cftC: null },
    ]);
    expect(e.outdoorC).toBe(2.5);
  });
});

it("livré en observation : rien n'est appliqué aux radiateurs avant l'accord de l'hôte", () => {
  expect(PREHEAT_GAP_MODE).toBe("observe");
});
