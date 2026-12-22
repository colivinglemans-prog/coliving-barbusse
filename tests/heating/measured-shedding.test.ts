/** Choix de l'étage délesté sur la mesure (lot 1.2, `pickMeasuredShedZone`). Données inventées. */
import { describe, expect, it } from "vitest";
import { measuredShedActive, pickMeasuredShedZone, type ShedState } from "@/lib/load-shedding";

const NOW = new Date("2030-01-15T22:17:00Z");
const state = (zones: string[], next: number, minAgo = 15, source?: "measured"): ShedState => ({
  zones,
  next,
  at: new Date(NOW.getTime() - minAgo * 60_000).toISOString(),
  totalW: 0,
  remainingW: 0,
  capW: 9000,
  ...(source && { source }),
});
const ALL = new Set(["rdc", "chambre-rdc", "1er", "dernier"]);

describe("pickMeasuredShedZone", () => {
  it("commence par le dernier étage, jamais le RDC", () => {
    expect(pickMeasuredShedZone(ALL, null, NOW)).toEqual({ zone: "dernier", next: 1 });
    expect(pickMeasuredShedZone(new Set(["rdc"]), null, NOW)).toBeNull();
  });

  it("tourne : dernier → 1er → chambre RDC → dernier", () => {
    expect(pickMeasuredShedZone(ALL, state(["dernier"], 1), NOW)?.zone).toBe("1er");
    expect(pickMeasuredShedZone(ALL, state(["1er"], 2), NOW)?.zone).toBe("chambre-rdc");
    expect(pickMeasuredShedZone(ALL, state(["chambre-rdc"], 0), NOW)?.zone).toBe("dernier");
  });

  it("saute une zone qui ne vise pas le confort ; seule restante, la même reprend", () => {
    expect(pickMeasuredShedZone(new Set(["1er", "chambre-rdc"]), state(["chambre-rdc"], 0), NOW)?.zone).toBe("1er");
    expect(pickMeasuredShedZone(new Set(["dernier"]), state(["dernier"], 1), NOW)?.zone).toBe("dernier");
  });
});

describe("measuredShedActive", () => {
  it("seulement un délestage mesuré, non vide, de moins de 30 min", () => {
    expect(measuredShedActive(state(["1er"], 2, 15, "measured"), NOW)).toBe(true);
    expect(measuredShedActive(state(["1er"], 2, 15), NOW)).toBe(false);
    expect(measuredShedActive(state([], 2, 15, "measured"), NOW)).toBe(false);
    expect(measuredShedActive(state(["1er"], 2, 40, "measured"), NOW)).toBe(false);
    expect(measuredShedActive(null, NOW)).toBe(false);
  });
});
