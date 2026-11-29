import { Activity, ActivityStream } from "../../modules/activities/activity.entity.js";
import { AthleteProfile } from "../../modules/athlete-profile/athlete-profile.entity.js";
import { GarminConnection } from "../../modules/garmin/garmin-connection.entity.js";
import { Goal } from "../../modules/goal/goal.entity.js";
import { RawImport } from "../../modules/imports/raw-import.entity.js";
import { Job } from "../../modules/jobs/job.entity.js";
import { AgentContribution, AgentRun } from "../../modules/orchestration/agent-run.entity.js";
import { KnowledgeChunk, KnowledgeDocument } from "../../modules/knowledge/knowledge.entity.js";
import { PainReport } from "../../modules/pain/pain-report.entity.js";
import { PlanChange, PlannedSession, TrainingPlan } from "../../modules/training-plan/training-plan.entity.js";
import { DailyWellness } from "../../modules/wellness/daily-wellness.entity.js";

/**
 * Liste de toutes les entités TypeORM. Chaque module ajoute ici les siennes.
 *
 * Convention : toujours donner le type de colonne explicitement (`@Column({ type: "text" })`).
 * tsx et Vitest compilent avec esbuild, qui n'émet pas les métadonnées de type des décorateurs.
 */
export const entities: Function[] = [Activity, ActivityStream, RawImport, DailyWellness, GarminConnection, Job, AthleteProfile, Goal, TrainingPlan, PlannedSession, PlanChange, AgentRun, AgentContribution, PainReport, KnowledgeDocument, KnowledgeChunk];
