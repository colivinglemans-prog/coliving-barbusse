import { describe, expect, it } from "vitest";
import { parseDhwError } from "@/lib/cozytouch";
import { parseOpenMeteo } from "@/lib/weather";

describe("Open-Meteo", () => {
  it("réponse réelle du 06/12/2026 → 2,6 °C", () => {
    expect(parseOpenMeteo({ current: { time: "2026-12-06T20:00", interval: 900, temperature_2m: 2.6 } })).toBe(2.6);
  });
  it("réponse incomplète → null", () => {
    expect(parseOpenMeteo({})).toBeNull();
    expect(parseOpenMeteo(null)).toBeNull();
    expect(parseOpenMeteo({ current: { temperature_2m: "x" } })).toBeNull();
  });
});

describe("code d'erreur du ballon (DHWErrorState)", () => {
  it("valeur relevée le 06/12/2026, objet ou chaîne JSON", () => {
    const v = { code: 255, minor: 255, family: "W", type: 4 };
    expect(parseDhwError(v)).toEqual(v);
    expect(parseDhwError(JSON.stringify(v))).toEqual(v);
  });
  it("absent ou illisible → undefined", () => {
    expect(parseDhwError(undefined)).toBeUndefined();
    expect(parseDhwError("pas du json")).toBeUndefined();
    expect(parseDhwError({ minor: 1 })).toBeUndefined();
  });
});
