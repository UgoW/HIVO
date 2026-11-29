import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp } from "../../test-utils.js";
import { Activity } from "../activities/activity.entity.js";
import { encodeRun } from "../imports/fit-fixtures.js";
import { RawImport } from "../imports/raw-import.entity.js";
import { DailyWellness } from "../wellness/daily-wellness.entity.js";
import { startFakeGarmin, VALID_API_KEY } from "./fake-garmin.js";
import { GarminConnection } from "./garmin-connection.entity.js";

const run = (id: number, startTimeLocal: string, movingDuration = 3000) => ({
  activityId: id,
  activityName: `Sortie ${id}`,
  startTimeLocal,
  activityType: { typeKey: "running" },
  distance: 10_000,
  movingDuration,
  averageHR: 150,
});

describe("synchronisation Garmin (API personnelle)", () => {
  let fake: Awaited<ReturnType<typeof startFakeGarmin>>;
  let t: Awaited<ReturnType<typeof createTestApp>>;

  beforeAll(async () => {
    fake = await startFakeGarmin();
    t = await createTestApp({ GARMIN_API_BASE: fake.baseUrl });
  });
  afterAll(async () => {
    await t.close();
    await fake.close();
  });
  beforeEach(async () => {
    for (const table of ["raw_imports", "activities", "daily_wellness", "garmin_connection"]) await t.dataSource.query(`DELETE FROM ${table}`);
    Object.assign(fake.state, {
      calls: [],
      activities: [],
      dailySummaries: [],
      sleep: [],
      hrv: { hrvSummaries: [] },
      weight: { dailyWeightSummaries: [] },
      failNext: undefined,
    });
  });

  const api = (method: "get" | "put" | "post" | "delete", path: string) => request(t.app)[method](`/api/v1/garmin${path}`);
  const configure = () => api("put", "/credentials").send({ apiKey: VALID_API_KEY });
  const sync = (days = 30) => api("post", "/sync").send({ days });

  it("refuse une clé que Garmin rejette, sans l'enregistrer", async () => {
    const res = await api("put", "/credentials").send({ apiKey: "mauvaise" });
    expect(res.status).toBe(400);
    expect(await t.dataSource.getRepository(GarminConnection).count()).toBe(0);
  });

  it("enregistre une clé valide chiffrée, jamais en clair", async () => {
    expect((await configure()).status).toBe(204);
    const [row] = await t.dataSource.query(`SELECT apiKeyEncrypted FROM garmin_connection`);
    expect(row.apiKeyEncrypted).toMatch(/^v1:/);
    expect(row.apiKeyEncrypted).not.toContain(VALID_API_KEY);
    expect((await api("get", "/status")).body).toMatchObject({ configured: true, lastImportAt: null, syncing: false });
  });

  it("synchro sans clé configurée : 409", async () => {
    expect((await sync()).status).toBe(409);
  });

  it("importe activités et données quotidiennes, fusionnées par jour", async () => {
    await configure();
    fake.state.activities = [run(1, "2026-01-10 08:00:00"), run(2, "2026-01-12 18:30:00"), { activityName: "sans identifiant" }];
    fake.state.dailySummaries = [{ calendarDate: "2026-01-12", heartRate: { restingValue: 47 }, stress: { avgLevel: 30 }, bodyBattery: { maxValue: 90 } }];
    fake.state.sleep = [{ calendarDate: "2026-01-12", sleepTimeSeconds: 28_000, sleepScores: { overall: { value: 85 } } }];
    fake.state.hrv = { hrvSummaries: [{ calendarDate: "2026-01-12", lastNightAvg: 64 }] };
    fake.state.weight = { dailyWeightSummaries: [{ summaryDate: "2026-01-12", latestWeight: { weight: 70_000 } }] };

    const res = await sync();
    expect(res.status).toBe(200);
    expect(res.body.activities).toEqual({ created: 2, updated: 0, unchanged: 0, duplicate: 0, skipped: 1 });
    expect(res.body.wellnessDays).toBe(1);

    const a = await t.dataSource.getRepository(Activity).findOneByOrFail({ externalId: "garmin-2" });
    expect(a).toMatchObject({ source: "garmin", name: "Sortie 2", durationSec: 3000 });
    expect(a.startTime.toISOString()).toBe("2026-01-12T17:30:00.000Z");

    const day = await t.dataSource.getRepository(DailyWellness).findOneByOrFail({ day: "2026-01-12" });
    expect(day).toMatchObject({ restingHr: 47, stressAvg: 30, bodyBatteryMax: 90, sleepSeconds: 28_000, sleepScore: 85, hrvMs: 64, weightKg: 70 });
    expect((await api("get", "/status")).body.lastImportAt).not.toBeNull();
  });

  it("resynchroniser les mêmes données ne change rien et ne duplique pas les données brutes", async () => {
    await configure();
    fake.state.activities = [run(1, "2026-01-10 08:00:00")];
    fake.state.hrv = { hrvSummaries: [{ calendarDate: "2026-01-12", lastNightAvg: 64 }] };
    await sync();
    const rawCount = await t.dataSource.getRepository(RawImport).count();

    const again = await sync();
    expect(again.body.activities).toMatchObject({ created: 0, unchanged: 1 });
    expect(await t.dataSource.getRepository(Activity).count()).toBe(1);
    expect(await t.dataSource.getRepository(RawImport).count()).toBe(rawCount);
  });

  it("une activité modifiée chez Garmin est mise à jour (upsert)", async () => {
    await configure();
    fake.state.activities = [run(1, "2026-01-10 08:00:00")];
    await sync();
    fake.state.activities = [{ ...run(1, "2026-01-10 08:00:00"), activityName: "Renommée" }];
    expect((await sync()).body.activities).toMatchObject({ updated: 1 });
    expect((await t.dataSource.getRepository(Activity).findOneByOrFail({ externalId: "garmin-1" })).name).toBe("Renommée");
  });

  it("un domaine ne remplace que ses colonnes ; une valeur absente devient null", async () => {
    await configure();
    fake.state.dailySummaries = [{ calendarDate: "2026-01-12", heartRate: { restingValue: 47 } }];
    fake.state.hrv = { hrvSummaries: [{ calendarDate: "2026-01-12", lastNightAvg: 64 }] };
    await sync();
    fake.state.hrv = { hrvSummaries: [{ calendarDate: "2026-01-12" }] }; // VFC absente cette fois
    await sync();
    const day = await t.dataSource.getRepository(DailyWellness).findOneByOrFail({ day: "2026-01-12" });
    expect(day).toMatchObject({ restingHr: 47, hrvMs: null });
  });

  it("doublon avec une activité importée en FIT (correction 7) : pas de seconde activité", async () => {
    await configure();
    const fit = encodeRun({ start: new Date("2026-01-10T07:00:00Z"), durationSec: 3000 });
    await request(t.app).post("/api/v1/imports/fit").attach("files", Buffer.from(fit), "a.fit");
    fake.state.activities = [run(1, "2026-01-10 08:00:20", 3010)]; // 20 s plus tard (heure de Paris), durée à 0,3 %

    expect((await sync()).body.activities).toMatchObject({ created: 0, duplicate: 1 });
    expect(await t.dataSource.getRepository(Activity).count()).toBe(1);
    const raw = await t.dataSource.getRepository(RawImport).findOneByOrFail({ kind: "garmin_activity" });
    expect(raw.status).toBe("duplicate");
  });

  it("erreur Garmin pendant la synchro : 502, la date de dernier import n'avance pas", async () => {
    await configure();
    fake.state.failNext = { status: 500, count: 1 };
    const res = await sync();
    expect(res.status).toBe(502);
    expect(res.type).toBe("application/problem+json");
    expect((await api("get", "/status")).body.lastImportAt).toBeNull();
  });

  it("période par défaut : 365 jours", async () => {
    await configure();
    const res = await api("post", "/sync").send({});
    expect(res.body.range.endDate).toBeDefined();
    const days = (Date.parse(res.body.range.endDate) - Date.parse(res.body.range.startDate)) / 86_400_000;
    expect(days).toBe(365);
  });

  it("supprimer la clé", async () => {
    await configure();
    expect((await api("delete", "/credentials")).status).toBe(204);
    expect((await api("get", "/status")).body.configured).toBe(false);
  });
});
