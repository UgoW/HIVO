import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { END, interrupt, START, StateGraph, StateSchema, type BaseCheckpointSaver, type GraphNode } from "@langchain/langgraph";
import { In, Not, type DataSource } from "typeorm";
import { z } from "zod";
import { runAgent, traceOf, type AgentName, type AgentResult } from "../agents/agents.js";
import { analysisReport, CRITIQUE_CRITERIA, planProposal, recoveryAssessment, strategistDecision, type StrategistDecision } from "../agents/schemas.js";
import { ATHLETE_PROFILE_ID, AthleteProfile } from "../athlete-profile/athlete-profile.entity.js";
import { GOAL_ID, Goal } from "../goal/goal.entity.js";
import { missingProfileFields } from "../metrics/metrics.service.js";
import { AGENT_TRIGGERS } from "../jobs/job.entity.js";
import { saveProfileUpdate, type ToolContext, type ToolRegistry } from "../tools/tool-registry.js";
import { mergeRevision, planChangeOp } from "../training-plan/plan-changes.js";
import { PlanConflictError, type TrainingPlanService } from "../training-plan/training-plan.service.js";
import { HttpError } from "../../shared/http/errors.js";
import { AgentContribution, AgentRun, type AgentRunOutcome } from "./agent-run.entity.js";
import { requests, type RunContext } from "./requests.js";
import type { RunEvents } from "./run-events.js";

/** D37 : au plus 2 tours de révision entre le Stratège et le Coach. */
export const MAX_REVISIONS = 2;

const pendingSchema = z.object({
  baseVersion: z.number().int().nullable(),
  changes: z.array(planChangeOp),
  reason: z.string(),
  classification: z.unknown(),
  /** Problèmes relevés par le Stratège et encore ouverts au dernier tour (D72), affichés avec la proposition. */
  openIssues: z.array(z.string()).optional(),
});

/** État partagé du graphe. Chaque clé n'est écrite que par un nœud à la fois (pas de réducteur nécessaire). */
export const RunState = new StateSchema({
  runId: z.string(),
  today: z.string(),
  triggers: z.array(z.enum(AGENT_TRIGGERS)),
  activityIds: z.array(z.string()),
  /** Demandes libres du coureur (D90). */
  userMessages: z.array(z.string()).default([]),
  situation: z.string().default(""),
  /** Résumé des dernières exécutions et des refus du coureur (D75). */
  memory: z.string().default(""),
  /** Mises à jour du profil validées par l'Analyste, appliquées à la décision finale du Stratège (D86). */
  profileUpdate: z.record(z.string(), z.number()).nullable().default(null),
  analysis: analysisReport.nullable().default(null),
  recoveryAssessment: recoveryAssessment.nullable().default(null),
  proposal: planProposal.nullable().default(null),
  decision: strategistDecision.nullable().default(null),
  revisionInstructions: z.string().nullable().default(null),
  /** Nombre de révisions déjà demandées par le Stratège. */
  revisions: z.number().int().default(0),
  /** Statut renvoyé par l'enregistrement du programme, fait par l'orchestrateur (D71). */
  commitStatus: z.string().nullable().default(null),
  committedVersion: z.number().int().nullable().default(null),
  pending: pendingSchema.nullable().default(null),
  outcome: z.string().nullable().default(null),
});

type State = typeof RunState.State;

export interface GraphDeps {
  dataSource: DataSource;
  tools: ToolRegistry;
  plans: TrainingPlanService;
  events: RunEvents;
  /** Un modèle par agent : l'Analyste et la Récupération tournent en parallèle. */
  modelFor: (agent: AgentName) => BaseChatModel;
  checkpointer: BaseCheckpointSaver;
}

const now = () => new Date().toISOString();

