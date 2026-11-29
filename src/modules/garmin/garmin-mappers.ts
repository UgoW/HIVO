import { localDateTimeToUtc } from "../../shared/time/local-time.js";
import type { DailyWellness } from "../wellness/daily-wellness.entity.js";

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const int = (v: unknown): number | null => {
  const n = num(v);
  return n == null ? null : Math.round(n);
};
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
/** Lit `a.b.c` dans un objet ; undefined si un maillon manque. */
const at = (o: unknown, path: string): unknown => path.split(".").reduce<unknown>((cur, k) => (isObj(cur) ? cur[k] : undefined), o);
/** Première valeur numérique trouvée parmi les chemins, dans l'ordre (« X, sinon Y »). */
const firstNum = (o: unknown, ...paths: string[]): number | null => {
  for (const p of paths) {
    const v = num(at(o, p));
    if (v != null) return v;
  }
  return null;
};

export interface GarminActivity {
  externalId: string;
  name: string | null;
  sport: string;
  startTime: Date;
  durationSec: number;
  distanceM: number | null;
  avgHr: number | null;
  maxHr: number | null;
  avgSpeedMps: number | null;
  avgCadenceSpm: number | null;
  elevationGainM: number | null;
  garminTrainingLoad: number | null;
  vo2Max: number | null;
}

/** Activité Garmin → activité normalisée. Renvoie null si l'identifiant, la date ou la durée manquent. */
export function mapGarminActivity(item: unknown, timeZone: string): GarminActivity | null {
  if (!isObj(item)) return null;
  const id = item.activityId;
  if (typeof id !== "number" && typeof id !== "string") return null;

  // startTimeGMT, quand Garmin le fournit, évite toute ambiguïté de fuseau (coureur en déplacement, changement d'heure).
  const gmt = str(item.startTimeGMT);
  const local = str(item.startTimeLocal);
  let startTime: Date;
  try {
    if (gmt) startTime = localDateTimeToUtc(gmt, "UTC");
    else if (local) startTime = localDateTimeToUtc(local, timeZone);
    else return null;
  } catch {
    return null;
  }

  const durationSec = firstNum(item, "movingDuration", "duration");
  if (durationSec == null) return null;

  return {
    externalId: `garmin-${id}`,
    name: str(item.activityName),
    sport: str(at(item, "activityType.typeKey")) ?? str(item.activityType) ?? "generic",
    startTime,
    durationSec,
    distanceM: num(item.distance),
    avgHr: int(item.averageHR),
    maxHr: int(item.maxHR),
    avgSpeedMps: num(item.averageSpeed),
    avgCadenceSpm: num(item.averageRunningCadenceInStepsPerMinute),
    elevationGainM: num(item.elevationGain),
    garminTrainingLoad: num(item.activityTrainingLoad),
    vo2Max: num(item.vO2MaxValue),
  };
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Liste des éléments d'une réponse quotidienne.
 * Le document ne décrit pas l'enveloppe des réponses : on accepte un tableau, ou un objet dont une propriété est un tableau.
 * shortcut: lecture tolérante faute d'exemple de réponse réel ; à resserrer dès qu'on a des réponses Garmin réelles (elles sont conservées dans raw_imports).
 */
export function itemsOf(body: unknown): Json[] {
  if (Array.isArray(body)) return body.filter(isObj);
  if (isObj(body)) {
    const list = Object.values(body).find(Array.isArray);
    if (list) return (list as unknown[]).filter(isObj);
    return [body];
  }
  return [];
}

/** Jour d'un élément quotidien. Certaines réponses imbriquent les champs (ex. sommeil) : on regarde aussi un niveau en dessous. */
export function dayOf(item: Json): string | null {
  for (const key of ["calendarDate", "summaryDate", "date"]) {
    const v = item[key];
    if (typeof v === "string" && DAY_RE.test(v.slice(0, 10))) return v.slice(0, 10);
  }
  for (const v of Object.values(item)) if (isObj(v)) return dayOf(v);
  return null;
}

/** Les champs d'un élément peuvent être à la racine ou dans un unique sous-objet (ex. `dailySleepDTO`). */
const fieldsOf = (item: Json, key: string): unknown => (key in item ? item : Object.values(item).find((v) => isObj(v) && key in v) ?? item);

export type WellnessPatch = Partial<Omit<DailyWellness, "updatedAt">> & { day: string };

/** Chaque domaine ne renseigne que ses colonnes ; une valeur absente est enregistrée comme null (document Garmin). */
export const wellnessMappers = {
  dailySummary: (item: Json): Omit<WellnessPatch, "day"> => ({
    restingHr: int(firstNum(item, "heartRate.restingValue", "restingHeartRate")),
    stressAvg: firstNum(item, "stress.avgLevel", "averageStressLevel"),
    bodyBatteryMax: int(firstNum(item, "bodyBattery.maxValue", "bodyBatteryHighestValue")),
  }),
  sleep: (item: Json): Omit<WellnessPatch, "day"> => {
    const f = fieldsOf(item, "sleepTimeSeconds");
    return {
      sleepSeconds: int(at(f, "sleepTimeSeconds")),
      sleepScore: int(firstNum(f, "sleepScores.overall.value", "sleepScores.overall")),
    };
  },
  hrv: (item: Json): Omit<WellnessPatch, "day"> => ({ hrvMs: firstNum(item, "lastNightAvg", "weeklyAvg") }),
  weight: (item: Json): Omit<WellnessPatch, "day"> => {
    const raw = firstNum(item, "latestWeight.weight", "weight");
    // Garmin exprime souvent le poids en grammes : aucune valeur en kg ne dépasse 1000.
    return { weightKg: raw == null ? null : raw > 1000 ? raw / 1000 : raw };
  },
};

export type WellnessDomain = keyof typeof wellnessMappers;

/** Toutes les lignes quotidiennes d'une réponse, pour un domaine. Les éléments sans jour lisible sont ignorés. */
export function mapWellness(domain: WellnessDomain, body: unknown): WellnessPatch[] {
  const patches: WellnessPatch[] = [];
  for (const item of itemsOf(body)) {
    const day = dayOf(item);
    if (day) patches.push({ day, ...wellnessMappers[domain](item) });
  }
  return patches;
}
