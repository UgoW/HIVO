import { assertHrProfile, forEachInterval, hrReserveRatio, type HrProfile, type HrSamples } from "./heart-rate.js";

export type Sex = "male" | "female";

/** Coefficient de pondération de Banister selon le sexe (1,92 pour les hommes, 1,67 pour les femmes). */
const BANISTER_B: Record<Sex, number> = { male: 1.92, female: 1.67 };

/** Contribution d'un intervalle : durée (min) × r × 0,64 × e^(b × r), où r est la part de FC de réserve. */
function weighted(minutes: number, ratio: number, sex: Sex): number {
  return minutes * ratio * 0.64 * Math.exp(BANISTER_B[sex] * ratio);
}

/** TRIMP de Banister calculé à partir de la FC moyenne (utilisé quand la série seconde par seconde manque). */
export function trimpFromAverage(input: { durationSec: number; avgHr: number }, profile: HrProfile, sex: Sex): number {
  assertHrProfile(profile);
  if (!(input.durationSec >= 0)) throw new RangeError("durée négative");
  return weighted(input.durationSec / 60, hrReserveRatio(input.avgHr, profile), sex);
}

/**
 * TRIMP de Banister intégré sur la série de FC : plus juste que la moyenne pour le fractionné,
 * car la pondération exponentielle donne plus de poids aux passages intenses.
 */
export function trimpFromSamples(samples: HrSamples, profile: HrProfile, sex: Sex): number {
  assertHrProfile(profile);
  let total = 0;
  forEachInterval(samples, (hr, dt) => {
    total += weighted(dt / 60, hrReserveRatio(hr, profile), sex);
  });
  return total;
}
