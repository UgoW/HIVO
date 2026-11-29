import { addDays, daysBetween, toLocalDay, type LocalDay } from "../../shared/time/days.js";
import { MAX_SAMPLE_GAP_S, zoneOf, type HrZone } from "./heart-rate.js";
import { insufficientData, ok, type Indicator } from "./indicator.js";

/** Exposant de la formule de Riegel : T2 = T1 × (D2 / D1)^1,06. */
export const RIEGEL_EXPONENT = 1.06;
/** En dessous de cette distance, un effort n'est pas retenu pour prédire un temps de course. */
export const MIN_PREDICTION_DISTANCE_M = 3000;
export const PROGRESSION_WINDOW_DAYS = 42;
export const MIN_PROGRESSION_RUNS = 4;

/**
 * Facteur d'efficacité aérobie : vitesse (m/min) divisée par la FC moyenne.
 * À FC égale, il augmente quand on court plus vite : c'est « l'allure à FC donnée » du plan.
 */
export function efficiencyFactor(run: { distanceM: number; durationSec: number; avgHr: number }): number {
  if (!(run.durationSec > 0 && run.avgHr > 0)) throw new RangeError("durée et FC moyenne doivent être positives");
  return run.distanceM / (run.durationSec / 60) / run.avgHr;
}

export interface Progression {
  runs: number;
  /** Pente de la régression linéaire du facteur d'efficacité, par semaine. */
  slopePerWeek: number;
  /** Pente rapportée à la moyenne de la fenêtre, en % par semaine. */
  changePctPerWeek: number;
}

/** Tendance du facteur d'efficacité sur les 42 derniers jours (régression linéaire des moindres carrés). */
export function progression(
  runs: { start: Date; efficiency: number }[],
  day: LocalDay,
  timeZone: string,
): Indicator<Progression> {
  const start = addDays(day, -(PROGRESSION_WINDOW_DAYS - 1));
  const points = runs
    .map((r) => ({ x: daysBetween(start, toLocalDay(r.start, timeZone)), y: r.efficiency }))
    .filter((p) => p.x >= 0 && p.x < PROGRESSION_WINDOW_DAYS);
  if (points.length < MIN_PROGRESSION_RUNS) return insufficientData(points.length, MIN_PROGRESSION_RUNS);

  const n = points.length;
  const meanX = points.reduce((a, p) => a + p.x, 0) / n;
  const meanY = points.reduce((a, p) => a + p.y, 0) / n;
  const sxx = points.reduce((a, p) => a + (p.x - meanX) ** 2, 0);
  // Toutes les sorties le même jour : pas de tendance mesurable.
  if (sxx === 0) return insufficientData(1, 2);
  const slopePerDay = points.reduce((a, p) => a + (p.x - meanX) * (p.y - meanY), 0) / sxx;

  return ok({ runs: n, slopePerWeek: slopePerDay * 7, changePctPerWeek: ((slopePerDay * 7) / meanY) * 100 });
}

export interface RacePrediction {
  predictedSec: number;
  basedOn: { activityId?: string; distanceM: number; durationSec: number };
}

/**
 * Temps prédit sur `targetDistanceM` par la formule de Riegel, à partir du meilleur effort récent.
 * L'appelant fournit les efforts de la période voulue (par exemple les 90 derniers jours).
 * shortcut: on garde la prédiction la plus rapide parmi tous les efforts ≥ 3 km ; Riegel est souvent optimiste
 * quand on extrapole loin (5 km vers marathon), à revoir si les prédictions semblent trop ambitieuses.
 */
export function predictRaceTime(
  efforts: { activityId?: string; distanceM: number; durationSec: number }[],
  targetDistanceM: number,
): Indicator<RacePrediction> {
  if (!(targetDistanceM > 0)) throw new RangeError("distance cible invalide");
  const candidates = efforts.filter((e) => e.distanceM >= MIN_PREDICTION_DISTANCE_M && e.durationSec > 0);
  if (candidates.length === 0) return insufficientData(0, 1);

  let best: RacePrediction | undefined;
  for (const e of candidates) {
    const predictedSec = e.durationSec * (targetDistanceM / e.distanceM) ** RIEGEL_EXPONENT;
    if (!best || predictedSec < best.predictedSec) best = { predictedSec, basedOn: e };
  }
  return ok(best!);
}

/** Fenêtre et minimum de temps mesuré par zone pour publier une allure (D69). */
export const PACE_ZONES_WINDOW_DAYS = 42;
export const MIN_ZONE_SECONDS = 600;
/** En dessous de cette vitesse (allure > 16 min 40/km), on considère une marche ou un arrêt : non compté. */
const MIN_RUNNING_SPEED_MPS = 1;

export interface ZonePace {
  /** Allure médiane et quartiles, en secondes par km, pondérés par le temps passé. */
  medianSecPerKm: number;
  fastSecPerKm: number;
  slowSecPerKm: number;
  secondsMeasured: number;
}

/**
 * Allure réellement courue dans chaque zone de FC (D69) : chaque intervalle valide d'une série (même règle que les zones
 * et le TRIMP) est classé par la zone de sa FC, avec l'allure de sa vitesse. Aucun coefficient : uniquement les mesures.
 */
export function paceZones(series: { t: number[]; hr: (number | null)[]; speedMps: (number | null)[] }[], zones: HrZone[]): Record<1 | 2 | 3 | 4 | 5, Indicator<ZonePace>> {
  const samples: { pace: number; dt: number }[][] = [[], [], [], [], [], []];
  for (const s of series) {
    for (let i = 1; i < s.t.length; i++) {
      const dt = s.t[i]! - s.t[i - 1]!;
      const hr = s.hr[i];
      const speed = s.speedMps[i];
      if (hr == null || speed == null || speed < MIN_RUNNING_SPEED_MPS || dt <= 0 || dt > MAX_SAMPLE_GAP_S) continue;
      samples[zoneOf(hr, zones)]!.push({ pace: 1000 / speed, dt });
    }
  }
  const result = {} as Record<1 | 2 | 3 | 4 | 5, Indicator<ZonePace>>;
  for (const zone of [1, 2, 3, 4, 5] as const) {
    const list = samples[zone]!.sort((a, b) => a.pace - b.pace);
    const total = list.reduce((a, x) => a + x.dt, 0);
    if (total < MIN_ZONE_SECONDS) {
      result[zone] = insufficientData(Math.round(total), MIN_ZONE_SECONDS);
      continue;
    }
    const quantile = (q: number) => {
      let acc = 0;
      for (const x of list) if ((acc += x.dt) >= q * total) return Math.round(x.pace);
      return Math.round(list.at(-1)!.pace);
    };
    result[zone] = ok({ medianSecPerKm: quantile(0.5), fastSecPerKm: quantile(0.25), slowSecPerKm: quantile(0.75), secondsMeasured: Math.round(total) });
  }
  return result;
}
