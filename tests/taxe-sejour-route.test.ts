/**
 * Who declares the tourist tax: Airbnb and Booking.com collect it (they take the guest's
 * payment); Abritel does not (the host is paid by Stripe), so its stays belong with the
 * direct ones, in the host's own declaration. Beds24 simulated; invented data.
 */
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth", () => ({ guard: { denyNonAdmin: async () => null } }));

function stay(id: number, referer: string, channel: string) {
  return {
    id,
    propertyId: 303771,
    status: "confirmed",
    arrival: "2026-03-10",
    departure: "2026-03-12",
    numAdult: 10,
    numChild: 0,
    price: 1500,
    referer,
    channel,
    invoiceItems: [],
  };
}

vi.mock("@/lib/bookings", () => ({
  getBookingsWithArchive: async () => [
    stay(1, "Direct", ""),
    stay(2, "Abritel", "vrbo"),
    stay(3, "Airbnb", "airbnb"),
    stay(4, "Booking.com", "booking"),
  ],
}));

describe("GET /api/dashboard/taxe-sejour", () => {
  it("puts Abritel with the direct stays and leaves only Airbnb and Booking.com as collectors", async () => {
    const { GET } = await import("@/app/api/dashboard/taxe-sejour/route");
    const res = await GET(new NextRequest("https://example.test/api/dashboard/taxe-sejour?year=2026"));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.direct.bookingsCount).toBe(2);
    expect(body.collectees.bookingsCount).toBe(2);
    const collectors = body.collectees.channels.map((c: { channel: string }) => c.channel);
    expect(collectors).not.toContain("Abritel");
    expect(collectors).toEqual(expect.arrayContaining(["Airbnb", "Booking.com"]));
  });
});
