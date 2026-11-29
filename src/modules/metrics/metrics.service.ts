import { Between, MoreThanOrEqual, type DataSource } from "typeorm";
import { addDays, dayRange, toLocalDay, weekStart, type LocalDay } from "../../shared/time/days.js";
import { localDateTimeToUtc } from "../../shared/time/local-time.js";
import { Activity, ActivityStream } from "../activities/activity.entity.js";
import { ATHLETE_PROFILE_ID, AthleteProfile } from "../athlete-profile/athlete-profile.entity.js";
import { DailyWellness } from "../wellness/daily-wellness.entity.js";
import { karvonenZones, timeInZones, type HrProfile } from "./heart-rate.js";
import { loadStatus } from "./load.js";
import { efficiencyFactor, PACE_ZONES_WINDOW_DAYS, paceZones, predictRaceTime, progression } from "./performance.js";
import { trimpFromAverage, trimpFromSamples, type Sex } from "./trimp.js";
import { baselineDeviation, BASELINE_DAYS } from "./wellness.js";

/** Sports comptés dans la progression et la prédiction de course. */
const RUNNING = new Set(["running", "trail_running", "treadmill_running", "track_running", "street_running"]);
const PREDICTION_WINDOW_DAYS = 90;

export interface LoadProfile extends HrProfile {
  sex: Sex;
}

/** Champs du profil qui manquent pour calculer la charge (D29, D54). */
export function missingProfileFields(p: AthleteProfile | null): string[] {
  const missing: string[] = [];
  if (!p?.sex) missing.push("sex");
  if (!p?.maxHr) missing.push("maxHr");
  if (!p?.restingHr) missing.push("restingHr");
  return missing;
}

