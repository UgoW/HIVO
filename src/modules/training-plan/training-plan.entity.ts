import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, OneToMany, PrimaryGeneratedColumn, type Relation } from "typeorm";
import type { PlanChangeOp, SessionType } from "./plan-changes.js";

/** Une version du programme (D27). La version courante est la plus élevée. */
@Entity("training_plans")
export class TrainingPlan {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Index({ unique: true })
  @Column({ type: "integer" })
  version!: number;

  @Column({ type: "text", nullable: true })
  summary!: string | null;

  @Column({ type: "varchar", nullable: true })
  agentRunId!: string | null;

  @CreateDateColumn({ type: "datetime" })
  createdAt!: Date;

  @OneToMany(() => PlannedSession, (s) => s.plan)
  sessions?: Relation<PlannedSession>[];
}

export type SessionStatus = "planned" | "done" | "skipped";

/** Séance prévue dans une version du programme. */
@Entity("planned_sessions")
@Index("idx_sessions_plan_day", ["planId", "day"])
export class PlannedSession {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "varchar" })
  planId!: string;

  @ManyToOne(() => TrainingPlan, (p) => p.sessions, { onDelete: "CASCADE" })
  @JoinColumn({ name: "planId" })
  plan?: Relation<TrainingPlan>;

  /** Identifiant stable de la séance d'une version à l'autre : c'est lui que les agents manipulent. */
  @Column({ type: "varchar" })
  ref!: string;

  /** Jour "YYYY-MM-DD" dans le fuseau du coureur. */
  @Column({ type: "text" })
  day!: string;

  @Column({ type: "text" })
  type!: SessionType;

  @Column({ type: "text" })
  title!: string;

  @Column({ type: "real", nullable: true })
  durationMin!: number | null;

  @Column({ type: "real", nullable: true })
  distanceKm!: number | null;

  /** Zone de FC de Karvonen visée (D30, D55). */
  @Column({ type: "integer", nullable: true })
  targetZone!: number | null;

  /** Fourchette d'allure indicative, en secondes par km (D55). */
  @Column({ type: "integer", nullable: true })
  paceMinSecPerKm!: number | null;

  @Column({ type: "integer", nullable: true })
  paceMaxSecPerKm!: number | null;

  @Column({ type: "text", nullable: true })
  instructions!: string | null;

  @Column({ type: "text", default: "planned" })
  status!: SessionStatus;

  @Column({ type: "varchar", nullable: true })
  activityId!: string | null;
}

/** Journal des modifications du programme (D27) : quoi, pourquoi, et quelle exécution des agents l'a décidé. */
@Entity("plan_changes")
export class PlanChange {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "integer", nullable: true })
  fromVersion!: number | null;

  @Column({ type: "integer" })
  toVersion!: number;

  @Column({ type: "text" })
  reason!: string;

  /** Résultat de la règle D38. */
  @Column({ type: "text" })
  classification!: "minor" | "major";

  @Column({ type: "simple-json" })
  changes!: PlanChangeOp[];

  /** Détail de la règle D38 : volumes par semaine, séances touchées, séances clés supprimées. */
  @Column({ type: "simple-json" })
  details!: object;

  /** true si le changement était important et a été validé par le coureur (D34). */
  @Column({ type: "boolean", default: false })
  approvedByUser!: boolean;

  @Column({ type: "varchar", nullable: true })
  agentRunId!: string | null;

  @CreateDateColumn({ type: "datetime" })
  createdAt!: Date;
}
