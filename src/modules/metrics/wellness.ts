import { addDays, daysBetween, type LocalDay } from "../../shared/time/days.js";
import { insufficientData, insufficientHistory, MIN_HISTORY_DAYS, ok, type Indicator } from "./indicator.js";

export const RECENT_DAYS = 7;
export const BASELINE_DAYS = MIN_HISTORY_DAYS.wellnessBaseline;
/** Nombre minimal de mesures sur les 7 derniers jours pour que la moyenne récente ait un sens. */
export const MIN_RECENT_VALUES = 3;

/** VFC et sommeil : plus haut = mieux. FC au repos : plus bas = mieux. */
export type Direction = "higher_is_better" | "lower_is_better";
export type DeviationStatus = "normal" | "watch" | "alert";

export interface DailyValue {
  day: LocalDay;
  value: number | null;
}

export interface Deviation {
  recentMean: number;
  baselineMean: number;
  baselineSd: number;
  /** Écart de la moyenne récente à la référence, en écarts-types. */
  z: number;
  status: DeviationStatus;
}

/**
 * Seuils d'alerte en écarts-types, dans le sens défavorable.
 * 0,5 écart-type correspond à la « plus petite variation significative » souvent utilisée pour la VFC.
 */
export function deviationStatus(z: number, direction: Direction): DeviationStatus {
  const unfavorable = direction === "higher_is_better" ? -z : z;
  if (unfavorable >= 1) return "alert";
  if (unfavorable >= 0.5) return "watch";
  return "normal";
}

/**
 * Écart à la référence personnelle : moyenne des 7 derniers jours comparée à la moyenne et à l'écart-type
 * (de population) des 60 derniers jours, jour `day` compris. Les jours sans mesure sont ignorés.
 */
export function baselineDeviation(series: DailyValue[], day: LocalDay, direction: Direction): Indicator<Deviation> {
  const measured = series.filter((d): d is { day: LocalDay; value: number } => d.value != null && d.day <= day);
  const first = measured.reduce<LocalDay | undefined>((min, d) => (!min || d.day < min ? d.day : min), undefined);
  const history = first ? daysBetween(first, day) + 1 : 0;
  if (history < BASELINE_DAYS) return insufficientHistory(history, BASELINE_DAYS);

  const inWindow = (n: number) => {
    const start = addDays(day, -(n - 1));
    return measured.filter((d) => d.day >= start).map((d) => d.value);
  };
  const recent = inWindow(RECENT_DAYS);
  if (recent.length < MIN_RECENT_VALUES) return insufficientData(recent.length, MIN_RECENT_VALUES);

  const baseline = inWindow(BASELINE_DAYS);
  const baselineMean = baseline.reduce((a, b) => a + b, 0) / baseline.length;
  const baselineSd = Math.sqrt(baseline.reduce((a, v) => a + (v - baselineMean) ** 2, 0) / baseline.length);
  const recentMean = recent.reduce((a, b) => a + b, 0) / recent.length;
  const z = baselineSd === 0 ? 0 : (recentMean - baselineMean) / baselineSd;

  return ok({ recentMean, baselineMean, baselineSd, z, status: deviationStatus(z, direction) });
}