export function createMetricsService(deps: { dataSource: DataSource; timeZone: string }) {
  const { dataSource, timeZone } = deps;
  const startOfDay = (d: LocalDay) => localDateTimeToUtc(`${d} 00:00:00`, timeZone);

  async function profile(): Promise<{ profile: AthleteProfile | null; load: LoadProfile | null; missing: string[] }> {
    const p = await dataSource.getRepository(AthleteProfile).findOneBy({ id: ATHLETE_PROFILE_ID });
    const missing = missingProfileFields(p);
    return { profile: p, missing, load: missing.length === 0 ? { sex: p!.sex!, maxHr: p!.maxHr!, restingHr: p!.restingHr! } : null };
  }

  /** TRIMP d'une activité : intégré sur la série si elle existe, sinon à partir de la FC moyenne ; null sans FC. */
  function trimpOf(a: Activity, stream: ActivityStream | null, p: LoadProfile): number | null {
    if (stream && stream.data.hr.some((h) => h != null)) return trimpFromSamples(stream.data, p, p.sex);
    if (a.avgHr) return trimpFromAverage({ durationSec: a.durationSec, avgHr: a.avgHr }, p, p.sex);
    return null;
  }

  async function streamsFor(ids: string[]): Promise<Map<string, ActivityStream>> {
    if (ids.length === 0) return new Map();
    const streams = await dataSource.getRepository(ActivityStream).find({ where: ids.map((activityId) => ({ activityId })) });
    return new Map(streams.map((s) => [s.activityId, s]));
  }

  return {
    profile,

    /** État de la charge au jour `day` : ATL, CTL, TSB, ACWR, et charges des 14 derniers jours. */
    async loadStatus(day: LocalDay) {
      const { load, missing } = await profile();
      if (!load) return { available: false as const, reason: "profil incomplet", missingProfileFields: missing };

      const activities = await dataSource.getRepository(Activity).find({ order: { startTime: "ASC" } });
      if (activities.length === 0) return { available: false as const, reason: "aucune activité enregistrée" };
      const streams = await streamsFor(activities.map((a) => a.id));
      const loads = new Map<LocalDay, number>();
      let withoutHr = 0;
      for (const a of activities) {
        const t = trimpOf(a, streams.get(a.id) ?? null, load);
        if (t == null) withoutHr++;
        const d = toLocalDay(a.startTime, timeZone);
        loads.set(d, (loads.get(d) ?? 0) + (t ?? 0));
      }
      const firstDataDay = toLocalDay(activities[0]!.startTime, timeZone);
      return {
        available: true as const,
        status: loadStatus(loads, firstDataDay, day),
        recentDailyLoads: dayRange(addDays(day, -13), day).map((d) => ({ day: d, trimp: Math.round(loads.get(d) ?? 0) })),
        activitiesWithoutHeartRate: withoutHr,
      };
    },

    /** Écarts de VFC, FC au repos et sommeil à la référence personnelle, et valeurs des 7 derniers jours. */
    async wellnessTrends(day: LocalDay) {
      const rows = await dataSource.getRepository(DailyWellness).find({
        where: { day: Between(addDays(day, -(BASELINE_DAYS + 30)), day) },
        order: { day: "ASC" },
      });
      const series = (pick: (r: DailyWellness) => number | null) => rows.map((r) => ({ day: r.day, value: pick(r) }));
      return {
        hrv: baselineDeviation(series((r) => r.hrvMs), day, "higher_is_better"),
        restingHr: baselineDeviation(series((r) => r.restingHr), day, "lower_is_better"),
        sleep: baselineDeviation(series((r) => r.sleepSeconds), day, "higher_is_better"),
        last7Days: rows
          .filter((r) => r.day > addDays(day, -7))
          .map(({ day: d, restingHr, hrvMs, sleepSeconds, sleepScore, stressAvg, bodyBatteryMax }) => ({ day: d, restingHr, hrvMs, sleepSeconds, sleepScore, stressAvg, bodyBatteryMax })),
      };
    },

    async activities(opts: { from: LocalDay; to: LocalDay; limit: number; offset?: number }) {
      const list = await dataSource.getRepository(Activity).find({
        where: { startTime: Between(startOfDay(opts.from), startOfDay(addDays(opts.to, 1))) },
        order: { startTime: "DESC" },
        take: opts.limit,
        skip: opts.offset ?? 0,
      });
      return list.map((a) => ({
        id: a.id,
        day: toLocalDay(a.startTime, timeZone),
        name: a.name,
        sport: a.sport,
        durationMin: Math.round(a.durationSec / 60),
        distanceKm: a.distanceM == null ? null : Math.round(a.distanceM / 10) / 100,
        avgHr: a.avgHr,
        maxHr: a.maxHr,
        paceSecPerKm: a.distanceM ? Math.round(a.durationSec / (a.distanceM / 1000)) : null,
        elevationGainM: a.elevationGainM,
      }));
    },

    /** Détail d'une activité : résumé, TRIMP, temps par zone et facteur d'efficacité. */
    async activityDetail(id: string) {
      const a = await dataSource.getRepository(Activity).findOneBy({ id });
      if (!a) return null;
      const { load, missing } = await profile();
      const stream = (await streamsFor([id])).get(id) ?? null;
      return {
        id: a.id,
        day: toLocalDay(a.startTime, timeZone),
        name: a.name,
        sport: a.sport,
        source: a.source,
        durationMin: Math.round(a.durationSec / 60),
        distanceKm: a.distanceM == null ? null : Math.round(a.distanceM / 10) / 100,
        avgHr: a.avgHr,
        maxHr: a.maxHr,
        avgCadenceSpm: a.avgCadenceSpm,
        elevationGainM: a.elevationGainM,
        garminTrainingLoad: a.garminTrainingLoad,
        vo2Max: a.vo2Max,
        trimp: load ? trimpOf(a, stream, load) : null,
        zones: load ? karvonenZones(load) : null,
        secondsPerZone: load && stream ? timeInZones(stream.data, load) : null,
        efficiencyFactor: a.distanceM && a.avgHr ? efficiencyFactor({ distanceM: a.distanceM, durationSec: a.durationSec, avgHr: a.avgHr }) : null,
        hasSecondBySecondData: !!stream,
        ...(missing.length > 0 && { missingProfileFields: missing }),
      };
    },

    /** Progression aérobie (42 jours) et temps prédit sur la distance objectif (meilleurs efforts des 90 derniers jours). */
    async progression(day: LocalDay, targetDistanceM: number | null) {
      const runs = (
        await dataSource.getRepository(Activity).find({ where: { startTime: MoreThanOrEqual(startOfDay(addDays(day, -PREDICTION_WINDOW_DAYS))) } })
      ).filter((a) => RUNNING.has(a.sport) && a.startTime < startOfDay(addDays(day, 1)));
      const withHr = runs.filter((a) => a.distanceM && a.avgHr);
      return {
        efficiency: progression(
          withHr.map((a) => ({ start: a.startTime, efficiency: efficiencyFactor({ distanceM: a.distanceM!, durationSec: a.durationSec, avgHr: a.avgHr! }) })),
          day,
          timeZone,
        ),
        racePrediction:
          targetDistanceM == null
            ? null
            : predictRaceTime(
                runs.filter((a) => a.distanceM).map((a) => ({ activityId: a.id, distanceM: a.distanceM!, durationSec: a.durationSec })),
                targetDistanceM,
              ),
      };
    },

    /** Volume réellement couru par semaine (lundi → dimanche) sur les `weeks` dernières semaines, semaine en cours comprise (D70). */
    async weeklyVolume(day: LocalDay, weeks = 8) {
      const first = weekStart(addDays(day, -7 * (weeks - 1)));
      const runs = (
        await dataSource.getRepository(Activity).find({ where: { startTime: Between(startOfDay(first), startOfDay(addDays(day, 1))) } })
      ).filter((a) => RUNNING.has(a.sport));
      return Array.from({ length: weeks }, (_, i) => addDays(first, 7 * i)).map((week) => {
        const inWeek = runs.filter((a) => weekStart(toLocalDay(a.startTime, timeZone)) === week);
        return {
          week,
          runs: inWeek.length,
          minutes: Math.round(inWeek.reduce((acc, a) => acc + a.durationSec, 0) / 60),
          km: Math.round(inWeek.reduce((acc, a) => acc + (a.distanceM ?? 0), 0) / 100) / 10,
          ...(week === weekStart(day) && { inProgress: true }),
        };
      });
    },

    /** Allure réellement courue dans chaque zone de FC sur les 42 derniers jours (D69). */
    async paceZones(day: LocalDay) {
      const { load, missing } = await profile();
      if (!load) return { available: false as const, reason: "profil incomplet", missingProfileFields: missing };
      const runs = (
        await dataSource.getRepository(Activity).find({ where: { startTime: Between(startOfDay(addDays(day, -(PACE_ZONES_WINDOW_DAYS - 1))), startOfDay(addDays(day, 1))) } })
      ).filter((a) => RUNNING.has(a.sport));
      const streams = await streamsFor(runs.map((a) => a.id));
      const zones = karvonenZones(load);
      return { available: true as const, windowDays: PACE_ZONES_WINDOW_DAYS, runs: streams.size, zones, paceByZone: paceZones([...streams.values()].map((st) => st.data), zones) };
    },

    /** Moyenne de la FC au repos Garmin sur 7 jours, et FC max observée : bornes des mises à jour du profil (D56). */
    async profileEvidence(day: LocalDay) {
      const rows = await dataSource.getRepository(DailyWellness).find({ where: { day: Between(addDays(day, -6), day) } });
      const rhr = rows.map((r) => r.restingHr).filter((v): v is number => v != null);
      const { maxObserved } = (await dataSource.getRepository(Activity).createQueryBuilder("a").select("MAX(a.maxHr)", "maxObserved").getRawOne<{ maxObserved: number | null }>()) ?? { maxObserved: null };
      const latestVo2 = await dataSource.getRepository(Activity).findOne({ where: { vo2Max: MoreThanOrEqual(1) }, order: { startTime: "DESC" } });
      return {
        restingHr7dAvg: rhr.length >= 3 ? rhr.reduce((a, b) => a + b, 0) / rhr.length : null,
        maxObservedHr: maxObserved ?? null,
        latestGarminVo2Max: latestVo2?.vo2Max ?? null,
      };
    },
  };
}

export type MetricsService = ReturnType<typeof createMetricsService>;
