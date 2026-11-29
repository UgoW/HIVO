import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn, PrimaryGeneratedColumn, type Relation } from "typeorm";
import type { AgentTrigger } from "../jobs/job.entity.js";
import type { PlanChangeOp } from "../training-plan/plan-changes.js";

export type AgentRunStatus = "running" | "awaiting_approval" | "completed" | "failed" | "expired" | "rejected_by_user";

/** Résultat d'une exécution terminée : programme modifié, rien à changer, limite de révisions atteinte (D37). */
export type AgentRunOutcome = "committed" | "no_change" | "revision_limit" | "rules_violation" | "approved" | "rejected_by_user" | "expired";

export interface PendingCommit {
  baseVersion: number | null;
  changes: PlanChangeOp[];
  reason: string;
  classification: object;
  /** Problèmes relevés par le Stratège et encore ouverts au dernier tour (D72). */
  openIssues?: string[];
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  modelCalls: number;
  /** Part des entrées lue depuis le cache de prompt (absente des exécutions antérieures au cache). */
  cacheReadTokens?: number;
}

/** Une exécution du système d'agents (D36). Son id sert aussi de thread_id LangGraph. */
@Entity("agent_runs")
export class AgentRun {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  /** Tâche de fond à l'origine de l'exécution : permet de reprendre la même exécution après un arrêt (D43). */
  @Index({ unique: true })
  @Column({ type: "varchar", nullable: true })
  jobId!: string | null;

  @Column({ type: "simple-json" })
  triggers!: AgentTrigger[];

  @Column({ type: "simple-json" })
  activityIds!: string[];

  /** Demandes libres du coureur (D90, raison user_request) ; null pour les exécutions déclenchées automatiquement. */
  @Column({ type: "simple-json", nullable: true })
  userMessages!: string[] | null;

  @Column({ type: "text" })
  status!: AgentRunStatus;

  @Column({ type: "text", nullable: true })
  outcome!: AgentRunOutcome | null;

  /** Décision finale du Stratège. */
  @Column({ type: "simple-json", nullable: true })
  decision!: object | null;

  /** Changement important en attente de validation (D34). */
  @Column({ type: "simple-json", nullable: true })
  pending!: PendingCommit | null;

  @Column({ type: "integer", nullable: true })
  resultVersion!: number | null;

  @Column({ type: "text", nullable: true })
  error!: string | null;

  @Column({ type: "simple-json", nullable: true })
  usage!: TokenUsage | null;

  @Column({ type: "datetime", nullable: true })
  finishedAt!: Date | null;

  @CreateDateColumn({ type: "datetime" })
  createdAt!: Date;
}

/** Sortie structurée d'un agent pour un tour donné, avec ses appels d'outils (traçabilité, D32). */
@Entity("agent_contributions")
export class AgentContribution {
  /** "<runId>:<agent>:<tour>" : rejouer un nœud après une reprise n'ajoute pas de doublon. */
  @PrimaryColumn({ type: "varchar" })
  id!: string;

  @Index()
  @Column({ type: "varchar" })
  runId!: string;

  @ManyToOne(() => AgentRun, { onDelete: "CASCADE" })
  @JoinColumn({ name: "runId" })
  run?: Relation<AgentRun>;

  @Column({ type: "text" })
  agent!: string;

  @Column({ type: "integer" })
  round!: number;

  @Column({ type: "simple-json" })
  output!: object;

  /** Appels d'outils ; `result` (début du résultat) n'est gardé que pour une contribution en échec (D82). */
  @Column({ type: "simple-json" })
  toolCalls!: { name: string; args: unknown; result?: string }[];

  @Column({ type: "simple-json" })
  usage!: TokenUsage;

  @Column({ type: "integer" })
  durationMs!: number;

  @CreateDateColumn({ type: "datetime" })
  createdAt!: Date;
}
