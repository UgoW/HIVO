import { Command } from "@langchain/langgraph";
import type { Logger } from "pino";
import type { DataSource } from "typeorm";
import { HttpError } from "../../shared/http/errors.js";
import { toLocalDay } from "../../shared/time/days.js";
import type { Job, JobPayloads } from "../jobs/job.entity.js";
import { AgentContribution, AgentRun, type AgentRunOutcome, type AgentRunStatus, type TokenUsage } from "./agent-run.entity.js";
import type { RunGraph } from "./graph.js";
import type { RunEvents } from "./run-events.js";

const STATUS_BY_OUTCOME: Record<AgentRunOutcome, AgentRunStatus> = {
  committed: "completed",
  no_change: "completed",
  revision_limit: "completed",
  rules_violation: "completed",
  approved: "completed",
  rejected_by_user: "rejected_by_user",
  expired: "expired",
};

/**
 * Message lisible d'une erreur du graphe. Quand plusieurs nœuds parallèles échouent, LangGraph regroupe leurs erreurs
 * (« Multiple errors occurred during superstep… ») : on remonte leurs messages, sans doublon.
 */
export function describeError(err: unknown): string {
  const nested = (err as { errors?: unknown }).errors;
  if (Array.isArray(nested) && nested.length > 0) return [...new Set(nested.map(describeError))].join(" ; ");
  return err instanceof Error ? err.message : String(err);
}

export function createOrchestrator(deps: { dataSource: DataSource; graph: RunGraph; events: RunEvents; logger: Logger; timeZone: string; now?: () => Date }) {
  const { dataSource, graph, events, logger, timeZone } = deps;
  const now = deps.now ?? (() => new Date());
  const runs = () => dataSource.getRepository(AgentRun);
  const configOf = (runId: string) => ({ configurable: { thread_id: runId } });
  const resolving = new Set<string>();

  async function usageOf(runId: string): Promise<TokenUsage> {
    const contributions = await dataSource.getRepository(AgentContribution).findBy({ runId });
    return contributions.reduce(
      (acc, c) => ({
        inputTokens: acc.inputTokens + c.usage.inputTokens,
        outputTokens: acc.outputTokens + c.usage.outputTokens,
        modelCalls: acc.modelCalls + c.usage.modelCalls,
        cacheReadTokens: acc.cacheReadTokens + (c.usage.cacheReadTokens ?? 0),
      }),
      { inputTokens: 0, outputTokens: 0, modelCalls: 0, cacheReadTokens: 0 },
    );
  }

  /** Lit l'état du graphe après une exécution et l'enregistre : pause en attente de validation, ou fin. */
  async function record(runId: string): Promise<AgentRun> {
    const snapshot = await graph.getState(configOf(runId));
    const values = snapshot.values as { decision: object | null; pending: AgentRun["pending"]; outcome: string | null; committedVersion: number | null };
    const paused = snapshot.next.includes("await_approval");
    const usage = await usageOf(runId);

    if (paused) {
      // La pause termine la tâche de fond : le verrou est libéré pendant l'attente (correction 1).
      await dataSource.transaction((m) => m.update(AgentRun, { id: runId }, { status: "awaiting_approval", pending: values.pending, decision: values.decision, usage }));
      const reasons = ((values.pending?.classification as { reasons?: string[] } | undefined)?.reasons ?? []).slice(0, 5);
      events.emit(runId, { type: "awaiting_approval", at: now().toISOString(), reasons });
    } else {
      const outcome = (values.outcome ?? "no_change") as AgentRunOutcome;
      const status = STATUS_BY_OUTCOME[outcome] ?? "completed";
      await dataSource.transaction((m) =>
        m.update(AgentRun, { id: runId }, { status, outcome, decision: values.decision, resultVersion: values.committedVersion, usage, finishedAt: now() }),
      );
      events.emit(runId, { type: "run_finished", at: now().toISOString(), status, outcome });
    }
    return runs().findOneByOrFail({ id: runId });
  }

  return {
    /** Crée l'exécution d'une tâche agent_run, ou retrouve celle d'une tentative précédente. */
    async prepare(job: Job): Promise<AgentRun> {
      const payload = job.payload as JobPayloads["agent_run"];
      return (
        (await runs().findOneBy({ jobId: job.id })) ??
        (await dataSource.transaction((m) =>
          m.save(AgentRun, { jobId: job.id, triggers: payload.triggers, activityIds: payload.activityIds, userMessages: payload.userMessages ?? null, status: "running" as const, outcome: null, decision: null, pending: null, resultVersion: null, error: null, usage: null, finishedAt: null }),
        ))
      );
    },

    /**
     * Traitement de la tâche agent_run. Si l'exécution a déjà commencé (arrêt du processus ou échec d'un appel au modèle),
     * on la reprend depuis le dernier point de sauvegarde au lieu de tout recommencer (D43).
     */
    async runForJob(job: Job, prepared?: AgentRun): Promise<{ runId: string; status: AgentRunStatus }> {
      const run = prepared ?? (await this.prepare(job));
      if (run.status !== "running") return { runId: run.id, status: run.status };

      const started = (await graph.getState(configOf(run.id))).values as { runId?: string };
      try {
        if (started.runId) {
          logger.warn({ runId: run.id }, "reprise d'une exécution des agents interrompue");
          await graph.invoke(null, configOf(run.id));
        } else {
          await graph.invoke({ runId: run.id, today: toLocalDay(now(), timeZone), triggers: run.triggers, activityIds: run.activityIds, userMessages: run.userMessages ?? [] }, configOf(run.id));
        }
      } catch (err) {
        const message = describeError(err);
        // Dernière tentative : l'exécution est marquée en échec ; sinon la tâche sera relancée et reprendra ici.
        if (job.attempts >= job.maxAttempts) {
          await dataSource.transaction((m) => m.update(AgentRun, { id: run.id }, { status: "failed", error: message, finishedAt: now() }));
          events.emit(run.id, { type: "run_finished", at: now().toISOString(), status: "failed", outcome: null });
        }
        throw new Error(message, { cause: err });
      }
      const recorded = await record(run.id);
      return { runId: recorded.id, status: recorded.status };
    },

    /** Validation (ou refus) d'un changement important en attente (D34). 409 si le programme a changé entre-temps (correction 1). */
    async resolve(runId: string, approved: boolean): Promise<AgentRun> {
      const run = await runs().findOneBy({ id: runId });
      if (!run) throw new HttpError(404, "Not Found", "Exécution introuvable.");
      if (run.status !== "awaiting_approval" || resolving.has(runId)) {
        throw new HttpError(409, "Conflict", `Cette exécution n'attend pas de validation (statut : ${run.status}).`);
      }
      resolving.add(runId);
      try {
        await graph.invoke(new Command({ resume: { approved } }), configOf(runId));
        const recorded = await record(runId);
        if (recorded.status === "expired") {
          throw new HttpError(409, "Conflict", "Le programme a changé depuis cette proposition : elle a expiré et n'a pas été appliquée.");
        }
        if (recorded.outcome === "rules_violation") {
          throw new HttpError(409, "Conflict", "Cette proposition ne respecte plus les règles de prévention (par exemple une douleur déclarée entre-temps) : elle n'a pas été appliquée.");
        }
        return recorded;
      } finally {
        resolving.delete(runId);
      }
    },
  };
}

export type Orchestrator = ReturnType<typeof createOrchestrator>;
