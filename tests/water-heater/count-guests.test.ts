import { describe, expect, it } from "vitest";
import { countGuests, preheatOnlyGuests, waterHeaterGuests, WATER_HEATER_SWITCH_HOUR, type GuestCountStay } from "@/lib/bookings";
import { getWaterHeaterProfile } from "@/lib/cozytouch";
import type { Beds24Booking } from "@/lib/types";

function stay(arrival: string, departure: string, adults: number, children = 0): Beds24Booking {
  return { arrival, departure, numAdult: adults, numChild: children } as Beds24Booking;
}

const HOURS = Array.from({ length: 24 }, (_, h) => h);

describe("countGuests", () => {
  it("bascule à 11 h, l'heure du check-out", () => {
    expect(WATER_HEATER_SWITCH_HOUR).toBe(11);
  });

  it("jour d'arrivée : compté dès 11 h", () => {
    const b = [stay("2026-11-10", "2026-11-12", 12, 2)];
    expect(countGuests(b, "2026-11-10", 10)).toBe(0);
    expect(countGuests(b, "2026-11-10", 11)).toBe(14);
    expect(countGuests(b, "2026-11-10", 23)).toBe(14);
  });

  it("nuit pleine : compté toute la journée", () => {
    const b = [stay("2026-11-10", "2026-11-12", 14)];
    for (const h of HOURS) expect(countGuests(b, "2026-11-11", h), `${h} h`).toBe(14);
  });

  it("jour de départ : compté jusqu'à 10 h, plus à partir de 11 h", () => {
    const b = [stay("2026-11-10", "2026-11-12", 14)];
    for (const h of HOURS.filter((h) => h < 11)) expect(countGuests(b, "2026-11-12", h), `${h} h`).toBe(14);
    expect(countGuests(b, "2026-11-12", 11)).toBe(0);
  });

  it("réservations enchaînées le même jour : jamais en éco", () => {
    const b = [stay("2026-11-10", "2026-11-12", 14), stay("2026-11-12", "2026-11-14", 6)];
    for (const h of HOURS) {
      const guests = countGuests(b, "2026-11-12", h);
      expect(getWaterHeaterProfile(guests), `${h} h`).not.toBe("vacant");
      expect(guests, `${h} h`).toBe(h < 11 ? 14 : 6);
    }
  });

  it("ni la veille d'une arrivée, ni le lendemain d'un départ", () => {
    const b = [stay("2026-11-10", "2026-11-12", 14)];
    expect(countGuests(b, "2026-11-09", 15)).toBe(0);
    expect(countGuests(b, "2026-11-13", 8)).toBe(0);
  });
});

describe("waterHeaterGuests — préchauffe du thermo la veille dès 12 h", () => {
  const TODAY = "2030-03-10";
  const TOMORROW = "2030-03-11";
  const stay = (arrival: string, departure: string, extra: Partial<GuestCountStay> = {}): GuestCountStay => ({
    arrival,
    departure,
    numAdult: 8,
    numChild: 2,
    ...extra,
  });

  it("arrivée demain (17 h) : comptée dès 12 h aujourd'hui, pas avant (aux heures chaudes pour la PAC)", () => {
    const b = [stay(TOMORROW, "2030-03-13")];
    expect(waterHeaterGuests(b, TODAY, TOMORROW, 11)).toBe(0);
    expect(waterHeaterGuests(b, TODAY, TOMORROW, 12)).toBe(10);
    expect(waterHeaterGuests(b, TODAY, TOMORROW, 23)).toBe(10);
  });

  it("arrivée anticipée demain à 9 h : comptée dès 9 h aujourd'hui (24 h gardées)", () => {
    const b = [stay(TOMORROW, "2030-03-13", { arrivalHour: 9 })];
    expect(waterHeaterGuests(b, TODAY, TOMORROW, 8)).toBe(0);
    expect(waterHeaterGuests(b, TODAY, TOMORROW, 9)).toBe(10);
  });

  it("arrivée convenue demain à 14 h ou 20 h : comptée dès 12 h aujourd'hui (borne de 12 h)", () => {
    for (const arrivalHour of [14, 20]) {
      const b = [stay(TOMORROW, "2030-03-13", { arrivalHour })];
      expect(waterHeaterGuests(b, TODAY, TOMORROW, 11)).toBe(0);
      expect(waterHeaterGuests(b, TODAY, TOMORROW, 12)).toBe(10);
    }
  });

  it("départ aujourd'hui à 11 h + arrivée demain : 4 jusqu'à 11 h, 0 à 11 h, 10 dès 12 h", () => {
    const b = [stay("2030-03-08", TODAY, { numAdult: 4, numChild: 0 }), stay(TOMORROW, "2030-03-14")];
    expect(waterHeaterGuests(b, TODAY, TOMORROW, 10)).toBe(4);
    expect(waterHeaterGuests(b, TODAY, TOMORROW, 11)).toBe(0);
    expect(waterHeaterGuests(b, TODAY, TOMORROW, 12)).toBe(10);
  });

  it("preheatOnlyGuests : les seuls arrivants de demain déjà comptés (exclus de la recharge)", () => {
    const b = [stay("2030-03-08", TOMORROW, { numAdult: 4, numChild: 0 }), stay(TOMORROW, "2030-03-14")];
    expect(preheatOnlyGuests(b, TOMORROW, 11)).toBe(0);
    expect(preheatOnlyGuests(b, TOMORROW, 15)).toBe(10);
    expect(waterHeaterGuests(b, TODAY, TOMORROW, 15) - preheatOnlyGuests(b, TOMORROW, 15)).toBe(4);
  });

  it("arrivée aujourd'hui : comptée toute la journée, même avant 11 h", () => {
    const b = [stay(TODAY, "2030-03-13")];
    expect(waterHeaterGuests(b, TODAY, TOMORROW, 2)).toBe(10);
    expect(waterHeaterGuests(b, TODAY, TOMORROW, 11)).toBe(10);
    expect(waterHeaterGuests(b, TODAY, TOMORROW, 20)).toBe(10);
  });

  it("séjour en cours et arrivée demain : les deux comptés le soir", () => {
    const b = [stay("2030-03-08", TOMORROW, { numAdult: 4, numChild: 0 }), stay(TOMORROW, "2030-03-14")];
    expect(waterHeaterGuests(b, TODAY, TOMORROW, 10)).toBe(4);
    expect(waterHeaterGuests(b, TODAY, TOMORROW, 18)).toBe(14);
  });

  it("countGuests, lui, ne compte pas la préchauffe (risque de dépassement, chauffage)", () => {
    const b = [stay(TOMORROW, "2030-03-13")];
    expect(countGuests(b, TODAY, 20)).toBe(0);
  });

  it("maison vide, rien demain : 0", () => {
    expect(waterHeaterGuests([stay("2030-03-12", "2030-03-14")], TODAY, TOMORROW, 20)).toBe(0);
  });
});
