import { describe, expect, it } from "vitest";
import type { ReadinessBooking, ReadinessPass } from "@sejour/socle/lib/arrival-readiness/types";
import { createHeatingProbe, type HeatingReading } from "@/lib/readiness/heating-probe";

// Préchauffe selon l'écart (25/12/2026) : une zone partie en confort avant 15 h est attendue en
// confort par la sonde, sinon fausse alerte bloquante « éco au lieu de confort » à 12 h 30.

const booking: ReadinessBooking = { bookingId: 1, arrival: "2027-01-08", departure: "2027-01-10", guests: 10 };

const noon: ReadinessPass = {
  kind: "noon",
  at: new Date("2027-01-08T11:30:00Z"), // 12 h 30 Paris
  label: "12h30",
  bookingId: 1,
  day: "2027-01-08",
  arrivalMinutes: 17 * 60,
  probes: ["heating"],
  notify: true,
  turnover: false,
};

function reading(mode: string, earlyComfort?: boolean): HeatingReading {
  return {
    did: "d1",
    name: "Chambre 9",
    zone: { nightMode: "eco" },
    ...(earlyComfort !== undefined && { earlyComfort }),
    online: true,
    locked: false,
    unpaired: false,
    status: { mode, temperatureC: 12, cftC: 20, ecoC: 15 },
  };
}

async function modeFinding(d: HeatingReading) {
  const probe = createHeatingProbe({
    read: async () => ({ summer: false, devices: [d] }),
    baseline: { get: async () => null },
    severityByPass: { eve: 2, noon: 3, preheat: 4, final: 5, late: 3, noShow: 3, daily: 1 },
  });
  const findings = await probe.check(noon, booking, { now: noon.at, bookings: [booking] });
  return findings.find((f) => f.id === "heating:mode:d1");
}

describe("sonde chauffage et préchauffe selon l'écart", () => {
  it("12 h 30 sans départ anticipé : éco attendu, inchangé", async () => {
    expect((await modeFinding(reading("eco")))?.status).toBe("ok");
    expect((await modeFinding(reading("cft")))?.status).toBe("ko");
  });

  it("zone partie en confort : confort attendu à 12 h 30, éco signalé", async () => {
    expect((await modeFinding(reading("cft", true)))?.status).toBe("ok");
    expect((await modeFinding(reading("cft1", true)))?.status).toBe("ok");
    const ko = await modeFinding(reading("eco", true));
    expect(ko?.status).toBe("ko");
    expect(ko?.action).toContain("au lieu de confort");
  });
});
