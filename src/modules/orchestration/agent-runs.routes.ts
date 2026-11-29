import { Router } from "express";
import type { DataSource } from "typeorm";
import { z } from "zod";
import { HttpError } from "../../shared/http/errors.js";
import { AgentContribution, AgentRun } from "./agent-run.entity.js";
import { applyChanges, PlanChangeError } from "../training-plan/plan-changes.js";
import type { TrainingPlanService } from "../training-plan/training-plan.service.js";
import type { JobQueue } from "../jobs/job-queue.js";
import type { Orchestrator } from "./orchestrator.service.js";
import type { RunEvent, RunEvents } from "./run-events.js";

const idParams = z.object({ id: z.uuid() });
const listQuery = z.object({
  status: z.enum(["running", "awaiting_approval", "completed", "failed", "expired", "rejected_by_user"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
/** D90 : demande libre du coureur. */
const userRequestBody = z.object({ message: z.string().trim().min(1).max(1000) });
const TERMINAL = new Set(["completed", "failed", "expired", "rejected_by_user"]);
const HEARTBEAT_MS = 15_000;

/** Exécutions des agents (D44, D45) : liste, détail, validation et suivi en direct. */
export function agentRunsRoutes(deps: {
  dataSource: DataSource;
  orchestrator: Orchestrator;
  events: RunEvents;
  plans: TrainingPlanService;
  queue: Pick<JobQueue, "requestAgentRun">;
  today: () => string;
}): Router {
  const { dataSource, orchestrator, events, plans, queue, today } = deps;
  const router = Router();
  const runs = () => dataSource.getRepository(AgentRun);
  const contributionsOf = (runId: string) => dataSource.getRepository(AgentContribution).find({ where: { runId }, order: { createdAt: "ASC", round: "ASC" } });

  /**
   * Demande libre du coureur (D90) : mise en file comme les autres déclencheurs (raison user_request), et traitée par le même
   * circuit (4 agents, règles, validation). Une exécution déjà en file regroupe les messages.
   */
  router.post("/", async (req, res) => {
    const { message } = userRequestBody.parse(req.body);
    const job = await queue.requestAgentRun(["user_request"], [], [message]);
    res.status(202).json({ agentRunJobId: job.id });
  });

  router.get("/", async (req, res) => {
    const { status, limit } = listQuery.parse(req.query);
    res.json(await runs().find({ where: status ? { status } : {}, order: { createdAt: "DESC" }, take: limit }));
  });

  /** Exécutions dont un changement important attend ta validation (D34). */
  router.get("/pending", async (_req, res) => {
    res.json(await runs().find({ where: { status: "awaiting_approval" }, order: { createdAt: "ASC" } }));
  });

  /**
   * Détail d'une exécution. `plan` donne le calendrier au MÊME format que GET /plan ({ version, sessions }) :
   * `current` (programme en vigueur) et `proposed` (programme qui résulterait du changement en attente), pour les afficher
   * avec le même composant.
   */
  router.get("/:id", async (req, res) => {
    const { id } = idParams.parse(req.params);
    const run = await runs().findOneBy({ id });
    if (!run) throw new HttpError(404, "Not Found", "Exécution introuvable.");
    const current = await plans.currentPlan();
    let proposed: { version: null; basedOn: number | null; sessions: unknown[] } | null = null;
    if (run.status === "awaiting_approval" && run.pending) {
      try {
        proposed = { version: null, basedOn: run.pending.baseVersion, sessions: applyChanges(current.sessions, run.pending.changes, today()) };
      } catch (err) {
        if (!(err instanceof PlanChangeError)) throw err; // programme modifié entre-temps : pas d'aperçu possible
      }
    }
    res.json({ ...run, contributions: await contributionsOf(id), plan: { current, proposed } });
  });

  router.post("/:id/approve", async (req, res) => {
    const { id } = idParams.parse(req.params);
    res.json(await orchestrator.resolve(id, true));
  });

  router.post("/:id/reject", async (req, res) => {
    const { id } = idParams.parse(req.params);
    res.json(await orchestrator.resolve(id, false));
  });

  /**
   * Suivi en direct (SSE, D45). À la connexion : un instantané (statut et contributions déjà enregistrées), puis les événements
   * au fil de l'eau. Le flux se ferme quand l'exécution se termine ou se met en pause.
   */
  router.get("/:id/events", async (req, res) => {
    const { id } = idParams.parse(req.params);
    const run = await runs().findOneBy({ id });
    if (!run) throw new HttpError(404, "Not Found", "Exécution introuvable.");

    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    // On s'abonne avant de lire l'instantané : aucun événement ne peut tomber entre les deux.
    const buffered: RunEvent[] = [];
    let live = false;
    const close = () => {
      unsubscribe();
      clearInterval(heartbeat);
      res.end();
    };
    const onEvent = (e: RunEvent) => {
      if (!live) return void buffered.push(e);
      send(e.type, e);
      if (e.type === "run_finished" || e.type === "awaiting_approval") close();
    };
    const unsubscribe = events.subscribe(id, onEvent);
    const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS);
    req.on("close", () => {
      unsubscribe();
      clearInterval(heartbeat);
    });

    const current = (await runs().findOneBy({ id }))!;
    send("snapshot", { status: current.status, outcome: current.outcome, contributions: (await contributionsOf(id)).map((c) => ({ agent: c.agent, round: c.round })) });
    if (TERMINAL.has(current.status) || current.status === "awaiting_approval") return close();
    live = true;
    for (const e of buffered.splice(0)) onEvent(e);
  });

  return router;
}
