import { pino } from "pino";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp } from "../../test-utils.js";
import { startFakeGarmin, VALID_API_KEY } from "../garmin/fake-garmin.js";
import { Job } from "./job.entity.js";
import { createJobQueue } from "./job-queue.js";
import { createJobRunner, type JobHandlers } from "./job-runner.js";
import { createScheduler } from "./scheduler.js";

/** Horloge réglable, partagée par tous les services du test. */
function clock(iso: string) {
  let t = Date.parse(iso);
  return { now: () => new Date(t), set: (s: string) => (t = Date.parse(s)), advance: (ms: number) => (t += ms) };
}

describe("tâches de fond", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  const c = clock("2026-01-16T09:00:00Z");
  const logger = pino({ level: "silent" });

  beforeAll(async () => (t = await createTestApp({}, { now: c.now })));
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.dataSource.query("DELETE FROM jobs");
    c.set("2026-01-16T09:00:00Z");
  });

  const queue = () => createJobQueue({ dataSource: t.dataSource, now: c.now });
  const jobs = () => t.dataSource.getRepository(Job).find({ order: { createdAt: "ASC" } });

  describe("file et moteur", () => {
    it("traite les tâches une par une, dans l'ordre d'insertion, même créées à la même milliseconde", async () => {
      const q = queue();
      const order: string[] = [];
      let concurrent = 0;
      let maxConcurrent = 0;
      const handler = (name: string) => async () => {
        concurrent++;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        await new Promise((r) => setTimeout(r, 5));
        order.push(name);
        concurrent--;
      };
      await q.enqueue("garmin_sync", {});
      await q.enqueue("daily_recovery", {});
      await q.enqueue("weekly_planning", {});
      const runner = createJobRunner({
        queue: q,
        handlers: { garmin_sync: handler("sync"), daily_recovery: handler("recovery"), weekly_planning: handler("weekly") },
        logger,
      });
      await Promise.all([runner.drain(), runner.drain()]); // deux boucles concurrentes ne doivent rien paralléliser… au sein d'un même moteur
      expect(order).toEqual(["sync", "recovery", "weekly"]);
      expect((await jobs()).every((j) => j.status === "done")).toBe(true);
    });

    it("relance un échec après 1 min puis 2 min, et abandonne après 3 tentatives", async () => {
      const q = queue();
      await q.enqueue("garmin_sync", {});
      const runner = createJobRunner({ queue: q, handlers: { garmin_sync: async () => Promise.reject(new Error("Garmin indisponible")) }, logger });

      await runner.drain();
      let [job] = await jobs();
      expect(job).toMatchObject({ status: "queued", attempts: 1, error: "Garmin indisponible" });
      expect(job!.runAfter.getTime() - c.now().getTime()).toBe(60_000);

      await runner.drain(); // pas encore l'heure
      expect((await jobs())[0]!.attempts).toBe(1);

      c.advance(60_000);
      await runner.drain();
      [job] = await jobs();
      expect(job!.runAfter.getTime() - c.now().getTime()).toBe(120_000);

      c.advance(120_000);
      await runner.drain();
      [job] = await jobs();
      expect(job).toMatchObject({ status: "failed", attempts: 3 });
    });

    it("un type sans traitement reste en file (agent_run, en attendant l'étape 6)", async () => {
      const q = queue();
      await q.requestAgentRun(["daily_recovery"]);
      await createJobRunner({ queue: q, handlers: {}, logger }).drain();
      expect((await jobs())[0]!.status).toBe("queued");
    });

    it("au démarrage, une tâche interrompue (running) est remise en file", async () => {
      const q = queue();
      await q.enqueue("garmin_sync", {});
      await q.claimNext(["garmin_sync"]); // simule un arrêt pendant le traitement
      expect(await q.requeueInterrupted()).toBe(1);
      expect((await jobs())[0]).toMatchObject({ status: "queued", attempts: 1 });
    });
  });

  describe("regroupement des demandes d'exécution des agents (correction 5)", () => {
    it("deux demandes avant le démarrage → une seule exécution, avec les raisons et activités réunies", async () => {
      const q = queue();
      await q.requestAgentRun(["new_activity"], ["a1"]);
      await q.requestAgentRun(["daily_recovery"]);
      await q.requestAgentRun(["new_activity"], ["a2", "a1"]);
      const all = await jobs();
      expect(all).toHaveLength(1);
      expect(all[0]!.payload).toEqual({ triggers: ["new_activity", "daily_recovery"], activityIds: ["a1", "a2"] });
    });

    it("une fois l'exécution démarrée, une nouvelle demande crée une nouvelle exécution", async () => {
      const q = queue();
      await q.requestAgentRun(["new_activity"], ["a1"]);
      await q.claimNext(["agent_run"]);
      await q.requestAgentRun(["weekly_planning"]);
      expect((await jobs()).map((j) => j.status)).toEqual(["running", "queued"]);
    });
  });

  describe("rattrapage au démarrage (correction 4)", () => {
    const scheduler = () => createScheduler({ queue: queue(), timeZone: "Europe/Paris", logger, now: c.now });

    it("après 4 jours éteint : une synchro, un bilan et une planification, pas une par jour manqué", async () => {
      // Dernière synchro faite le lundi 12 janvier à 7 h ; on redémarre le vendredi 16 à 10 h (heure de Paris).
      await queue().enqueueOccurrence("garmin_sync", new Date("2026-01-12T06:00:00Z"));
      const before = new Set((await jobs()).map((j) => j.id));
      c.set("2026-01-16T09:00:00Z");
      expect(await scheduler().catchUp()).toEqual(["garmin_sync", "daily_recovery", "weekly_planning"]);

      const added = (await jobs()).filter((j) => !before.has(j.id));
      expect(added.map((j) => [j.type, j.scheduledFor!.toISOString()])).toEqual([
        ["garmin_sync", "2026-01-16T06:00:00.000Z"], // vendredi 7 h
        ["daily_recovery", "2026-01-16T06:00:00.000Z"],
        ["weekly_planning", "2026-01-11T19:00:00.000Z"], // dimanche 11 à 20 h
      ]);
    });

    it("rien à rattraper si les dernières occurrences sont déjà en file", async () => {
      await scheduler().catchUp();
      expect(await scheduler().catchUp()).toEqual([]);
      expect(await jobs()).toHaveLength(3);
    });
  });
});

