import { randomUUID } from "node:crypto";
import { IsNull, type DataSource, type EntityManager } from "typeorm";
import { HttpError } from "../../shared/http/errors.js";
import type { LocalDay } from "../../shared/time/days.js";
import { GOAL_ID, Goal } from "../goal/goal.entity.js";
import { AgentContribution } from "../orchestration/agent-run.entity.js";
import { PainReport } from "../pain/pain-report.entity.js";
import { applyChanges, classifyChanges, isReductionOnly, PlanChangeError, programSummary, sameSessions, type Classification, type PlanChangeOp, type PlanSession } from "./plan-changes.js";
import { checkSafety, checkStructure, describeRules, type SafetyContext, type Violation } from "./safety-rules.js";
import { PlanChange, PlannedSession, TrainingPlan } from "./training-plan.entity.js";

export type CommitResult =
  /** `safetyReduction` : changement important enregistré sans validation, car il ne fait qu'alléger (D74). */
  | { status: "committed"; version: number; classification: Classification; safetyReduction?: true }
  /** Règles de prévention des blessures enfreintes (D57, D58) : rien n'est écrit, la proposition doit être corrigée. */
  | { status: "violates_rules"; violations: Violation[]; classification: Classification | null }
  | { status: "requires_approval"; baseVersion: number | null; classification: Classification }
  | { status: "unchanged"; version: number | null };

const toPlanSession = (s: PlannedSession): PlanSession => ({
  ref: s.ref,
  day: s.day,
  type: s.type,
  title: s.title,
  durationMin: s.durationMin,
  distanceKm: s.distanceKm,
  targetZone: s.targetZone,
  paceMinSecPerKm: s.paceMinSecPerKm,
  paceMaxSecPerKm: s.paceMaxSecPerKm,
  instructions: s.instructions,
  status: s.status,
});

/** Conflit de version (correction 1) : le programme a changé depuis la version sur laquelle s'appuie la proposition. */
export class PlanConflictError extends HttpError {
  constructor(expected: number | null, actual: number | null) {
    super(409, "Conflict", `Le programme a changé (version ${actual ?? "aucune"} au lieu de ${expected ?? "aucune"}) : la proposition est périmée.`);
  }
}

