/**
 * Résultat d'un indicateur (correction 8).
 * Quand les données ne suffisent pas, on renvoie `value: null` avec la raison, au lieu d'un chiffre trompeur.
 * Les agents doivent présenter l'indicateur comme indisponible et ne pas s'en servir pour décider.
 */
export type Indicator<T> =
  | { value: T }
  | { value: null; reason: "insufficient_history"; daysAvailable: number; daysRequired: number }
  | { value: null; reason: "insufficient_data"; available: number; required: number }
  | { value: null; reason: "no_load" };

export const ok = <T>(value: T): Indicator<T> => ({ value });

export const insufficientHistory = <T>(daysAvailable: number, daysRequired: number): Indicator<T> => ({
  value: null,
  reason: "insufficient_history",
  daysAvailable: Math.max(0, daysAvailable),
  daysRequired,
});

export const insufficientData = <T>(available: number, required: number): Indicator<T> => ({
  value: null,
  reason: "insufficient_data",
  available,
  required,
});

/** Minimums d'historique validés dans le plan (correction 8). */
export const MIN_HISTORY_DAYS = {
  atl: 7,
  acwr: 28,
  ctl: 42,
  tsb: 42,
  wellnessBaseline: 60,
} as const;
