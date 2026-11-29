import type { DataSource, EntityManager } from "typeorm";
import { Job, type AgentTrigger, type JobPayloads, type JobType } from "./job.entity.js";

/** Délai avant nouvelle tentative : 1 min, 2 min, 4 min… */
export const retryDelayMs = (attempt: number) => 60_000 * 2 ** (attempt - 1);

/**
 * Plus ancienne tâche selon l'ordre d'insertion. On trie sur le rowid de SQLite :
 * createdAt n'a qu'une précision à la seconde et ne départage pas deux tâches créées ensemble (synchro puis bilan à 7 h).
 */
async function oldest(m: EntityManager, where: string, params: unknown[]): Promise<Job | null> {
  const [row] = (await m.query(`SELECT id FROM jobs WHERE ${where} ORDER BY rowid ASC LIMIT 1`, params)) as { id: string }[];
  return row ? m.findOneBy(Job, { id: row.id }) : null;
}

export function createJobQueue(deps: { dataSource: DataSource; now?: () => Date; onEnqueue?: () => void }) {
  const { dataSource } = deps;
  const now = deps.now ?? (() => new Date());
  const repo = () => dataSource.getRepository(Job);
  const notify = () => deps.onEnqueue?.();

  return {
    async enqueue<T extends JobType>(type: T, payload: JobPayloads[T], opts: { scheduledFor?: Date } = {}): Promise<Job> {
      const job = await dataSource.transaction((m) => m.save(Job, {
        type,
        payload,
        status: "queued",
        attempts: 0,
        maxAttempts: 3,
        runAfter: now(),
        scheduledFor: opts.scheduledFor ?? null,
        result: null,
        error: null,
        startedAt: null,
        finishedAt: null,
      }));
      notify();
      return job;
    },

    /**
     * Met en file une occurrence planifiée, une seule fois : l'index unique (type, scheduledFor) refuse la seconde.
     * Renvoie false si cette occurrence a déjà été mise en file (par la planification ou par le rattrapage).
     */
    async enqueueOccurrence(type: Exclude<JobType, "agent_run">, scheduledFor: Date): Promise<boolean> {
      try {
        await this.enqueue(type, {}, { scheduledFor });
        return true;
      } catch (err) {
        if (String((err as { code?: unknown }).code).startsWith("SQLITE_CONSTRAINT")) return false;
        throw err;
      }
    },

    /**
     * Demande une exécution des agents (correction 5) : si une exécution attend déjà dans la file sans avoir démarré,
     * on lui ajoute les raisons et activités au lieu d'en créer une seconde.
     */
    async requestAgentRun(triggers: AgentTrigger[], activityIds: string[] = [], userMessages: string[] = []): Promise<Job> {
      const job = await dataSource.transaction(async (m) => {
        const pending = await oldest(m, `type = 'agent_run' AND status = 'queued'`, []);
        if (pending) {
          const p = pending.payload as JobPayloads["agent_run"];
          const messages = [...(p.userMessages ?? []), ...userMessages];
          pending.payload = {
            triggers: [...new Set([...p.triggers, ...triggers])],
            activityIds: [...new Set([...p.activityIds, ...activityIds])],
            ...(messages.length && { userMessages: messages }),
          };
          return m.save(Job, pending);
        }
        return m.save(Job, {
          type: "agent_run" as const,
          payload: { triggers: [...new Set(triggers)], activityIds: [...new Set(activityIds)], ...(userMessages.length && { userMessages }) },
          status: "queued" as const,
          attempts: 0,
          maxAttempts: 3,
          runAfter: now(),
          scheduledFor: null,
          result: null,
          error: null,
          startedAt: null,
          finishedAt: null,
        });
      });
      notify();
      return job;
    },

    /** Prend la plus ancienne tâche prête parmi les types gérés, et la passe en « running ». */
    async claimNext(types: JobType[]): Promise<Job | null> {
      if (types.length === 0) return null;
      return dataSource.transaction(async (m) => {
        // runAfter est stocké comme les autres dates TypeORM : "YYYY-MM-DD HH:MM:SS.SSS" en UTC, comparable comme texte.
        const nowText = now().toISOString().replace("T", " ").replace("Z", "");
        const job = await oldest(m, `status = 'queued' AND type IN (${types.map(() => "?").join(",")}) AND runAfter <= ?`, [...types, nowText]);
        if (!job) return null;
        job.status = "running";
        job.attempts += 1;
        job.startedAt = now();
        return m.save(Job, job);
      });
    },

    async complete(job: Job, result: unknown): Promise<void> {
      await dataSource.transaction((m) =>
        m.update(Job, { id: job.id }, { status: "done", result: (result ?? null) as object | null, error: null, finishedAt: now() }),
      );
    },

    /** Échec : nouvelle tentative différée, ou échec définitif après maxAttempts. */
    async fail(job: Job, error: string): Promise<void> {
      const final = job.attempts >= job.maxAttempts;
      await dataSource.transaction((m) => m.update(
        Job,
        { id: job.id },
        final
          ? { status: "failed", error, finishedAt: now() }
          : { status: "queued", error, runAfter: new Date(now().getTime() + retryDelayMs(job.attempts)) },
      ));
    },

    /** Au démarrage : une tâche restée « running » a été interrompue par un arrêt du processus. On la remet en file. */
    async requeueInterrupted(): Promise<number> {
      const res = await dataSource.transaction((m) => m.update(Job, { status: "running" }, { status: "queued", startedAt: null, runAfter: now() }));
      return res.affected ?? 0;
    },

    list(opts: { status?: Job["status"]; type?: JobType; limit: number }) {
      return repo().find({
        where: { ...(opts.status && { status: opts.status }), ...(opts.type && { type: opts.type }) },
        order: { createdAt: "DESC" },
        take: opts.limit,
      });
    },

  };
}

export type JobQueue = ReturnType<typeof createJobQueue>;
