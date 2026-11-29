import type { Logger } from "pino";
import type { Job, JobPayloads, JobType } from "./job.entity.js";
import type { JobQueue } from "./job-queue.js";

export type JobHandler<T extends JobType = JobType> = (payload: JobPayloads[T], job: Job) => Promise<unknown>;
export type JobHandlers = { [T in JobType]?: JobHandler<T> };

const POLL_INTERVAL_MS = 5_000;

/**
 * Exécute les tâches **une par une** (D43) : c'est ce qui garantit qu'une seule exécution des agents est active à la fois.
 * Une exécution des agents mise en pause (validation attendue, D34) se termine côté file : elle ne bloque donc pas les suivantes
 * (correction 1). Les types sans traitement enregistré restent dans la file jusqu'à ce qu'un traitement existe.
 */
export function createJobRunner(deps: { queue: JobQueue; handlers: JobHandlers; logger: Logger }) {
  const { queue, handlers, logger } = deps;
  const types = Object.keys(handlers) as JobType[];
  let timer: NodeJS.Timeout | null = null;
  let running: Promise<void> | null = null;
  let stopped = true;

  /** Traite une tâche si une est prête. Renvoie false si la file était vide. */
  async function runOnce(): Promise<boolean> {
    const job = await queue.claimNext(types);
    if (!job) return false;
    const handler = handlers[job.type] as JobHandler | undefined;
    try {
      const result = await handler!(job.payload, job);
      await queue.complete(job, result);
      logger.info({ jobId: job.id, type: job.type }, "tâche terminée");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await queue.fail(job, message);
      logger.error({ jobId: job.id, type: job.type, attempt: job.attempts, err }, "échec de tâche");
    }
    return true;
  }

  /** Vide la file (tâches prêtes uniquement). */
  async function drain(): Promise<void> {
    while (await runOnce());
  }

  /** Réveille la boucle ; sans effet si un traitement est déjà en cours (il enchaînera de lui-même). */
  function kick(): void {
    if (stopped || running) return;
    running = drain()
      .catch((err) => logger.error({ err }, "erreur de la boucle de tâches"))
      .finally(() => {
        running = null;
      });
  }

  return {
    runOnce,
    drain,
    kick,
    start(): void {
      stopped = false;
      timer = setInterval(kick, POLL_INTERVAL_MS); // reprend aussi les relances différées
      kick();
    },
    async stop(): Promise<void> {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      await running; // laisse finir la tâche en cours
    },
  };
}

export type JobRunner = ReturnType<typeof createJobRunner>;