export function createTrainingPlanService(deps: { dataSource: DataSource }) {
  const { dataSource } = deps;

  /** Contexte des règles de sécurité : course objectif, dernière évaluation de la Récupération de l'exécution, douleur active. */
  async function safetyContext(m: EntityManager, today: LocalDay, agentRunId: string | null | undefined): Promise<SafetyContext> {
    const goal = await m.findOneBy(Goal, { id: GOAL_ID });
    const recovery = agentRunId ? await m.findOne(AgentContribution, { where: { runId: agentRunId, agent: "recovery" }, order: { round: "DESC" } }) : null;
    const pains = await m.find(PainReport, { where: { resolvedDay: IsNull() }, order: { intensity: "DESC" } });
    const pain = pains.find((p) => p.intensity > 0);
    const r = recovery?.output as { status?: "green" | "orange" | "red"; forDays?: number; maxIntensityZone?: number } | undefined;
    return {
      today,
      raceDay: goal?.raceDay ?? null,
      recovery: r?.status ? { status: r.status, forDays: r.forDays ?? 1, maxIntensityZone: r.maxIntensityZone ?? 5 } : null,
      pain: pain ? { intensity: pain.intensity, reportedDay: pain.reportedDay, bodyArea: pain.bodyArea } : null,
    };
  }

  /** Semaines concernées par les règles hebdomadaires : celles que touche la proposition, ou toutes à la création. */
  const scopeOf = (version: number | null, c: Classification) => (version === null ? ("all" as const) : new Set(c.weeks.map((w) => w.week)));

  async function currentPlan(m: EntityManager = dataSource.manager): Promise<{ version: number | null; sessions: PlanSession[] }> {
    const plan = await m.findOne(TrainingPlan, { where: {}, order: { version: "DESC" } });
    if (!plan) return { version: null, sessions: [] };
    const sessions = await m.find(PlannedSession, { where: { planId: plan.id }, order: { day: "ASC" } });
    return { version: plan.version, sessions: sessions.map(toPlanSession) };
  }

  /** Simule des modifications sans rien écrire (outil draft_plan_changes du Coach), règles de sécurité comprises. */
  async function draft(changes: PlanChangeOp[], today: LocalDay, agentRunId?: string | null) {
    const { version, sessions } = await currentPlan();
    try {
      const proposed = applyChanges(sessions, changes, today);
      const classification = classifyChanges(version === null ? null : sessions, proposed, changes);
      const ctx = await safetyContext(dataSource.manager, today, agentRunId);
      const violations = [...checkSafety(proposed, ctx, scopeOf(version, classification)), ...checkStructure(proposed, ctx, version === null)];
      return { valid: violations.length === 0, baseVersion: version, classification, violations, program: programSummary(proposed, today) };
    } catch (err) {
      if (err instanceof PlanChangeError) return { valid: false as const, baseVersion: version, error: err.message };
      throw err;
    }
  }

  /**
   * Enregistre une nouvelle version (outil commit_plan_version du Stratège, D33).
   * - la proposition doit s'appuyer sur la version courante, sinon conflit (correction 1) ;
   * - un changement important (D38) n'est écrit qu'avec `approved` (validation du coureur, D34), sauf un pur allègement
   *   pendant une douleur active ou une récupération au rouge (D74) ;
   * - des modifications sans effet ne créent pas de version (`unchanged`).
   */
  async function commit(input: { baseVersion: number | null; changes: PlanChangeOp[]; reason: string; today: LocalDay; approved: boolean; agentRunId?: string | null }): Promise<CommitResult> {
    return dataSource.transaction(async (m) => {
      const { version, sessions } = await currentPlan(m);
      if (version !== input.baseVersion) throw new PlanConflictError(input.baseVersion, version);
      const ctx = await safetyContext(m, input.today, input.agentRunId);
      if (input.changes.length === 0) {
        // Même sans modification, le programme doit respecter les règles de récupération et de douleur des jours à venir.
        const violations = checkSafety(sessions, ctx, new Set());
        if (violations.length > 0) return { status: "violates_rules" as const, violations, classification: null };
        return { status: "unchanged" as const, version };
      }

      let proposed: PlanSession[];
      try {
        proposed = applyChanges(sessions, input.changes, input.today);
      } catch (err) {
        if (err instanceof PlanChangeError) throw new HttpError(422, "Unprocessable Content", err.message);
        throw err;
      }
      if (version !== null && sameSessions(sessions, proposed)) {
        const violations = checkSafety(sessions, ctx, new Set());
        if (violations.length > 0) return { status: "violates_rules" as const, violations, classification: null };
        return { status: "unchanged" as const, version };
      }
      const classification = classifyChanges(version === null ? null : sessions, proposed, input.changes);
      const violations = [...checkSafety(proposed, ctx, scopeOf(version, classification)), ...checkStructure(proposed, ctx, version === null)];
      if (violations.length > 0) return { status: "violates_rules" as const, violations, classification };
      const safetyReduction =
        classification.classification === "major" &&
        !input.approved &&
        version !== null &&
        (ctx.pain !== null || ctx.recovery?.status === "red") &&
        isReductionOnly(sessions, proposed, input.changes, classification);
      if (classification.classification === "major" && !input.approved && !safetyReduction) {
        return { status: "requires_approval" as const, baseVersion: version, classification };
      }
      const reason = safetyReduction ? `Allègement de sécurité (appliqué sans validation) : ${input.reason}` : input.reason;

      const nextVersion = (version ?? 0) + 1;
      const plan = await m.save(TrainingPlan, { version: nextVersion, summary: reason, agentRunId: input.agentRunId ?? null });
      await m.save(
        PlannedSession,
        proposed.map((s) => ({ ...s, id: randomUUID(), planId: plan.id, activityId: null })),
      );
      await m.save(PlanChange, {
        fromVersion: version,
        toVersion: nextVersion,
        reason,
        classification: classification.classification,
        changes: input.changes,
        details: classification,
        approvedByUser: classification.classification === "major" && !safetyReduction,
        agentRunId: input.agentRunId ?? null,
      });
      return { status: "committed" as const, version: nextVersion, classification, ...(safetyReduction && { safetyReduction: true as const }) };
    });
  }

  /** Règles en vigueur pour une exécution (texte destiné aux agents). */
  async function rules(today: LocalDay, agentRunId?: string | null) {
    const ctx = await safetyContext(dataSource.manager, today, agentRunId);
    return { ctx, rules: describeRules(ctx) };
  }

  return { currentPlan, draft, commit, rules };
}

export type TrainingPlanService = ReturnType<typeof createTrainingPlanService>;
