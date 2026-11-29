import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Job } from "../../modules/jobs/job.entity.js";
import { createDataSource } from "./data-source.js";

const job = (type: Job["type"]) => ({
  type,
  status: "queued" as const,
  payload: {},
  attempts: 0,
  maxAttempts: 3,
  runAfter: new Date(),
  scheduledFor: null,
  result: null,
  error: null,
  startedAt: null,
  finishedAt: null,
});

describe("transactions concurrentes sur la connexion SQLite partagée", () => {
  const ds = createDataSource(":memory:");
  beforeAll(() => ds.initialize());
  afterAll(() => ds.destroy());

  it("l'échec de l'une n'annule pas l'autre, et elles ne s'entremêlent pas", async () => {
    const events: string[] = [];
    const failing = ds.transaction(async (m) => {
      events.push("A début");
      await m.save(Job, job("garmin_sync"));
      await new Promise((r) => setTimeout(r, 20)); // laisse à B l'occasion de démarrer
      events.push("A échec");
      throw new Error("échec de A");
    });
    const ok = ds.transaction(async (m) => {
      events.push("B début");
      await m.save(Job, job("daily_recovery"));
      events.push("B fin");
    });

    await expect(failing).rejects.toThrow("échec de A");
    await ok;
    expect(events).toEqual(["A début", "A échec", "B début", "B fin"]);
    expect((await ds.getRepository(Job).find()).map((j) => j.type)).toEqual(["daily_recovery"]);
  });
});
