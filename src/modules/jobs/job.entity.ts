import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from "typeorm";

export type JobStatus = "queued" | "running" | "done" | "failed";

/** Raisons d'une exécution des agents (D39, D40). */
export const AGENT_TRIGGERS = ["new_activity", "daily_recovery", "weekly_planning", "goal_changed", "pain_reported", "user_request"] as const;
export type AgentTrigger = (typeof AGENT_TRIGGERS)[number];

export interface JobPayloads {
  garmin_sync: Record<string, never>;
  daily_recovery: Record<string, never>;
  weekly_planning: Record<string, never>;
  /** Une seule exécution des agents regroupe toutes les raisons accumulées avant son démarrage (correction 5). */
  /** `userMessages` : demandes libres du coureur (D90), regroupées si une exécution attend déjà en file. */
  agent_run: { triggers: AgentTrigger[]; activityIds: string[]; userMessages?: string[] };
}

export type JobType = keyof JobPayloads;

/** Tâche de fond persistée (D41) : survit à un redémarrage, est relancée en cas d'échec. */
@Entity("jobs")
@Index("idx_jobs_pick", ["status", "runAfter"])
// Une occurrence planifiée n'est mise en file qu'une fois, même si la planification et le rattrapage la voient tous les deux.
@Index("uq_jobs_occurrence", ["type", "scheduledFor"], { unique: true })
export class Job {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "text" })
  type!: JobType;

  @Column({ type: "text" })
  status!: JobStatus;

  @Column({ type: "simple-json" })
  payload!: JobPayloads[JobType];

  @Column({ type: "simple-json", nullable: true })
  result!: object | null;

  @Column({ type: "text", nullable: true })
  error!: string | null;

  @Column({ type: "integer", default: 0 })
  attempts!: number;

  @Column({ type: "integer", default: 3 })
  maxAttempts!: number;

  /** La tâche n'est pas prise avant cet instant (relance différée après un échec). */
  @Column({ type: "datetime" })
  runAfter!: Date;

  /** Occurrence planifiée que la tâche représente (null pour une tâche mise en file à la demande). */
  @Column({ type: "datetime", nullable: true })
  scheduledFor!: Date | null;

  @Column({ type: "datetime", nullable: true })
  startedAt!: Date | null;

  @Column({ type: "datetime", nullable: true })
  finishedAt!: Date | null;

  @CreateDateColumn({ type: "datetime" })
  createdAt!: Date;
}
