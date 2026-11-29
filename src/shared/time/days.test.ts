import { describe, expect, it } from "vitest";
import { addDays, dayRange, daysBetween, toLocalDay } from "./days.js";

describe("toLocalDay (correction 3 : fuseau horaire)", () => {
  it("une sortie à 23 h 30 à Paris en hiver (22 h 30 UTC) reste le jour même", () => {
    expect(toLocalDay(new Date("2026-01-15T22:30:00Z"), "Europe/Paris")).toBe("2026-01-15");
  });

  it("à 00 h 30 à Paris en hiver (23 h 30 UTC la veille), c'est déjà le lendemain", () => {
    expect(toLocalDay(new Date("2026-01-15T23:30:00Z"), "Europe/Paris")).toBe("2026-01-16");
  });

  it("en heure d'été (UTC+2), 23 h 30 à Paris est 21 h 30 UTC", () => {
    expect(toLocalDay(new Date("2026-07-15T21:30:00Z"), "Europe/Paris")).toBe("2026-07-15");
    expect(toLocalDay(new Date("2026-07-15T22:30:00Z"), "Europe/Paris")).toBe("2026-07-16");
  });

  it("le jour du passage à l'heure d'été (29 mars 2026) est bien découpé", () => {
    // 02 h 00 → 03 h 00 heure locale. 23 h 59 locale = 21 h 59 UTC.
    expect(toLocalDay(new Date("2026-03-29T21:59:00Z"), "Europe/Paris")).toBe("2026-03-29");
    expect(toLocalDay(new Date("2026-03-29T22:00:00Z"), "Europe/Paris")).toBe("2026-03-30");
  });

  it("dépend du fuseau : le même instant donne deux jours différents", () => {
    const instant = new Date("2026-01-15T23:30:00Z");
    expect(toLocalDay(instant, "UTC")).toBe("2026-01-15");
    expect(toLocalDay(instant, "Europe/Paris")).toBe("2026-01-16");
  });
});

describe("arithmétique des jours", () => {
  it("addDays traverse mois, années et changements d'heure", () => {
    expect(addDays("2026-03-28", 2)).toBe("2026-03-30");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("daysBetween et dayRange", () => {
    expect(daysBetween("2026-01-01", "2026-03-01")).toBe(59);
    expect(daysBetween("2026-01-02", "2026-01-01")).toBe(-1);
    expect(dayRange("2026-01-30", "2026-02-02")).toEqual(["2026-01-30", "2026-01-31", "2026-02-01", "2026-02-02"]);
    expect(dayRange("2026-01-02", "2026-01-01")).toEqual([]);
  });

  it("refuse un jour mal formé", () => {
    expect(() => addDays("15/01/2026", 1)).toThrow(RangeError);
  });
});
