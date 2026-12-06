import { describe, expect, it } from "vitest";
import { nextAlertState, type AlertState } from "@sejour/socle/lib/alert-state";
import { heatingFindings, type Verdict } from "@/lib/water-heater-heating";

/** Rejoue des passages comme la route : constats → nextAlertState (confirmation sur deux passages). */
function replay(passes: { dead: Verdict; stalled: Verdict; guests?: number; water?: number }[]) {
  let state: AlertState | null = null;
  const actions: string[] = [];
  let t = Date.parse("2026-12-05T12:00:00Z");
  for (const p of passes) {
    const open = new Set(state && state.open ? Object.keys(state.failing) : []);
    const findings = heatingFindings({ dead: p.dead, stalled: p.stalled, open, guests: p.guests ?? 16, water: p.water ?? 13, target: 55 });
    const inputs = findings.map((f) => ({ id: f.id, status: "fail" as const, severity: "blocking" as const, gravity: f.priority }));
    const tr = nextAlertState(state, inputs, new Date(t), { confirmAfter: 2 });
    actions.push(tr.action);
    state = tr.state;
    t += 15 * 60 * 1000;
  }
  return actions;
}

describe("constats de chauffe : séquence du 5-6/12/2026", () => {
  it("panne : alerte au 2e passage, rien de plus, pas de faux retour sur un trou de mesure ni au départ", () => {
    const a = replay([
      { dead: null, stalled: null }, // moins d'1 h de recul
      { dead: true, stalled: null },
      { dead: true, stalled: null }, // confirmé → alerte
      { dead: null, stalled: null }, // capteur d'énergie illisible : reconduit
      { dead: true, stalled: true },
      { dead: true, stalled: true, guests: 0 }, // départ du groupe : gravité 3, rien ne part
      { dead: false, stalled: false }, // les deux compteurs repartent → retour
    ]);
    expect(a.filter((x) => x === "open")).toHaveLength(1);
    expect(a.indexOf("open")).toBe(2);
    expect(a.filter((x) => x === "recover")).toHaveLength(1);
    expect(a.at(-1)).toBe("recover");
  });

  it("un true isolé, puis des passages « on ne sait pas », puis un autre true : pas d'alerte", () => {
    const a = replay([
      { dead: null, stalled: true, water: 50 },
      { dead: null, stalled: null },
      { dead: null, stalled: null },
      { dead: null, stalled: true, water: 50 },
    ]);
    expect(a).not.toContain("open");
  });

  it("PAC à l'arrêt sans compteur d'énergie : le retour vient du compteur de la PAC seul", () => {
    const a = replay([
      { dead: null, stalled: true },
      { dead: null, stalled: true },
      { dead: null, stalled: false },
    ]);
    expect(a).toEqual(expect.arrayContaining(["open", "recover"]));
  });

  it("gravités : thermo arrêté 5 avec voyageurs, 3 maison vide ; PAC 4 sur eau froide, 3 si l'appoint compense", () => {
    const f = (guests: number, water: number) =>
      heatingFindings({ dead: true, stalled: true, open: new Set(), guests, water, target: 55 });
    expect(f(16, 13).map((x) => x.priority)).toEqual([5, 4]);
    expect(f(0, 13).map((x) => x.priority)).toEqual([3, 3]);
    expect(heatingFindings({ dead: null, stalled: true, open: new Set(), guests: 16, water: 55, target: 55 })[0].priority).toBe(3);
  });
});

describe("température extérieure et code d'erreur", () => {
  const base = { dead: null as Verdict, stalled: true as Verdict, open: new Set<string>(), guests: 16, water: 13, target: 55 };
  const pac = (outdoorC: number | null, over: Partial<typeof base> = {}) =>
    heatingFindings({ ...base, ...over, outdoorC }).find((f) => f.id === "pac-stalled")!;

  it("sous 8 °C : arrêt probablement normal, priorité 3", () => {
    expect(pac(2.6).priority).toBe(3);
    expect(pac(2.6).line).toContain("probablement normal");
  });

  it("10 °C ou plus : vraie panne probable, priorité 4 même maison vide", () => {
    expect(pac(12, { guests: 0, water: 55 }).priority).toBe(4);
    expect(pac(12).line).toContain("vraie panne probable");
  });

  it("entre 8 et 10 °C ou inconnue : règle de l'eau froide", () => {
    expect(pac(9).priority).toBe(4);
    expect(pac(null, { water: 55 }).priority).toBe(3);
  });

  it("code d'erreur : 255 rien, autre code signalé, absent reconduit seulement s'il est ouvert", () => {
    const err = (error: { code: number; minor?: number; family?: string } | undefined, open = new Set<string>()) =>
      heatingFindings({ ...base, stalled: false, open, outdoorC: null, error }).map((f) => f.id);
    expect(err({ code: 255, minor: 255, family: "W" })).toEqual([]);
    expect(err({ code: 3, minor: 255, family: "W" })).toEqual(["error"]);
    expect(err(undefined)).toEqual([]);
    expect(err(undefined, new Set(["error"]))).toEqual(["error"]);
    const line = heatingFindings({ ...base, stalled: false, outdoorC: null, error: { code: 3, minor: 2, family: "W" } })[0].line;
    expect(line).toContain("W3.2");
  });
});
