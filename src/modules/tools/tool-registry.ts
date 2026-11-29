import { z } from "zod";
import type { DataSource } from "typeorm";
import { addDays, toLocalDay, type LocalDay } from "../../shared/time/days.js";
import { ATHLETE_PROFILE_ID, AthleteProfile } from "../athlete-profile/athlete-profile.entity.js";
import { GOAL_ID, Goal } from "../goal/goal.entity.js";
import { KNOWLEDGE, type KnowledgeService } from "../knowledge/knowledge.service.js";
import { PainReport } from "../pain/pain-report.entity.js";
import type { MetricsService } from "../metrics/metrics.service.js";
import { mergeRevision, planChangeOp, type PlanChangeOp } from "../training-plan/plan-changes.js";
import type { TrainingPlanService } from "../training-plan/training-plan.service.js";

/**
 * Couche d'outils métier unique (D11) : chaque outil est défini une fois, puis exposé aux agents (LangChain)
 * et, au lot 3, au serveur MCP. Les outils calculent ; les agents interprètent (aucun calcul confié au LLM).
 */
export interface ToolDef<S extends z.ZodObject = z.ZodObject> {
  name: string;
  description: string;
  schema: S;
  run: (input: z.infer<S>, ctx: ToolContext) => Promise<unknown>;
}

export interface ToolContext {
  /** Exécution des agents en cours : tracée sur les versions du programme (D27). */
  agentRunId: string | null;
  /** Dans une exécution, les écritures du profil sont validées mais appliquées en fin d'exécution (D86). */
  deferWrites?: boolean;
  /** Révision du Coach : modifications de sa proposition précédente, que le brouillon fusionne avec `dropPrevious` (D87). */
  previousChanges?: PlanChangeOp[];
}

const defineTool = <S extends z.ZodObject>(def: ToolDef<S>) => def;

const optionalDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Jour de référence YYYY-MM-DD (aujourd'hui par défaut)");

/** Enregistre des valeurs du profil déjà validées par les bornes de update_athlete_profile (D56). */
export async function saveProfileUpdate(dataSource: DataSource, applied: Record<string, number>): Promise<void> {
  await dataSource.transaction(async (m) => {
    const current = await m.findOneBy(AthleteProfile, { id: ATHLETE_PROFILE_ID });
    await m.save(AthleteProfile, { ...(current ?? { id: ATHLETE_PROFILE_ID, sex: null, maxHr: null, restingHr: null, vo2Max: null }), ...applied });
  });
}

/** Bornes des mises à jour automatiques du profil (D56). */
export const PROFILE_BOUNDS = { maxHrStep: 5, restingHrTolerance: 2, vo2MaxTolerance: 0.5 } as const;

export function createToolRegistry(deps: {
  dataSource: DataSource;
  metrics: MetricsService;
  plans: TrainingPlanService;
  knowledge: KnowledgeService;
  timeZone: string;
  now?: () => Date;
}) {
  const { dataSource, metrics, plans, knowledge, timeZone } = deps;
  const now = deps.now ?? (() => new Date());
  const today = () => toLocalDay(now(), timeZone);
  const dayOr = (d: LocalDay | undefined) => d ?? today();
  const goal = () => dataSource.getRepository(Goal).findOneBy({ id: GOAL_ID });

  const tools = {
    get_activities: defineTool({
      name: "get_activities",
      description: "Liste les activités (résumés) d'une période, de la plus récente à la plus ancienne.",
      schema: z.object({
        from: optionalDay.describe("Premier jour YYYY-MM-DD (par défaut : 14 jours avant `to`)"),
        to: optionalDay,
        limit: z.number().int().min(1).max(100).default(30),
      }),
      run: async ({ from, to, limit }) => {
        const end = dayOr(to);
        return metrics.activities({ from: from ?? addDays(end, -13), to: end, limit });
      },
    }),

    get_recent_activities: defineTool({
      name: "get_recent_activities",
      description: "Activités des N derniers jours (résumés).",
      schema: z.object({ days: z.number().int().min(1).max(28).default(7) }),
      run: async ({ days }) => metrics.activities({ from: addDays(today(), -(days - 1)), to: today(), limit: 100 }),
    }),

    get_activity_detail: defineTool({
      name: "get_activity_detail",
      description: "Détail d'une activité : TRIMP, temps passé dans chaque zone de FC, facteur d'efficacité aérobie.",
      schema: z.object({ activityId: z.string().describe("Identifiant de l'activité") }),
      run: async ({ activityId }) => (await metrics.activityDetail(activityId)) ?? { error: "activité introuvable" },
    }),

    get_load_metrics: defineTool({
      name: "get_load_metrics",
      description:
        "Charge d'entraînement : ATL (fatigue, 7 j), CTL (forme de fond, 42 j), TSB (fraîcheur), ACWR (signal d'alerte), charges des 14 derniers jours, et volume réellement couru par semaine sur 8 semaines (minutes, km, nombre de sorties).",
      schema: z.object({ day: optionalDay }),
      run: async ({ day }) => ({ ...(await metrics.loadStatus(dayOr(day))), weeklyVolume: await metrics.weeklyVolume(dayOr(day)) }),
    }),

    get_pace_zones: defineTool({
      name: "get_pace_zones",
      description:
        "Allures réellement courues dans chaque zone de FC (Karvonen) sur les 42 derniers jours : médiane et fourchette (quartiles), en secondes par km, et allure de course visée (temps objectif ÷ distance). Une zone avec moins de 10 min mesurées est indisponible (value null). Sers-t'en pour prescrire les allures : n'en invente aucune.",
      schema: z.object({ day: optionalDay }),
      run: async ({ day }) => {
        const g = await goal();
        return {
          ...(await metrics.paceZones(dayOr(day))),
          goalPaceSecPerKm: g?.targetTimeSec && g.distanceM ? Math.round(g.targetTimeSec / (g.distanceM / 1000)) : null,
        };
      },
    }),

    get_progression: defineTool({
      name: "get_progression",
      description: "Progression aérobie (facteur d'efficacité sur 42 jours) et temps prédit sur la distance de la course objectif.",
      schema: z.object({ day: optionalDay }),
      run: async ({ day }) => metrics.progression(dayOr(day), (await goal())?.distanceM ?? null),
    }),

    get_wellness_trends: defineTool({
      name: "get_wellness_trends",
      description: "Récupération : écarts de VFC, FC au repos et sommeil par rapport à la référence personnelle (7 j contre 60 j), et valeurs des 7 derniers jours (stress, Body Battery).",
      schema: z.object({ day: optionalDay }),
      run: async ({ day }) => metrics.wellnessTrends(dayOr(day)),
    }),

    update_athlete_profile: defineTool({
      name: "update_athlete_profile",
      description:
        "Met à jour le profil à partir des données observées. Bornes appliquées par le serveur : FC max seulement à la hausse, d'au plus 5 bpm et jamais au-delà de la FC max observée ; FC au repos à ±2 bpm de la moyenne Garmin sur 7 jours ; VO2max égale à la dernière valeur Garmin. Les valeurs hors bornes sont refusées.",
      schema: z.object({
        maxHr: z.number().int().optional(),
        restingHr: z.number().int().optional(),
        vo2Max: z.number().optional(),
        reason: z.string().min(1).describe("Justification, citant les données utilisées"),
      }),
      run: async ({ maxHr, restingHr, vo2Max, reason }, ctx) => {
        const evidence = await metrics.profileEvidence(today());
        const current = await dataSource.getRepository(AthleteProfile).findOneBy({ id: ATHLETE_PROFILE_ID });
        const applied: Record<string, number> = {};
        const rejected: { field: string; reason: string }[] = [];

        if (maxHr != null) {
          const prev = current?.maxHr ?? null;
          if (evidence.maxObservedHr == null || maxHr > evidence.maxObservedHr) rejected.push({ field: "maxHr", reason: `supérieure à la FC max observée (${evidence.maxObservedHr ?? "aucune"})` });
          else if (prev != null && maxHr <= prev) rejected.push({ field: "maxHr", reason: `la FC max ne peut que monter (actuelle : ${prev})` });
          else if (prev != null && maxHr - prev > PROFILE_BOUNDS.maxHrStep) rejected.push({ field: "maxHr", reason: `hausse limitée à ${PROFILE_BOUNDS.maxHrStep} bpm par mise à jour` });
          else applied.maxHr = maxHr;
        }
        if (restingHr != null) {
          const avg = evidence.restingHr7dAvg;
          if (avg == null) rejected.push({ field: "restingHr", reason: "moins de 3 mesures Garmin sur 7 jours" });
          else if (Math.abs(restingHr - avg) > PROFILE_BOUNDS.restingHrTolerance) rejected.push({ field: "restingHr", reason: `trop loin de la moyenne sur 7 jours (${avg.toFixed(1)})` });
          else applied.restingHr = restingHr;
        }
        if (vo2Max != null) {
          const latest = evidence.latestGarminVo2Max;
          if (latest == null || Math.abs(vo2Max - latest) > PROFILE_BOUNDS.vo2MaxTolerance) rejected.push({ field: "vo2Max", reason: `doit correspondre à la dernière VO2max Garmin (${latest ?? "aucune"})` });
          else applied.vo2Max = latest;
        }

        if (Object.keys(applied).length === 0) return { applied, rejected, reason };
        // Dans une exécution, l'écriture attend la fin (D86) : toute l'exécution voit le même profil.
        if (ctx.deferWrites) return { applied, rejected, reason, deferred: true };
        await saveProfileUpdate(dataSource, applied);
        return { applied, rejected, reason };
      },
    }),

    get_goal: defineTool({
      name: "get_goal",
      description: "Course objectif : nom, date, distance, temps visé, et nombre de jours restants.",
      schema: z.object({}),
      run: async () => {
        const g = await goal();
        if (!g) return { goal: null };
        const daysLeft = Math.round((Date.parse(`${g.raceDay}T00:00:00Z`) - Date.parse(`${today()}T00:00:00Z`)) / 86_400_000);
        return { goal: { name: g.name, raceDay: g.raceDay, distanceKm: g.distanceM / 1000, targetTimeSec: g.targetTimeSec }, daysLeft };
      },
    }),

    get_current_plan: defineTool({
      name: "get_current_plan",
      description: "Programme en cours : version (à reprendre comme baseVersion d'une proposition) et toutes ses séances, avec leur référence `ref`.",
      schema: z.object({}),
      run: async () => plans.currentPlan(),
    }),

    get_upcoming_sessions: defineTool({
      name: "get_upcoming_sessions",
      description: "Séances prévues des N prochains jours (à partir d'aujourd'hui).",
      schema: z.object({ days: z.number().int().min(1).max(28).default(7) }),
      run: async ({ days }) => {
        const { version, sessions } = await plans.currentPlan();
        const end = addDays(today(), days - 1);
        return { version, sessions: sessions.filter((s) => s.day >= today() && s.day <= end) };
      },
    }),

    draft_plan_changes: defineTool({
      name: "draft_plan_changes",
      description:
        "Simule des modifications du programme SANS rien enregistrer : vérifie qu'elles sont applicables, liste les règles enfreintes (violations, à corriger), indique si le changement est important (validation du coureur : volume hebdomadaire > 15 %, séance clé supprimée, plus de 2 séances touchées) et résume le programme obtenu (program : séances, course, minutes par semaine). En révision, avec dropPrevious, la simulation porte sur ta proposition précédente corrigée.",
      schema: z.object({
        changes: z.array(planChangeOp),
        dropPrevious: z.array(z.number().int().min(0)).optional().describe("En révision : numéros des modifications de ta proposition précédente à retirer"),
      }),
      run: async ({ changes, dropPrevious }, ctx) =>
        plans.draft(ctx.previousChanges ? mergeRevision(ctx.previousChanges, dropPrevious, changes) : changes, today(), ctx.agentRunId),
    }),

    get_training_rules: defineTool({
      name: "get_training_rules",
      description:
        "Règles de prévention des blessures appliquées par le serveur (aujourd'hui : contraintes liées à une douleur déclarée), échéance de la course et douleur active. Une proposition qui enfreint une règle est refusée à l'enregistrement et repart au Coach.",
      schema: z.object({}),
      run: async (_input, ctx) => {
        const { ctx: safety, rules } = await plans.rules(today(), ctx.agentRunId);
        return { rules, raceDay: safety.raceDay, recoveryStatus: safety.recovery, activePain: safety.pain };
      },
    }),

    search_knowledge: defineTool({
      name: "search_knowledge",
      description:
        "Recherche dans la base documentaire (articles scientifiques ajoutés par le coureur : charge, progression, blessures…). Renvoie les extraits les plus proches avec titre, auteurs, année, référence, page et chunkId. Cite uniquement ces extraits, avec leur chunkId exact.",
      schema: z.object({
        query: z.string().min(3).max(300).describe("Question précise, de préférence en anglais si les articles le sont"),
        k: z.number().int().min(1).max(KNOWLEDGE.maxResults).default(KNOWLEDGE.defaultResults),
      }),
      run: async ({ query, k }) => {
        const { results, ignoredOtherModel } = await knowledge.search(query, k);
        return results.length === 0 ? { results, note: "Aucun document dans la base documentaire." } : { results, ...(ignoredOtherModel && { ignoredOtherModel }) };
      },
    }),

    get_pain_reports: defineTool({
      name: "get_pain_reports",
      description: "Douleurs déclarées par le coureur : actives (non résolues) et des 30 derniers jours, avec zone, intensité (0-10) et note.",
      schema: z.object({}),
      run: async () => {
        const list = await dataSource.getRepository(PainReport).find({ order: { reportedDay: "DESC" }, take: 20 });
        const recent = list.filter((p) => !p.resolvedDay || p.reportedDay >= addDays(today(), -30));
        return { active: recent.filter((p) => !p.resolvedDay), recent: recent.filter((p) => p.resolvedDay) };
      },
    }),

  } satisfies Record<string, ToolDef>;

  return tools;
}

export type ToolRegistry = ReturnType<typeof createToolRegistry>;
export type ToolName = keyof ToolRegistry;