export function buildRunGraph(deps: GraphDeps) {
  const { dataSource, tools, plans, events, modelFor } = deps;

  /** Exécute un agent, enregistre sa contribution (idempotent) et diffuse les événements de début et de fin. */
  async function step<A extends AgentName>(
    state: State,
    agent: A,
    round: number,
    request: string,
    summary: (r: AgentResult<A>) => string,
    signal?: AbortSignal,
    extraCtx: Partial<ToolContext> = {},
  ) {
    events.emit(state.runId, { type: "node_started", node: agent, at: now() });
    const started = Date.now();
    let result: AgentResult<A>;
    try {
      // deferWrites : les écritures du profil attendent la fin de l'exécution (D86).
      result = await runAgent(agent, { model: modelFor(agent), tools, ctx: { agentRunId: state.runId, deferWrites: true, ...extraCtx } }, request, { signal });
    } catch (err) {
      // Trace de l'échec (appels d'outils, tokens) : sans elle, un dépassement de plafond est inexplicable. Une nouvelle
      // tentative réussie remplace cette contribution (même identifiant). Rien n'est enregistré pour une annulation.
      const trace = traceOf(err);
      if (trace && !signal?.aborted) {
        await dataSource.transaction((m) =>
          m.save(AgentContribution, {
            id: `${state.runId}:${agent}:${round}`,
            runId: state.runId,
            agent,
            round,
            output: { error: (err as Error).message, ...(trace.formatErrors.length && { formatErrors: trace.formatErrors }) },
            toolCalls: trace.toolCalls,
            usage: trace.usage,
            durationMs: Date.now() - started,
          }),
        );
      }
      throw err;
    }
    await dataSource.transaction((m) =>
      m.save(AgentContribution, {
        id: `${state.runId}:${agent}:${round}`,
        runId: state.runId,
        agent,
        round,
        // Les sources retirées (D65) restent tracées dans la contribution.
        output: { ...(result.output as object), ...(result.rejectedSources.length > 0 && { rejectedSources: result.rejectedSources }) },
        toolCalls: result.toolCalls,
        usage: result.usage,
        durationMs: Date.now() - started,
      }),
    );
    events.emit(state.runId, { type: "node_finished", node: agent, at: now(), summary: summary(result) });
    return result;
  }

  const ctx = (s: State): RunContext => ({ today: s.today, triggers: s.triggers, activityIds: s.activityIds, situation: s.situation, memory: s.memory, userMessages: s.userMessages });

  /** D75 : les 3 dernières exécutions terminées et les refus récents du coureur, en quelques lignes. */
  async function memoryOf(runId: string): Promise<string> {
    const previous = await dataSource.getRepository(AgentRun).find({
      where: { id: Not(runId), status: Not(In(["running", "awaiting_approval"])) },
      order: { createdAt: "DESC" },
      take: 3,
    });
    const lines: string[] = [];
    for (const run of previous) {
      const d = run.decision as Partial<StrategistDecision> | null;
      const analyst = await dataSource.getRepository(AgentContribution).findOneBy({ runId: run.id, agent: "analyst" });
      const warnings = ((analyst?.output as { signals?: { level: string; message: string }[] } | undefined)?.signals ?? []).filter((x) => x.level === "warning").map((x) => x.message);
      lines.push(
        [
          `- ${run.createdAt.toISOString().slice(0, 10)} (${run.triggers.join(", ")}) : résultat ${run.outcome ?? run.status}`,
          d?.decision ? `, décision du Stratège ${d.decision}` : "",
          d?.rationale ? ` — ${d.rationale.slice(0, 300)}` : "",
          warnings.length ? ` Alertes de l'Analyste : ${warnings.join(" ; ").slice(0, 300)}` : "",
          run.outcome === "rejected_by_user" ? ` REFUSÉ PAR LE COUREUR : ne repropose pas la même chose sans élément nouveau (${run.pending?.reason.slice(0, 200) ?? ""}).` : "",
        ].join(""),
      );
    }
    return lines.length ? lines.join("\n") : "aucune exécution précédente";
  }

  /** Nœud de code (pas de LLM) : résume la situation, transmise ensuite à tous les agents. */
  const loadContext: GraphNode<typeof RunState> = async (s) => {
    events.emit(s.runId, { type: "node_started", node: "load_context", at: now() });
    const goal = await dataSource.getRepository(Goal).findOneBy({ id: GOAL_ID });
    const profile = await dataSource.getRepository(AthleteProfile).findOneBy({ id: ATHLETE_PROFILE_ID });
    const { version, sessions } = await plans.currentPlan();
    const missing = missingProfileFields(profile);
    const situation = [
      goal ? `objectif « ${goal.name} » le ${goal.raceDay} (${goal.distanceM / 1000} km)` : "aucun objectif de course défini",
      version === null ? "aucun programme en cours" : `programme version ${version} (${sessions.filter((x) => x.day >= s.today).length} séances à venir)`,
      missing.length ? `profil incomplet (${missing.join(", ")}) : la charge est indisponible` : "profil complet",
    ].join(" ; ");
    // La séance prévue du jour : sans elle, l'Analyste ne peut pas juger si la séance réalisée respecte la prescription.
    const todays = sessions.filter((x) => x.day === s.today);
    const prescribed = todays.length
      ? `\nSéance(s) prévue(s) aujourd'hui : ${todays.map((x) => `${x.title} (${x.type}, ${x.durationMin ?? "?"} min, zone ${x.targetZone ?? "?"}${x.paceMinSecPerKm ? `, allure ${x.paceMinSecPerKm}–${x.paceMaxSecPerKm} s/km` : ""})`).join(" ; ")}.`
      : "";
    events.emit(s.runId, { type: "node_finished", node: "load_context", at: now(), summary: situation });
    return { situation: situation + prescribed, memory: await memoryOf(s.runId) };
  };

  const analyst: GraphNode<typeof RunState> = async (s, config) => {
    const r = await step(s, "analyst", 0, requests.analyst(ctx(s)), (x) => x.output.summary, config.signal);
    // D86 : on garde les valeurs validées par le serveur (résultat réel de l'outil), pas ce que l'agent en dit.
    let profileUpdate: Record<string, number> | null = null;
    for (const t of r.toolResults.filter((x) => x.name === "update_athlete_profile")) {
      try {
        const res = JSON.parse(t.content) as { applied?: Record<string, number>; deferred?: boolean };
        if (res.deferred && res.applied) profileUpdate = { ...(profileUpdate ?? {}), ...res.applied };
      } catch {
        // résultat d'outil en erreur : rien à appliquer
      }
    }
    return { analysis: r.output, profileUpdate };
  };

  const recovery: GraphNode<typeof RunState> = async (s, config) => {
    const r = await step(s, "recovery", 0, requests.recovery(ctx(s)), (x) => `statut ${x.output.status}, zone max ${x.output.maxIntensityZone}`, config.signal);
    return { recoveryAssessment: r.output };
  };

  /** En révision, le Coach n'envoie que ses corrections (D87) : le code les fusionne avec sa proposition précédente. */
  const coach: GraphNode<typeof RunState> = async (s) => {
    const previous = s.revisions > 0 ? s.proposal : null;
    const r = await step(
      s,
      "coach",
      s.revisions,
      requests.coach(ctx(s), s.analysis!, s.recoveryAssessment!, s.revisionInstructions, previous),
      (x) => (previous && x.output.dropPrevious ? `${x.output.changes.length} correction(s), ${x.output.dropPrevious.length} modification(s) retirée(s)` : `${x.output.changes.length} modification(s) proposée(s)`),
      undefined,
      previous ? { previousChanges: previous.changes } : {},
    );
    // Champ omis dans la réponse finale (le modèle oublie parfois les champs facultatifs, test n°4) : on reprend celui du
    // dernier brouillon, pour enregistrer exactement ce que le Coach a validé avec draft_plan_changes.
    const lastDraft = r.toolCalls.filter((c) => c.name === "draft_plan_changes").at(-1)?.args as { dropPrevious?: number[] } | undefined;
    const drop = r.output.dropPrevious ?? lastDraft?.dropPrevious;
    const changes = previous ? mergeRevision(previous.changes, drop, r.output.changes) : r.output.changes;
    return { proposal: { ...r.output, changes } };
  };

  /**
   * Vérifications du serveur jointes à la demande du Stratège (test E2E n°2) : sans elles, il relisait 6 à 7 outils à chaque
   * exécution et a dépassé son plafond d'appels. Mêmes outils que les siens, appelés une fois par le code.
   */
  async function serverChecks(s: State) {
    const proposal = s.proposal!;
    const toolCtx = { agentRunId: s.runId };
    // Le résumé du programme vient du brouillon (D88) : le même calcul que celui renvoyé au Coach.
    const { program = null, ...draft } = (await plans.draft(proposal.changes, s.today, s.runId)) as { program?: object } & Record<string, unknown>;
    const { version } = await plans.currentPlan();
    const load = (await tools.get_load_metrics.run({}, toolCtx)) as { weeklyVolume?: unknown };
    return {
      currentVersion: version,
      draft,
      programAfterProposal: program,
      rules: await tools.get_training_rules.run({}, toolCtx),
      paceZones: await tools.get_pace_zones.run({}, toolCtx),
      weeklyVolumeRun: load.weeklyVolume ?? null,
    };
  }

  /**
   * Le Stratège juge, l'orchestrateur écrit (D71) : « accepted » enregistre exactement la proposition du Coach. Révision
   * (au plus MAX_REVISIONS) si le Stratège la demande, s'il accepte malgré un « problem » dans sa critique (D72), ou si
   * l'enregistrement échoue (règles enfreintes, modification invalide, programme modifié entre-temps).
   * À la décision finale (pas de nouvelle révision), les mises à jour du profil validées par l'Analyste sont appliquées (D86).
   */
  const strategist: GraphNode<typeof RunState> = async (s) => {
    const result = await decide(s);
    if (result.outcome !== null && s.profileUpdate) await saveProfileUpdate(dataSource, s.profileUpdate);
    return result;
  };

  async function decide(s: State) {
    const r = await step(
      s,
      "strategist",
      s.revisions,
      requests.strategist(ctx(s), s.analysis!, s.recoveryAssessment!, s.proposal!, s.revisions, MAX_REVISIONS, s.revisionInstructions, await serverChecks(s)),
      (x) => `décision ${x.output.decision}${problemsOf(x.output).length ? ` (${problemsOf(x.output).length} problème(s) relevé(s))` : ""}`,
    );
    const d = r.output;
    const problems = problemsOf(d);
    const canRevise = s.revisions < MAX_REVISIONS;
    const revise = (instructions: string) => ({ decision: d, revisionInstructions: instructions, revisions: s.revisions + 1, outcome: null });

    if (d.decision === "revise") return canRevise ? revise(d.revisionInstructions ?? "Retravaille la proposition.") : { decision: d, outcome: "revision_limit" };
    if (d.decision === "rejected") return { decision: d, outcome: "no_change" };
    if (problems.length > 0 && canRevise) {
      return revise(["Le Stratège a relevé des problèmes dans sa critique : corrige-les.", ...problems.map((p) => `- ${p}`), d.revisionInstructions ?? ""].join("\n").trim());
    }

    const proposal = s.proposal!;
    let commit: Awaited<ReturnType<typeof plans.commit>>;
    try {
      commit = await plans.commit({ baseVersion: proposal.baseVersion, changes: proposal.changes, reason: d.rationale, today: s.today, approved: false, agentRunId: s.runId });
    } catch (err) {
      // Proposition inapplicable (séance inconnue…) ou programme modifié pendant l'exécution : le Coach doit la reprendre.
      if (!(err instanceof HttpError)) throw err;
      const message = `L'enregistrement a échoué : ${err.message} Relis le programme (get_current_plan) et vérifie avec draft_plan_changes.`;
      return canRevise ? revise(message) : { decision: d, outcome: err instanceof PlanConflictError ? "expired" : "no_change" };
    }
    if (commit.status === "violates_rules") {
      const message = ["Le serveur a refusé la proposition : règles de prévention des blessures enfreintes.", ...commit.violations.map((v) => `- ${v.message}`), "Corrige ces points (vérifie avec draft_plan_changes) avant de proposer à nouveau."].join("\n");
      return canRevise ? { ...revise(message), commitStatus: commit.status } : { decision: d, commitStatus: commit.status, outcome: "rules_violation" };
    }
    return {
      decision: d,
      commitStatus: commit.status,
      committedVersion: commit.status === "committed" ? commit.version : null,
      pending:
        commit.status === "requires_approval"
          ? { baseVersion: proposal.baseVersion, changes: proposal.changes, reason: d.rationale, classification: commit.classification, ...(problems.length && { openIssues: problems }) }
          : null,
      revisionInstructions: null,
      outcome: commit.status === "committed" ? "committed" : commit.status === "requires_approval" ? "awaiting_approval" : "no_change",
    };
  }

  /** Pause (D34) : ce nœud ne fait que s'interrompre. À la reprise, il est rejoué depuis le début, d'où son isolement. */
  const awaitApproval: GraphNode<typeof RunState> = (s) => {
    const answer = interrupt({ kind: "plan_approval", pending: s.pending }) as { approved: boolean };
    return { outcome: answer.approved ? "approve_requested" : "rejected_by_user" };
  };

  /** Après validation : enregistre le changement important, sauf si le programme a changé entre-temps (correction 1). */
  const applyApproval: GraphNode<typeof RunState> = async (s) => {
    if (s.outcome === "rejected_by_user" || !s.pending) return { outcome: "rejected_by_user" };
    try {
      const r = await plans.commit({ ...s.pending, today: s.today, approved: true, agentRunId: s.runId });
      // La situation a pu changer pendant l'attente (douleur déclarée…) : les règles sont revérifiées à la validation.
      if (r.status === "violates_rules") return { outcome: "rules_violation", commitStatus: r.status };
      return { outcome: "approved", committedVersion: r.status === "committed" ? r.version : null, commitStatus: r.status };
    } catch (err) {
      if (err instanceof PlanConflictError) return { outcome: "expired" };
      throw err;
    }
  };

  return new StateGraph(RunState)
    .addNode("load_context", loadContext)
    .addNode("analyst", analyst)
    .addNode("recovery", recovery)
    .addNode("coach", coach)
    .addNode("strategist", strategist)
    .addNode("await_approval", awaitApproval)
    .addNode("apply_approval", applyApproval)
    .addEdge(START, "load_context")
    // Analyste et Récupération en parallèle, puis le Coach une fois les deux terminés.
    .addEdge("load_context", "analyst")
    .addEdge("load_context", "recovery")
    .addEdge("analyst", "coach")
    .addEdge("recovery", "coach")
    .addEdge("coach", "strategist")
    .addConditionalEdges("strategist", (s) => (s.outcome === null ? "coach" : s.pending ? "await_approval" : END), ["coach", "await_approval", END])
    .addEdge("await_approval", "apply_approval")
    .addEdge("apply_approval", END)
    .compile({ checkpointer: deps.checkpointer });
}

export type RunGraph = ReturnType<typeof buildRunGraph>;

/** Critères de la grille notés « problem » (D72), sous forme lisible. */
function problemsOf(d: StrategistDecision): string[] {
  return CRITIQUE_CRITERIA.filter((c) => d.critique[c].verdict === "problem").map((c) => `${c} : ${d.critique[c].evidence}`);
}
