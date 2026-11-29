import { describe, expect, it } from "vitest";
import { karvonenZones } from "./heart-rate.js";
import { efficiencyFactor, MIN_ZONE_SECONDS, paceZones, predictRaceTime, progression } from "./performance.js";

describe("facteur d'efficacité", () => {
  it("10 km en 50 min à 150 bpm → 200 m/min / 150 = 1,333", () => {
    expect(efficiencyFactor({ distanceM: 10_000, durationSec: 3000, avgHr: 150 })).toBeCloseTo(1.33333, 5);
  });

  it("refuse une durée ou une FC nulle", () => {
    expect(() => efficiencyFactor({ distanceM: 1000, durationSec: 0, avgHr: 150 })).toThrow(RangeError);
  });
});

describe("progression", () => {
  const day = "2026-02-11"; // fenêtre de 42 jours : 2026-01-01 → 2026-02-11
  const run = (date: string, efficiency: number) => ({ start: new Date(`${date}T08:00:00Z`), efficiency });

  it("facteur d'efficacité en hausse de 0,01 par jour → +0,07 par semaine (+6,14 %)", () => {
    const runs = [0, 7, 14, 21, 28].map((x) => run(new Date(Date.UTC(2026, 0, 1 + x)).toISOString().slice(0, 10), 1 + 0.01 * x));
    const p = progression(runs, day, "Europe/Paris");
    expect(p.value?.runs).toBe(5);
    expect(p.value?.slopePerWeek).toBeCloseTo(0.07, 10);
    expect(p.value?.changePctPerWeek).toBeCloseTo(6.14035, 4);
  });

  it("ignore les sorties hors de la fenêtre de 42 jours", () => {
    const runs = [run("2025-12-01", 5), run("2026-01-05", 1), run("2026-01-12", 1), run("2026-01-19", 1)];
    expect(progression(runs, day, "Europe/Paris")).toEqual({ value: null, reason: "insufficient_data", available: 3, required: 4 });
  });
});

describe("prédiction de Riegel", () => {
  it("10 km en 45 min → semi en 1 h 39 min 17 s", () => {
    const p = predictRaceTime([{ distanceM: 10_000, durationSec: 2700 }], 21_097.5);
    expect(p.value?.predictedSec).toBeCloseTo(5957.288, 2);
  });

  it("garde l'effort qui donne la prédiction la plus rapide", () => {
    const p = predictRaceTime(
      [
        { activityId: "a", distanceM: 10_000, durationSec: 2700 },
        { activityId: "b", distanceM: 5000, durationSec: 1260 },
      ],
      21_097.5,
    );
    expect(p.value?.predictedSec).toBeCloseTo(5796.251, 2);
    expect(p.value?.basedOn.activityId).toBe("b");
  });

  it("ignore les efforts de moins de 3 km", () => {
    expect(predictRaceTime([{ distanceM: 2000, durationSec: 420 }], 10_000)).toEqual({
      value: null,
      reason: "insufficient_data",
      available: 0,
      required: 1,
    });
  });
});

describe("allures par zone (D69)", () => {
  const zones = karvonenZones({ maxHr: 190, restingHr: 50 }); // Z2 : 134–148 bpm, Z4 : 162–176 bpm
  // 20 min à 140 bpm et 3,33 m/s (5'00/km), puis 5 min à 170 bpm et 4 m/s (4'10/km), relevés chaque seconde.
  const run = (() => {
    const t: number[] = [], hr: number[] = [], speedMps: number[] = [];
    for (let i = 0; i <= 1500; i++) {
      t.push(i);
      hr.push(i <= 1200 ? 140 : 170);
      speedMps.push(i <= 1200 ? 1000 / 300 : 4);
    }
    return { t, hr, speedMps };
  })();

  it("allure médiane mesurée dans la zone, pondérée par le temps", () => {
    const z = paceZones([run], zones);
    expect(z[2]).toMatchObject({ value: { medianSecPerKm: 300, fastSecPerKm: 300, slowSecPerKm: 300, secondsMeasured: 1200 } });
  });

  it("moins de 10 min mesurées dans une zone → insufficient_data, pas de chiffre", () => {
    const z = paceZones([run], zones);
    expect(z[4]).toEqual({ value: null, reason: "insufficient_data", available: 300, required: MIN_ZONE_SECONDS });
    expect(z[5].value).toBeNull();
  });

  it("ignore les arrêts (vitesse < 1 m/s) et les vitesses manquantes", () => {
    const stopped = { t: [0, 1, 2], hr: [140, 140, 140], speedMps: [0.2, null, 0.1] };
    expect(paceZones([stopped], zones)[2].value).toBeNull();
  });
});
