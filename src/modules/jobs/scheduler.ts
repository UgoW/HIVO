import cron, { type ScheduledTask } from "node-cron";
import type { Logger } from "pino";
import type { JobQueue } from "./job-queue.js";
import { cronExpression, lastOccurrence, SCHEDULES, type Schedule } from "./schedule.js";

/** Planifie les tâches récurrentes dans le fuseau du coureur et rattrape les occurrences manquées au démarrage. */
export function createScheduler(deps: { queue: JobQueue; timeZone: string; logger: Logger; now?: () => Date; schedules?: Schedule[] }) {
  const { queue, timeZone, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const schedules = deps.schedules ?? SCHEDULES;
  let tasks: ScheduledTask[] = [];

  /**
   * Rattrapage (correction 4) : pour chaque planification, seule la **dernière** occurrence passée est mise en file,
   * et seulement si elle ne l'a pas déjà été. Après 4 jours éteint : une synchro, un bilan, au plus une planification.
   */
  async function catchUp(): Promise<string[]> {
    const enqueued: string[] = [];
    for (const s of schedules) {
      const at = lastOccurrence(s, now(), timeZone);
      if (at && (await queue.enqueueOccurrence(s.jobType, at))) enqueued.push(s.jobType);
    }
    if (enqueued.length) logger.info({ enqueued }, "rattrapage des tâches planifiées manquées");
    return enqueued;
  }

  return {
    catchUp,
    async start(): Promise<void> {
      await catchUp();
      tasks = schedules.map((s) =>
        cron.schedule(
          cronExpression(s),
          async () => {
            // L'occurrence est recalculée plutôt que lue sur l'horloge : deux déclenchements de la même minute donnent la même clé.
            const at = lastOccurrence(s, now(), timeZone);
            if (at) await queue.enqueueOccurrence(s.jobType, at);
          },
          { timezone: timeZone, name: s.jobType },
        ),
      );
    },
    async stop(): Promise<void> {
      await Promise.all(tasks.map((t) => t.stop()));
      tasks = [];
    },
  };
}

export type Scheduler = ReturnType<typeof createScheduler>;
