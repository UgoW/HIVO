import { describe, expect, it } from "vitest";
import { encodeRun } from "./fit-fixtures.js";
import { FitParseError, parseFitActivity } from "./fit-parser.js";

const start = new Date("2026-01-15T07:00:00Z");

describe("parseFitActivity", () => {
  it("extrait le résumé de la séance", () => {
    const a = parseFitActivity(encodeRun({ start, durationSec: 3000, avgHr: 152, speedMps: 3.2 }));
    expect(a).toMatchObject({
      sport: "running",
      subSport: "generic",
      startTime: start,
      durationSec: 3000,
      elapsedSec: 3000,
      distanceM: 9600,
      avgHr: 152,
      maxHr: 162,
      avgSpeedMps: 3.2,
      elevationGainM: 42,
      elevationLossM: 40,
      calories: 500,
    });
    expect(a.externalId).toBe("garmin:1:3000000001:2026-01-15T07:00:00.000Z");
  });

  it("convertit la cadence FIT (un pied) en pas par minute (deux pieds)", () => {
    const a = parseFitActivity(encodeRun({ start, durationSec: 60, cadence: 85 }));
    expect(a.avgCadenceSpm).toBe(171); // (85 + 0,5) × 2
    expect(a.stream.cadenceSpm[0]).toBe(170);
  });

  it("produit des séries alignées sur le temps écoulé", () => {
    const { stream } = parseFitActivity(encodeRun({ start, durationSec: 30, avgHr: 140 }));
    expect(stream.t).toEqual([0, 10, 20, 30]);
    expect(stream.hr).toEqual([140, 140, 140, 140]);
    expect(stream.distanceM).toEqual([0, 30, 60, 90]);
    for (const key of ["hr", "speedMps", "distanceM", "altitudeM", "cadenceSpm"] as const) {
      expect(stream[key]).toHaveLength(stream.t.length);
    }
  });

  it("refuse un fichier qui n'est pas du FIT", () => {
    expect(() => parseFitActivity(new TextEncoder().encode("bonjour"))).toThrow(FitParseError);
  });

  it("refuse un fichier FIT corrompu", () => {
    const bytes = encodeRun({ start, durationSec: 60 });
    bytes[bytes.length - 10]! ^= 0xff;
    expect(() => parseFitActivity(bytes)).toThrow(/corrompu/);
  });

  it("refuse un fichier FIT qui n'est pas une activité", () => {
    expect(() => parseFitActivity(encodeRun({ start, durationSec: 60, fileType: "workout" }))).toThrow(/pas une activité/);
  });

  it("refuse une activité sans session", () => {
    expect(() => parseFitActivity(encodeRun({ start, durationSec: 60, withSession: false }))).toThrow(/aucune session/);
  });
});
