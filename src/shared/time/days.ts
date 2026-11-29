/**
 * Jours calendaires dans le fuseau du coureur (ATHLETE_TZ).
 * Un `LocalDay` est une chaîne "YYYY-MM-DD" : comparable par ordre alphabétique et sans ambiguïté de fuseau.
 * Les instants restent stockés en UTC ; on ne convertit en jour local que pour regrouper par jour.
 */
export type LocalDay = string;

const MS_PER_DAY = 86_400_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Jour calendaire de l'instant `instant` vu depuis le fuseau `timeZone`. */
export function toLocalDay(instant: Date, timeZone: string): LocalDay {
  const parts = Object.fromEntries(formatterFor(timeZone).formatToParts(instant).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function toUtcMs(day: LocalDay): number {
  if (!DAY_RE.test(day)) throw new RangeError(`jour invalide : ${day}`);
  return Date.parse(`${day}T00:00:00Z`);
}

/** Ajoute `n` jours calendaires (n peut être négatif). Indépendant des changements d'heure. */
export function addDays(day: LocalDay, n: number): LocalDay {
  return new Date(toUtcMs(day) + n * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Nombre de jours de `from` à `to` (0 si identiques, négatif si `to` est avant `from`). */
export function daysBetween(from: LocalDay, to: LocalDay): number {
  return Math.round((toUtcMs(to) - toUtcMs(from)) / MS_PER_DAY);
}

/** Tous les jours de `from` à `to`, bornes incluses. */
export function dayRange(from: LocalDay, to: LocalDay): LocalDay[] {
  const n = daysBetween(from, to);
  return Array.from({ length: Math.max(0, n + 1) }, (_, i) => addDays(from, i));
}

/** Lundi de la semaine du jour donné (semaines du lundi au dimanche). */
export function weekStart(d: LocalDay): LocalDay {
  const weekday = new Date(`${d}T00:00:00Z`).getUTCDay(); // 0 = dimanche
  return addDays(d, -((weekday + 6) % 7));
}
