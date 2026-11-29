import { describe, expect, it } from "vitest";
import { addDays, dayRange } from "../../shared/time/days.js";
import { acwrLevel, dailyLoads, loadSeries, loadStatus } from "./load.js";

const constantLoads = (from: string, days: number, load: number) =>
  new Map(dayRange(from, addDays(from, days - 1)).map((d) => [d, load]));

describe("ATL / CTL / TSB (Banister)", () => {
  it("premier jour avec une charge de 100", () => {
    const [d1] = loadSeries(new Map([["2026-01-01", 100]]), "2026-01-01", "2026-01-01");
    expect(d1!.atl).toBeCloseTo(13.31221, 4);
    expect(d1!.ctl).toBeCloseTo(2.35283, 4);
    expect(d1!.tsb).toBe(0);
  });

  it("charge constante de 100 pendant 60 jours", () => {
    const series = loadSeries(constantLoads("2026-01-01", 60, 100), "2026-01-01", addDays("2026-01-01", 59));
    const last = series.at(-1)!;
    expect(last.atl).toBeCloseTo(99.98106, 4);
    expect(last.ctl).toBeCloseTo(76.0349, 3);
    expect(last.tsb).toBeCloseTo(-24.5207, 3); // valeurs de la veille
  });

  it("un jour sans activité compte comme une charge nulle", () => {
    const series = loadSeries(new Map([["2026-01-01", 100]]), "2026-01-01", "2026-01-03");
    expect(series.map((d) => d.load)).toEqual([100, 0, 0]);
    expect(series[2]!.atl).toBeLessThan(series[1]!.atl);
  });
});

describe("regroupement par jour local (correction 3)", () => {
  it("une sortie à 23 h 30 à Paris est comptée le jour même, pas le lendemain", () => {
    const loads = dailyLoads(
      [
        { start: new Date("2026-01-15T07:00:00Z"), load: 40 },
        { start: new Date("2026-01-15T22:30:00Z"), load: 60 }, // 23 h 30 à Paris
      ],
      "Europe/Paris",
    );
    expect(Object.fromEntries(loads)).toEqual({ "2026-01-15": 100 });
  });
});

describe("ACWR", () => {
  it("21 jours à 50 puis 7 jours à 100 : 1,6, niveau élevé", () => {
    const loads = new Map([
      ...constantLoads("2026-01-01", 21, 50),
      ...constantLoads("2026-01-22", 7, 100),
    ]);
    const status = loadStatus(loads, "2026-01-01", "2026-01-28");
    expect(status.acwr.value?.ratio).toBeCloseTo(1.6, 10);
    expect(status.acwr.value?.level).toBe("high");
  });

  it("niveaux de Gabbett", () => {
    expect([0.79, 0.8, 1.3, 1.31, 1.5, 1.51].map(acwrLevel)).toEqual(["low", "optimal", "optimal", "elevated", "elevated", "high"]);
  });

  it("aucune charge sur 28 jours : no_load plutôt qu'une division par zéro", () => {
    expect(loadStatus(new Map(), "2026-01-01", "2026-01-28").acwr).toEqual({ value: null, reason: "no_load" });
  });
});

describe("données insuffisantes (correction 8)", () => {
  it("avec 10 jours d'historique : ATL disponible, CTL, TSB et ACWR indisponibles", () => {
    const status = loadStatus(constantLoads("2026-01-01", 10, 80), "2026-01-01", "2026-01-10");
    expect(status.atl.value).toBeTypeOf("number");
    expect(status.ctl).toEqual({ value: null, reason: "insufficient_history", daysAvailable: 10, daysRequired: 42 });
    expect(status.tsb).toEqual({ value: null, reason: "insufficient_history", daysAvailable: 10, daysRequired: 42 });
    expect(status.acwr).toEqual({ value: null, reason: "insufficient_history", daysAvailable: 10, daysRequired: 28 });
  });

  it("à partir de 42 jours, la CTL et la TSB sont disponibles", () => {
    const status = loadStatus(constantLoads("2026-01-01", 42, 80), "2026-01-01", addDays("2026-01-01", 41));
    expect(status.ctl.value).toBeTypeOf("number");
    expect(status.tsb.value).toBeTypeOf("number");
  });

  it("avec 6 jours, même l'ATL est indisponible", () => {
    expect(loadStatus(constantLoads("2026-01-01", 6, 80), "2026-01-01", "2026-01-06").atl.value).toBeNull();
  });
});
