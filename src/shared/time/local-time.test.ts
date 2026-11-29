import { describe, expect, it } from "vitest";
import { localDateTimeToUtc } from "./local-time.js";

describe("localDateTimeToUtc", () => {
  it("hiver à Paris (UTC+1)", () => {
    expect(localDateTimeToUtc("2026-01-15 08:00:00", "Europe/Paris").toISOString()).toBe("2026-01-15T07:00:00.000Z");
  });

  it("été à Paris (UTC+2), format ISO avec T et millisecondes", () => {
    expect(localDateTimeToUtc("2026-07-15T23:30:00.5", "Europe/Paris").toISOString()).toBe("2026-07-15T21:30:00.500Z");
  });

  it("autour du passage à l'heure d'été (29 mars 2026)", () => {
    expect(localDateTimeToUtc("2026-03-29 01:30:00", "Europe/Paris").toISOString()).toBe("2026-03-29T00:30:00.000Z");
    expect(localDateTimeToUtc("2026-03-29 03:30:00", "Europe/Paris").toISOString()).toBe("2026-03-29T01:30:00.000Z");
  });

  it("UTC et fuseaux à l'ouest", () => {
    expect(localDateTimeToUtc("2026-01-15 08:00", "UTC").toISOString()).toBe("2026-01-15T08:00:00.000Z");
    expect(localDateTimeToUtc("2026-01-15 08:00:00", "America/New_York").toISOString()).toBe("2026-01-15T13:00:00.000Z");
  });

  it("refuse un format inconnu", () => {
    expect(() => localDateTimeToUtc("15/01/2026 08:00", "Europe/Paris")).toThrow(RangeError);
  });
});
