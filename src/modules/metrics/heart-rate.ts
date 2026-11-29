/** Fréquences cardiaques du coureur, en battements par minute. */
export interface HrProfile {
  maxHr: number;
  restingHr: number;
}

/** Série temporelle d'une activité : `t` en secondes depuis le début, `hr` en bpm (null = pas de mesure). */
export interface HrSamples {
  t: number[];
  hr: (number | null)[];
}

export interface HrZone {
  zone: 1 | 2 | 3 | 4 | 5;
  minHr: number;
  maxHr: number;
}

/**
 * Au-delà de cet écart entre deux mesures, on considère une pause ou une perte de signal :
 * l'intervalle n'est compté ni dans les zones ni dans le TRIMP.
 * shortcut: seuil fixe de 60 s, à revoir si la montre enregistre en mode « smart recording » très espacé.
 */
export const MAX_SAMPLE_GAP_S = 60;

/** Bornes des zones de Karvonen, en fraction de la FC de réserve (modèle classique à 5 zones). */
export const KARVONEN_BOUNDS = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0] as const;

export function assertHrProfile({ maxHr, restingHr }: HrProfile): void {
  if (!(restingHr >= 25 && restingHr <= 120)) throw new RangeError(`FC au repos invraisemblable : ${restingHr}`);
  if (!(maxHr >= 100 && maxHr <= 240)) throw new RangeError(`FC max invraisemblable : ${maxHr}`);
  if (maxHr <= restingHr) throw new RangeError("la FC max doit être supérieure à la FC au repos");
}

/** Part de la FC de réserve (méthode de Karvonen), bornée à [0, 1]. */
export function hrReserveRatio(hr: number, profile: HrProfile): number {
  const ratio = (hr - profile.restingHr) / (profile.maxHr - profile.restingHr);
  return Math.min(1, Math.max(0, ratio));
}

/** Zones de FC de Karvonen : FC cible = FC repos + % × (FC max − FC repos). */
export function karvonenZones(profile: HrProfile): HrZone[] {
  assertHrProfile(profile);
  const reserve = profile.maxHr - profile.restingHr;
  const at = (p: number) => Math.round(profile.restingHr + p * reserve);
  return [1, 2, 3, 4, 5].map((zone) => ({
    zone: zone as HrZone["zone"],
    minHr: at(KARVONEN_BOUNDS[zone - 1]!),
    maxHr: at(KARVONEN_BOUNDS[zone]!),
  }));
}

/** Zone d'une FC : 0 sous la zone 1, 5 au-dessus de la FC max. */
export function zoneOf(hr: number, zones: HrZone[]): 0 | HrZone["zone"] {
  if (hr < zones[0]!.minHr) return 0;
  for (const z of zones) if (hr < z.maxHr) return z.zone;
  return 5;
}

/**
 * Parcourt les intervalles valides d'une série : appelle `fn(hr, dtSeconds)` pour chaque intervalle
 * dont la mesure de fin existe et dont la durée est comprise entre 0 et MAX_SAMPLE_GAP_S.
 */
export function forEachInterval(samples: HrSamples, fn: (hr: number, dt: number) => void): void {
  if (samples.t.length !== samples.hr.length) throw new RangeError("t et hr doivent avoir la même longueur");
  for (let i = 1; i < samples.t.length; i++) {
    const dt = samples.t[i]! - samples.t[i - 1]!;
    const hr = samples.hr[i];
    if (hr == null || dt <= 0 || dt > MAX_SAMPLE_GAP_S) continue;
    fn(hr, dt);
  }
}

/** Temps passé dans chaque zone, en secondes. L'index 0 correspond à « sous la zone 1 ». */
export function timeInZones(samples: HrSamples, profile: HrProfile): number[] {
  const zones = karvonenZones(profile);
  const seconds = [0, 0, 0, 0, 0, 0];
  forEachInterval(samples, (hr, dt) => {
    seconds[zoneOf(hr, zones)]! += dt;
  });
  return seconds;
}
