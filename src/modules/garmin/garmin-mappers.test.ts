import { describe, expect, it } from "vitest";
import { dayOf, itemsOf, mapGarminActivity, mapWellness } from "./garmin-mappers.js";

const garminRun = {
  activityId: 123456789,
  activityName: "Footing",
  startTimeLocal: "2026-01-15 08:00:00",
  activityType: { typeKey: "running" },
  distance: 10_000,
  movingDuration: 3000,
  duration: 3100,
  averageHR: 148.6,
  maxHR: 171,
  averageSpeed: 3.33,
  averageRunningCadenceInStepsPerMinute: 172,
  elevationGain: 85,
  activityTrainingLoad: 92.4,
  vO2MaxValue: 52,
};

describe("mapGarminActivity", () => {
  it("lit les champs du document et préfixe l'identifiant par garmin-", () => {
    expect(mapGarminActivity(garminRun, "Europe/Paris")).toEqual({
      externalId: "garmin-123456789",
      name: "Footing",
      sport: "running",
      startTime: new Date("2026-01-15T07:00:00Z"), // 08:00 à Paris en hiver
      durationSec: 3000, // movingDuration prioritaire sur duration
      distanceM: 10_000,
      avgHr: 149,
      maxHr: 171,
      avgSpeedMps: 3.33,
      avgCadenceSpm: 172,
      elevationGainM: 85,
      garminTrainingLoad: 92.4,
      vo2Max: 52,
    });
  });

  it("préfère startTimeGMT quand il est fourni", () => {
    const a = mapGarminActivity({ ...garminRun, startTimeGMT: "2026-01-15 06:30:00" }, "Europe/Paris");
    expect(a?.startTime.toISOString()).toBe("2026-01-15T06:30:00.000Z");
  });

  it("replis : duration si movingDuration manque, activityType sous forme de texte", () => {
    const { movingDuration: _m, ...rest } = garminRun;
    const a = mapGarminActivity({ ...rest, activityType: "trail_running" }, "Europe/Paris");
    expect(a).toMatchObject({ durationSec: 3100, sport: "trail_running" });
  });

  it("champ absent → null", () => {
    const a = mapGarminActivity({ activityId: 1, startTimeLocal: "2026-01-15 08:00:00", duration: 600 }, "Europe/Paris");
    expect(a).toMatchObject({ distanceM: null, avgHr: null, vo2Max: null, name: null, sport: "generic" });
  });

  it.each([
    ["sans identifiant", { ...garminRun, activityId: undefined }],
    ["sans date", { ...garminRun, startTimeLocal: undefined }],
    ["date illisible", { ...garminRun, startTimeLocal: "hier" }],
    ["sans durée", { ...garminRun, movingDuration: undefined, duration: undefined }],
    ["pas un objet", "texte"],
  ])("ignore une activité %s", (_l, item) => {
    expect(mapGarminActivity(item, "Europe/Paris")).toBeNull();
  });
});

describe("données quotidiennes", () => {
  it("résumés : champs imbriqués, sinon champs à plat", () => {
    expect(
      mapWellness("dailySummary", [
        { calendarDate: "2026-01-14", heartRate: { restingValue: 48 }, stress: { avgLevel: 31 }, bodyBattery: { maxValue: 88 } },
        { calendarDate: "2026-01-15", restingHeartRate: 50, averageStressLevel: 35, bodyBatteryHighestValue: 80 },
        { calendarDate: "2026-01-16" },
      ]),
    ).toEqual([
      { day: "2026-01-14", restingHr: 48, stressAvg: 31, bodyBatteryMax: 88 },
      { day: "2026-01-15", restingHr: 50, stressAvg: 35, bodyBatteryMax: 80 },
      { day: "2026-01-16", restingHr: null, stressAvg: null, bodyBatteryMax: null },
    ]);
  });

  it("sommeil : score en objet ou en nombre, champs éventuellement dans un sous-objet", () => {
    expect(
      mapWellness("sleep", [
        { calendarDate: "2026-01-14", sleepTimeSeconds: 27_000, sleepScores: { overall: { value: 82 } } },
        { dailySleepDTO: { calendarDate: "2026-01-15", sleepTimeSeconds: 25_200, sleepScores: { overall: 75 } } },
      ]),
    ).toEqual([
      { day: "2026-01-14", sleepSeconds: 27_000, sleepScore: 82 },
      { day: "2026-01-15", sleepSeconds: 25_200, sleepScore: 75 },
    ]);
  });

  it("VFC : lastNightAvg, sinon weeklyAvg ; réponse enveloppée dans un objet", () => {
    expect(
      mapWellness("hrv", { hrvSummaries: [{ calendarDate: "2026-01-14", lastNightAvg: 62 }, { calendarDate: "2026-01-15", weeklyAvg: 58 }] }),
    ).toEqual([
      { day: "2026-01-14", hrvMs: 62 },
      { day: "2026-01-15", hrvMs: 58 },
    ]);
  });

  it("poids : latestWeight.weight, converti des grammes en kg si besoin", () => {
    expect(
      mapWellness("weight", {
        dailyWeightSummaries: [
          { summaryDate: "2026-01-14", latestWeight: { weight: 72_500 } },
          { summaryDate: "2026-01-15", weight: 72.1 },
        ],
      }),
    ).toEqual([
      { day: "2026-01-14", weightKg: 72.5 },
      { day: "2026-01-15", weightKg: 72.1 },
    ]);
  });

  it("ignore les éléments sans jour lisible et les réponses vides", () => {
    expect(mapWellness("hrv", [{ lastNightAvg: 60 }])).toEqual([]);
    expect(mapWellness("hrv", null)).toEqual([]);
    expect(itemsOf("texte")).toEqual([]);
    expect(dayOf({ calendarDate: "2026-01-15T00:00:00" })).toBe("2026-01-15");
  });
});
