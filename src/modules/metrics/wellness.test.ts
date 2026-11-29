import { describe, expect, it } from "vitest";
import { addDays, dayRange } from "../../shared/time/days.js";
import { baselineDeviation, deviationStatus, type DailyValue } from "./wellness.js";

const series = (from: string, values: (number | null)[]): DailyValue[] =>
  dayRange(from, addDays(from, values.length - 1)).map((day, i) => ({ day, value: values[i]! }));

describe("écart à la référence personnelle", () => {
  it("VFC : 53 jours à 60 ms puis 7 jours à 50 ms → z = −2,75, alerte", () => {
    const s = series("2026-01-01", [...Array(53).fill(60), ...Array(7).fill(50)]);
    const dev = baselineDeviation(s, addDays("2026-01-01", 59), "higher_is_better");
    expect(dev.value).not.toBeNull();
    expect(dev.value!.recentMean).toBe(50);
    expect(dev.value!.baselineMean).toBeCloseTo(58.83333, 4);
    expect(dev.value!.baselineSd).toBeCloseTo(3.21023, 4);
    expect(dev.value!.z).toBeCloseTo(-2.75162, 4);
    expect(dev.value!.status).toBe("alert");
  });

  it("FC au repos : une hausse est défavorable, une baisse ne l'est pas", () => {
    expect(deviationStatus(1.2, "lower_is_better")).toBe("alert");
    expect(deviationStatus(0.6, "lower_is_better")).toBe("watch");
    expect(deviationStatus(-1.2, "lower_is_better")).toBe("normal");
    expect(deviationStatus(-0.6, "higher_is_better")).toBe("watch");
  });

  it("valeurs constantes : z = 0, pas de division par zéro", () => {
    const s = series("2026-01-01", Array(60).fill(55));
    expect(baselineDeviation(s, addDays("2026-01-01", 59), "higher_is_better").value?.z).toBe(0);
  });

  it("ignore les jours sans mesure et les jours postérieurs à la date demandée", () => {
    const values = [...Array(53).fill(60), null, null, 50, 50, 50, 50, 50, 999];
    const s = series("2026-01-01", values);
    const dev = baselineDeviation(s, addDays("2026-01-01", 59), "higher_is_better");
    expect(dev.value!.recentMean).toBe(50);
  });
});

describe("données insuffisantes (correction 8)", () => {
  it("avec 10 jours d'historique, la référence de VFC est indisponible", () => {
    const s = series("2026-01-01", Array(10).fill(60));
    expect(baselineDeviation(s, "2026-01-10", "higher_is_better")).toEqual({
      value: null,
      reason: "insufficient_history",
      daysAvailable: 10,
      daysRequired: 60,
    });
  });

  it("aucune mesure : 0 jour d'historique", () => {
    expect(baselineDeviation([], "2026-01-10", "higher_is_better")).toMatchObject({ daysAvailable: 0 });
  });

  it("moins de 3 mesures sur les 7 derniers jours : insufficient_data", () => {
    const values = [...Array(53).fill(60), null, null, null, null, null, 50, 50];
    const dev = baselineDeviation(series("2026-01-01", values), addDays("2026-01-01", 59), "higher_is_better");
    expect(dev).toEqual({ value: null, reason: "insufficient_data", available: 2, required: 3 });
  });
});
