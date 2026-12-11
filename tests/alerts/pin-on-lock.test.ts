/**
 * Before sending the arrival message, the code must open the door on the arrival evening:
 * right booking, right PIN, enabled, and a window that covers the arrival day at 23:00 Paris
 * time. Invented data (the repository is public).
 */
import { describe, expect, it } from "vitest";
import { pinOpensOnArrival } from "@/lib/access-sync";

const ARRIVAL = "2027-01-15";

function code(overrides: Record<string, unknown> = {}) {
  return {
    type: 13,
    name: "123456: Testeur",
    code: 735219,
    enabled: true,
    // 14:00 Paris on arrival day (13:00Z in winter) until 14:00 on departure day.
    allowedFromDate: "2027-01-15T13:00:00.000Z",
    allowedUntilDate: "2027-01-17T13:00:00.000Z",
    ...overrides,
  };
}

describe("pinOpensOnArrival", () => {
  it("accepts an enabled code whose window covers the arrival evening", () => {
    expect(pinOpensOnArrival([code()], 123456, "735219", ARRIVAL)).toBe(true);
  });

  it("refuses a disabled code", () => {
    expect(pinOpensOnArrival([code({ enabled: false })], 123456, "735219", ARRIVAL)).toBe(false);
  });

  it("refuses a code that only opens after the arrival day (dates not yet moved)", () => {
    const later = code({ allowedFromDate: "2027-01-22T13:00:00.000Z", allowedUntilDate: "2027-01-24T13:00:00.000Z" });
    expect(pinOpensOnArrival([later], 123456, "735219", ARRIVAL)).toBe(false);
  });

  it("refuses a code that already expired before the arrival evening", () => {
    const earlier = code({ allowedFromDate: "2027-01-08T13:00:00.000Z", allowedUntilDate: "2027-01-10T13:00:00.000Z" });
    expect(pinOpensOnArrival([earlier], 123456, "735219", ARRIVAL)).toBe(false);
  });

  it("accepts a code opening at 22:00 Paris, before the 23:00 catch-up limit", () => {
    expect(pinOpensOnArrival([code({ allowedFromDate: "2027-01-15T21:00:00.000Z" })], 123456, "735219", ARRIVAL)).toBe(true);
  });

  it("refuses a code opening at 23:30 Paris, after the catch-up limit", () => {
    expect(pinOpensOnArrival([code({ allowedFromDate: "2027-01-15T22:30:00.000Z" })], 123456, "735219", ARRIVAL)).toBe(false);
  });

  it("accepts a code without dates (permanent)", () => {
    expect(pinOpensOnArrival([code({ allowedFromDate: null, allowedUntilDate: null })], 123456, "735219", ARRIVAL)).toBe(true);
  });

  it("refuses another booking, another PIN or a non-keypad authorisation", () => {
    expect(pinOpensOnArrival([code({ name: "654321: Autre" })], 123456, "735219", ARRIVAL)).toBe(false);
    expect(pinOpensOnArrival([code()], 123456, "111111", ARRIVAL)).toBe(false);
    expect(pinOpensOnArrival([code({ type: 0 })], 123456, "735219", ARRIVAL)).toBe(false);
  });

  it("finds the good code among several", () => {
    const auths = [code({ enabled: false }), code({ name: "999: Autre" }), code()];
    expect(pinOpensOnArrival(auths, 123456, "735219", ARRIVAL)).toBe(true);
  });
});
