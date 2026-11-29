import { addDays, dayRange, daysBetween, toLocalDay, type LocalDay } from "../../shared/time/days.js";
import { insufficientHistory, MIN_HISTORY_DAYS, ok, type Indicator } from "./indicator.js";

/** Constantes de temps du modèle de Banister, en jours. */
export const ATL_TAU = 7;
export const CTL_TAU = 42;
/** Fenêtres de l'ACWR (moyennes glissantes couplées : la fenêtre chronique inclut la fenêtre aiguë). */
export const ACWR_ACUTE_DAYS = 7;
export const ACWR_CHRONIC_DAYS = 28;

export interface LoadDay {
  day: LocalDay;
  load: number;
  atl: number;
  ctl: number;
  /** Fraîcheur du jour, calculée sur les valeurs de la veille : TSB(j) = CTL(j−1) − ATL(j−1). */
  tsb: number;
}

export type AcwrLevel = "low" | "optimal" | "elevated" | "high";

export interface LoadStatus {
  day: LocalDay;
  atl: Indicator<number>;
  ctl: Indicator<number>;
  tsb: Indicator<number>;
  acwr: Indicator<{ ratio: number; level: AcwrLevel }>;
}

/** Somme des charges par jour, dans le fuseau du coureur (correction 3). */
export function dailyLoads(items: { start: Date; load: number }[], timeZone: string): Map<LocalDay, number> {
  const byDay = new Map<LocalDay, number>();
  for (const { start, load } of items) {
    const day = toLocalDay(start, timeZone);
    byDay.set(day, (byDay.get(day) ?? 0) + load);
  }
  return byDay;
}

/**
 * Séries ATL/CTL/TSB de `from` à `to`, avec moyennes exponentielles de Banister :
 * X(j) = X(j−1) · e^(−1/τ) + charge(j) · (1 − e^(−1/τ)), avec X = 0 avant `from`.
 * Un jour sans activité compte comme une charge nulle.
 */
export function loadSeries(loads: Map<LocalDay, number>, from: LocalDay, to: LocalDay): LoadDay[] {
  const kAtl = Math.exp(-1 / ATL_TAU);
  const kCtl = Math.exp(-1 / CTL_TAU);
  let atl = 0;
  let ctl = 0;
  return dayRange(from, to).map((day) => {
    const load = loads.get(day) ?? 0;
    const tsb = ctl - atl;
    atl = atl * kAtl + load * (1 - kAtl);
    ctl = ctl * kCtl + load * (1 - kCtl);
    return { day, load, atl, ctl, tsb };
  });
}

/** Niveau de l'ACWR (zones de Gabbett). Indicateur contesté : à utiliser seulement comme signal d'alerte. */
export function acwrLevel(ratio: number): AcwrLevel {
  if (ratio < 0.8) return "low";
  if (ratio <= 1.3) return "optimal";
  if (ratio <= 1.5) return "elevated";
  return "high";
}

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/**
 * État de charge au jour `day`. `firstDataDay` est le premier jour couvert par l'historique d'activités
 * (import FIT ou synchro) : il détermine si chaque indicateur dispose d'assez de recul.
 */
export function loadStatus(loads: Map<LocalDay, number>, firstDataDay: LocalDay, day: LocalDay): LoadStatus {
  const history = daysBetween(firstDataDay, day) + 1;
  const series = loadSeries(loads, firstDataDay, day);
  const today = series.at(-1);

  const gate = <T>(required: number, value: () => T): Indicator<T> =>
    history >= required && today ? ok(value()) : insufficientHistory(history, required);

  const acwr: LoadStatus["acwr"] = (() => {
    if (history < MIN_HISTORY_DAYS.acwr) return insufficientHistory(history, MIN_HISTORY_DAYS.acwr);
    const window = (n: number) => dayRange(addDays(day, -(n - 1)), day).map((d) => loads.get(d) ?? 0);
    const chronic = mean(window(ACWR_CHRONIC_DAYS));
    if (chronic === 0) return { value: null, reason: "no_load" };
    const ratio = mean(window(ACWR_ACUTE_DAYS)) / chronic;
    return ok({ ratio, level: acwrLevel(ratio) });
  })();

  return {
    day,
    atl: gate(MIN_HISTORY_DAYS.atl, () => today!.atl),
    ctl: gate(MIN_HISTORY_DAYS.ctl, () => today!.ctl),
    tsb: gate(MIN_HISTORY_DAYS.tsb, () => today!.tsb),
    acwr,
  };
}