describe("chaîne complète à 7 h : synchro, puis bilan, puis une seule demande d'exécution", () => {
  let fake: Awaited<ReturnType<typeof startFakeGarmin>>;
  let t: Awaited<ReturnType<typeof createTestApp>>;
  const c = clock("2026-01-15T09:00:00Z");

  beforeAll(async () => {
    fake = await startFakeGarmin();
    t = await createTestApp({ GARMIN_API_BASE: fake.baseUrl }, { now: c.now });
  });
  afterAll(async () => {
    await t.close();
    await fake.close();
  });

  it("synchro planifiée qui trouve une nouvelle sortie + bilan du matin → une exécution [new_activity, daily_recovery]", async () => {
    await request(t.app).put("/api/v1/garmin/credentials").send({ apiKey: VALID_API_KEY });
    await request(t.app).post("/api/v1/garmin/sync").send({ days: 7 }); // import initial (vide)

    // Le lendemain matin, une nouvelle sortie est disponible chez Garmin.
    fake.state.activities = [{ activityId: 42, startTimeLocal: "2026-01-16 06:30:00", movingDuration: 2400, activityType: { typeKey: "running" } }];
    c.set("2026-01-16T06:05:00Z"); // 7 h 05 à Paris
    // Fonctionnement normal : la planification du dimanche précédent a déjà eu lieu.
    await t.container.queue.enqueueOccurrence("weekly_planning", new Date("2026-01-11T19:00:00Z"));
    await t.dataSource.query(`UPDATE jobs SET status = 'done'`);
    await t.container.scheduler.catchUp(); // met en file la synchro et le bilan de 7 h
    await t.container.runner.drain();

    const all = await t.dataSource.getRepository(Job).find();
    const byType = (type: string) => all.filter((j) => j.type === type);
    expect(byType("garmin_sync")[0]).toMatchObject({ status: "done" });
    expect(byType("daily_recovery")[0]).toMatchObject({ status: "done" });
    const runs = byType("agent_run");
    expect(runs).toHaveLength(1);
    expect(runs[0]!.status).toBe("queued"); // pas encore de traitement : étape 6
    expect(runs[0]!.payload).toMatchObject({ triggers: ["new_activity", "daily_recovery"], activityIds: [expect.any(String)] });

    const res = await request(t.app).get("/api/v1/jobs?type=agent_run");
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
  });

  it("synchro planifiée sans clé Garmin : terminée avec « skipped », pas en échec", async () => {
    await request(t.app).delete("/api/v1/garmin/credentials");
    await t.dataSource.query("DELETE FROM jobs");
    await t.container.queue.enqueue("garmin_sync", {});
    await t.container.runner.drain();
    const [job] = await t.dataSource.getRepository(Job).find();
    expect(job).toMatchObject({ status: "done", result: { skipped: "clé Garmin non configurée" } });
  });
});
