import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp } from "../../test-utils.js";
import { addDays, dayRange } from "../../shared/time/days.js";
import { Activity } from "../activities/activity.entity.js";
import { AthleteProfile } from "../athlete-profile/athlete-profile.entity.js";
import { Goal } from "../goal/goal.entity.js";
import { DailyWellness } from "../wellness/daily-wellness.entity.js";
import { encodeRun } from "../imports/fit-fixtures.js";
import { toLangChainTool } from "./langchain-tools.js";

const NOW = new Date("2026-03-02T10:00:00Z"); // lundi 2 mars, 11 h à Paris
const TODAY = "2026-03-02";
const ctx = { agentRunId: null };

describe("couche d'outils (D11)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  beforeAll(async () => (t = await createTestApp({}, { now: () => NOW })));
  afterAll(() => t.close());
  beforeEach(async () => {
    for (const table of ["activity_streams", "activities", "raw_imports", "athlete_profile", "daily_wellness", "goal"]) await t.dataSource.query(`DELETE FROM ${table}`);
  });

  const run = <N extends keyof typeof t.container.tools>(name: N, input: object) =>
    (t.container.tools[name].run as (i: unknown, c: typeof ctx) => Promise<unknown>)(t.container.tools[name].schema.parse(input), ctx);
  const save = <T>(entity: new () => T, rows: Partial<T>[]) => t.dataSource.transaction((m) => m.save(entity, rows as T[]));
  const run30Days = () =>
    save(
      Activity,
      dayRange(addDays(TODAY, -45), addDays(TODAY, -1))
        .filter((_, i) => i % 2 === 0)
        .map((d, i) => ({
          source: "fit" as const,
          externalId: `a${i}`,
          sport: "running",
          startTime: new Date(`${d}T07:00:00Z`),
          durationSec: 3000,
          distanceM: 10_000,
          avgHr: 145,
          maxHr: 172 + (i === 3 ? 6 : 0),
          vo2Max: i === 22 ? 51 : null,
        })),
    );

  it("charge indisponible tant que le profil est incomplet (D54)", async () => {
    expect(await run("get_load_metrics", {})).toMatchObject({ available: false, missingProfileFields: ["sex", "maxHr", "restingHr"] });
  });

  it("charge disponible avec un profil complet : ATL, CTL, TSB et ACWR calculés par le serveur", async () => {
    await save(AthleteProfile, [{ id: 1, sex: "male", maxHr: 185, restingHr: 50 }]);
    await run30Days();
    const r = (await run("get_load_metrics", {})) as { available: true; status: { atl: { value: number }; ctl: { value: number }; acwr: { value: unknown } }; recentDailyLoads: unknown[] };
    expect(r.available).toBe(true);
    expect(r.status.ctl.value).toBeGreaterThan(0);
    expect(r.status.acwr.value).not.toBeNull();
    expect(r.recentDailyLoads).toHaveLength(14);
  });

  it("get_load_metrics : volume réellement couru par semaine (D70)", async () => {
    await save(AthleteProfile, [{ id: 1, sex: "male", maxHr: 185, restingHr: 50 }]);
    await run30Days();
    const r = (await run("get_load_metrics", {})) as { weeklyVolume: { week: string; runs: number; minutes: number; km: number; inProgress?: true }[] };
    expect(r.weeklyVolume).toHaveLength(8);
    // Semaine du lundi 16 février : une sortie de 50 min et 10 km tous les 2 jours (17, 19 et 21).
    expect(r.weeklyVolume.find((w) => w.week === "2026-02-16")).toEqual({ week: "2026-02-16", runs: 3, minutes: 150, km: 30 });
    expect(r.weeklyVolume.at(-1)).toMatchObject({ week: TODAY, inProgress: true, runs: 0 });
  });

  it("get_pace_zones : allure mesurée dans la zone de la FC, et allure de course visée (D69)", async () => {
    await save(AthleteProfile, [{ id: 1, sex: "male", maxHr: 190, restingHr: 50 }]); // Z2 : 134–148 bpm
    await save(Goal, [{ id: 1, name: "10 km", raceDay: "2026-04-12", distanceM: 10_000, targetTimeSec: 3000 }]);
    for (const [i, d] of ["2026-02-24", "2026-02-26"].entries()) {
      await t.container.importService.importFit(encodeRun({ start: new Date(`${d}T07:00:00Z`), durationSec: 1800, avgHr: 140, speedMps: 1000 / 330, serialNumber: 700 + i }), `${d}.fit`);
    }
    const r = (await run("get_pace_zones", {})) as { available: true; runs: number; goalPaceSecPerKm: number; paceByZone: Record<string, { value: unknown }> };
    expect(r).toMatchObject({ available: true, runs: 2, goalPaceSecPerKm: 300 });
    expect(r.paceByZone["2"]).toMatchObject({ value: { medianSecPerKm: 330 } });
    expect(r.paceByZone["4"]!.value).toBeNull();
  });

  it("get_goal : jours restants avant la course", async () => {
    await save(Goal, [{ id: 1, name: "Semi de Paris", raceDay: "2026-03-08", distanceM: 21_097.5, targetTimeSec: 6000 }]);
    expect(await run("get_goal", {})).toMatchObject({ goal: { name: "Semi de Paris", distanceKm: 21.0975 }, daysLeft: 6 });
  });

  describe("update_athlete_profile : bornes (D56)", () => {
    beforeEach(async () => {
      await run30Days(); // FC max observée : 178
      await save(DailyWellness, dayRange(addDays(TODAY, -6), TODAY).map((day) => ({ day, restingHr: 48 })));
      await save(AthleteProfile, [{ id: 1, sex: "male", maxHr: 175, restingHr: 52, vo2Max: null }]);
    });
    const profile = () => t.dataSource.getRepository(AthleteProfile).findOneByOrFail({ id: 1 });

    it("applique les valeurs dans les bornes", async () => {
      const r = await run("update_athlete_profile", { maxHr: 178, restingHr: 49, vo2Max: 51, reason: "données récentes" });
      expect(r).toMatchObject({ applied: { maxHr: 178, restingHr: 49, vo2Max: 51 }, rejected: [] });
      expect(await profile()).toMatchObject({ maxHr: 178, restingHr: 49, vo2Max: 51, sex: "male" });
    });

    it.each([
      ["FC max au-delà de la FC max observée", { maxHr: 180 }, "maxHr"],
      ["FC max en baisse", { maxHr: 170 }, "maxHr"],
      ["FC au repos loin de la moyenne Garmin", { restingHr: 55 }, "restingHr"],
      ["VO2max inventée", { vo2Max: 60 }, "vo2Max"],
    ])("refuse : %s", async (_l, input, field) => {
      const r = (await run("update_athlete_profile", { ...input, reason: "test" })) as { rejected: { field: string }[] };
      expect(r.rejected.map((x) => x.field)).toEqual([field]);
      expect(await profile()).toMatchObject({ maxHr: 175, restingHr: 52, vo2Max: null });
    });

    it("FC max : hausse limitée à 5 bpm par mise à jour", async () => {
      await save(AthleteProfile, [{ id: 1, maxHr: 170 }]);
      const r = (await run("update_athlete_profile", { maxHr: 178, reason: "test" })) as { rejected: { reason: string }[] };
      expect(r.rejected[0]?.reason).toMatch(/5 bpm/);
    });
  });

  it("adaptateur LangChain : erreur renvoyée au modèle sous forme de texte, sans interrompre l'agent", async () => {
    const lcTool = toLangChainTool(t.container.tools.get_activity_detail, ctx);
    expect(JSON.parse(await lcTool.invoke({ activityId: "inconnue" }))).toEqual({ error: "activité introuvable" });
  });
});
