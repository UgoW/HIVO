/** Routes de lecture et objectif (étape 7) : contrats HTTP, valeurs par défaut, erreurs et déclenchement D40. */
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp } from "./test-utils.js";
import { encodeRun } from "./modules/imports/fit-fixtures.js";
import { Job } from "./modules/jobs/job.entity.js";
import { DailyWellness } from "./modules/wellness/daily-wellness.entity.js";

const NOW = new Date("2026-01-15T09:00:00Z"); // jeudi 15 janvier, 10 h à Paris

describe("API (étape 7)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  beforeAll(async () => {
    t = await createTestApp({}, { now: () => NOW });
  });
  afterAll(() => t.close());

  const get = (path: string) => request(t.app).get(`/api/v1${path}`);
  const put = (path: string, body: object) => request(t.app).put(`/api/v1${path}`).send(body);

  describe("objectif (D24, D40)", () => {
    beforeEach(async () => {
      await t.dataSource.query("DELETE FROM goal");
      await t.dataSource.query("DELETE FROM jobs");
    });
    const semi = { name: "Semi de Paris", raceDay: "2026-03-08", distanceKm: 21.0975, targetTimeSec: 6000 };
    const agentRuns = () => t.dataSource.getRepository(Job).findBy({ type: "agent_run" });

    it("aucun objectif au départ", async () => {
      expect((await get("/goal")).body).toEqual({ goal: null });
    });

    it("saisir l'objectif déclenche la construction du programme par les agents (202)", async () => {
      const res = await put("/goal", semi);
      expect(res.status).toBe(202);
      expect(res.body.goal).toMatchObject({ name: "Semi de Paris", distanceKm: 21.0975, targetTimeSec: 6000 });
      const [job] = await agentRuns();
      expect(job).toMatchObject({ id: res.body.agentRunJobId, status: "queued", payload: { triggers: ["goal_changed"] } });
      expect((await get("/goal")).body.goal.raceDay).toBe("2026-03-08");
    });

    it("un objectif identique ne relance pas les agents ; une modification, si (regroupée avec la demande en attente)", async () => {
      await put("/goal", semi);
      const same = await put("/goal", semi);
      expect(same.status).toBe(200);
      expect(same.body.agentRunJobId).toBeNull();
      await put("/goal", { ...semi, targetTimeSec: 5900 });
      expect(await agentRuns()).toHaveLength(1); // correction 5 : une seule exécution en attente
    });

    it.each([
      ["course dans le passé", { ...semi, raceDay: "2026-01-10" }],
      ["course aujourd'hui", { ...semi, raceDay: "2026-01-15" }],
      ["distance négative", { ...semi, distanceKm: -5 }],
      ["champ inconnu", { ...semi, distanceM: 21097 }],
      ["date mal formée", { ...semi, raceDay: "08/03/2026" }],
    ])("refuse : %s (400)", async (_l, body) => {
      const res = await put("/goal", body);
      expect(res.status).toBe(400);
      expect(await agentRuns()).toHaveLength(0);
    });
  });

  describe("activités", () => {
    let fitId: string;
    beforeAll(async () => {
      await t.dataSource.query("DELETE FROM activities");
      for (const [i, iso] of ["2026-01-14T07:00:00Z", "2026-01-12T07:00:00Z", "2025-09-01T07:00:00Z"].entries()) {
        const res = await request(t.app)
          .post("/api/v1/imports/fit")
          
          .attach("files", Buffer.from(encodeRun({ start: new Date(iso), durationSec: 1800, serialNumber: 100 + i })), `${i}.fit`);
        if (i === 0) fitId = res.body.results[0].activityId;
      }
    });

    it("par défaut : les 90 derniers jours, de la plus récente à la plus ancienne", async () => {
      const res = await get("/activities");
      expect(res.body.map((a: { day: string }) => a.day)).toEqual(["2026-01-14", "2026-01-12"]);
      expect(res.body[0]).toMatchObject({ durationMin: 30, distanceKm: 5.4, sport: "running" });
    });

    it("filtres de dates et pagination", async () => {
      expect((await get("/activities?from=2025-08-01&to=2025-12-31")).body).toHaveLength(1);
      expect((await get("/activities?limit=1&offset=1")).body.map((a: { day: string }) => a.day)).toEqual(["2026-01-12"]);
      expect((await get("/activities?from=hier")).status).toBe(400);
    });

    it("détail et séries ; 404 et 400 sinon", async () => {
      expect((await get(`/activities/${fitId}`)).body).toMatchObject({ id: fitId, hasSecondBySecondData: true, missingProfileFields: ["sex", "maxHr", "restingHr"] });
      const streams = await get(`/activities/${fitId}/streams`);
      expect(streams.body.t.length).toBe(streams.body.hr.length);
      expect((await get("/activities/00000000-0000-4000-8000-000000000000")).status).toBe(404);
      expect((await get("/activities/00000000-0000-4000-8000-000000000000/streams")).status).toBe(404);
      expect((await get("/activities/pas-un-id")).status).toBe(400);
    });
  });

  describe("santé quotidienne", () => {
    beforeAll(async () => {
      await t.dataSource.transaction((m) =>
        m.save(DailyWellness, [
          { day: "2026-01-14", restingHr: 48, hrvMs: 62 },
          { day: "2025-11-01", restingHr: 50 },
        ]),
      );
    });

    it("par défaut : les 30 derniers jours", async () => {
      expect((await get("/wellness")).body.map((d: { day: string }) => d.day)).toEqual(["2026-01-14"]);
      expect((await get("/wellness?from=2025-10-01")).body).toHaveLength(2);
    });

    it("refuse une période inversée ou trop longue", async () => {
      expect((await get("/wellness?from=2026-01-10&to=2026-01-01")).status).toBe(400);
      expect((await get("/wellness?from=2024-01-01&to=2026-01-14")).status).toBe(400);
    });
  });

  it("métriques : les mêmes indicateurs que ceux lus par les agents, avec la raison quand ils sont indisponibles", async () => {
    expect((await get("/metrics/load")).body).toMatchObject({ available: false, missingProfileFields: ["sex", "maxHr", "restingHr"] });
    expect((await get("/metrics/recovery")).body.hrv).toMatchObject({ value: null, reason: "insufficient_history" });
    expect((await get("/metrics/progression?day=2026-01-15")).body).toHaveProperty("efficiency");
    expect((await get("/metrics/load?day=demain")).status).toBe(400);
  });

  describe("programme (D27)", () => {
    beforeAll(async () => {
      await t.dataSource.query("DELETE FROM plan_changes");
      await t.dataSource.query("DELETE FROM training_plans");
    });

    it("aucun programme au départ", async () => {
      expect((await get("/plan")).body).toEqual({ version: null, sessions: [] });
      expect((await get("/plan/versions/1")).status).toBe(404);
    });

    it("version courante, historique, détail d'une version et journal des modifications", async () => {
      const easy = { day: "2026-01-19", type: "easy" as const, title: "Footing", durationMin: 45, distanceKm: null, targetZone: 2, paceMinSecPerKm: null, paceMaxSecPerKm: null, instructions: null };
      await t.container.plans.commit({ baseVersion: null, changes: [{ op: "add", session: easy }], reason: "création", today: "2026-01-15", approved: true });
      const ref = (await t.container.plans.currentPlan()).sessions[0]!.ref;
      await t.container.plans.commit({ baseVersion: 1, changes: [{ op: "update", ref, fields: { durationMin: 50 } }], reason: "ajustement", today: "2026-01-15", approved: false });

      expect((await get("/plan")).body).toMatchObject({ version: 2, sessions: [{ ref, durationMin: 50 }] });
      expect((await get("/plan/versions")).body.map((v: { version: number }) => v.version)).toEqual([2, 1]);
      expect((await get("/plan/versions/1")).body.sessions[0]).toMatchObject({ ref, durationMin: 45 });
      expect((await get("/plan/changes")).body.map((c: { toVersion: number; classification: string }) => [c.toVersion, c.classification])).toEqual([
        [2, "minor"],
        [1, "major"],
      ]);
    });
  });
});
