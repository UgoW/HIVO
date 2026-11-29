import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  OneToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  Unique,
  type Relation,
} from "typeorm";

export type ActivitySource = "fit" | "garmin";

/** Résumé normalisé d'une activité, quelle que soit sa source (import FIT ou API Garmin). */
@Entity("activities")
@Unique("uq_activity_source_external", ["source", "externalId"])
export class Activity {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "text" })
  source!: ActivitySource;

  /** Identifiant chez la source (FIT : identifiant du fichier ; Garmin : identifiant d'activité). */
  @Column({ type: "text", nullable: true })
  externalId!: string | null;

  @Column({ type: "text", nullable: true })
  name!: string | null;

  @Column({ type: "text" })
  sport!: string;

  @Column({ type: "text", nullable: true })
  subSport!: string | null;

  /** Instant de départ, en UTC. */
  @Index()
  @Column({ type: "datetime" })
  startTime!: Date;

  /** Temps de mouvement (chrono), en secondes. */
  @Column({ type: "real" })
  durationSec!: number;

  /** Temps total, pauses comprises, en secondes. */
  @Column({ type: "real", nullable: true })
  elapsedSec!: number | null;

  @Column({ type: "real", nullable: true })
  distanceM!: number | null;

  @Column({ type: "integer", nullable: true })
  avgHr!: number | null;

  @Column({ type: "integer", nullable: true })
  maxHr!: number | null;

  @Column({ type: "real", nullable: true })
  avgSpeedMps!: number | null;

  @Column({ type: "real", nullable: true })
  maxSpeedMps!: number | null;

  @Column({ type: "real", nullable: true })
  elevationGainM!: number | null;

  @Column({ type: "real", nullable: true })
  elevationLossM!: number | null;

  /** Cadence moyenne en pas par minute (les deux pieds). */
  @Column({ type: "real", nullable: true })
  avgCadenceSpm!: number | null;

  @Column({ type: "integer", nullable: true })
  calories!: number | null;

  /** Charge d'entraînement calculée par Garmin (activités Garmin uniquement), conservée à titre indicatif. */
  @Column({ type: "real", nullable: true })
  garminTrainingLoad!: number | null;

  /** VO2max estimée par Garmin à l'issue de l'activité. */
  @Column({ type: "real", nullable: true })
  vo2Max!: number | null;

  @CreateDateColumn({ type: "datetime" })
  createdAt!: Date;

  @OneToOne(() => ActivityStream, (s) => s.activity)
  // Relation<> évite une référence circulaire à l'exécution en ESM (métadonnées de type des décorateurs).
  stream?: Relation<ActivityStream>;
}

/** Séries seconde par seconde d'une activité (D26 : un bloc JSON par activité). */
export interface StreamData {
  /** Secondes écoulées depuis le départ. Les autres séries sont alignées sur cet index. */
  t: number[];
  hr: (number | null)[];
  speedMps: (number | null)[];
  distanceM: (number | null)[];
  altitudeM: (number | null)[];
  cadenceSpm: (number | null)[];
}

@Entity("activity_streams")
export class ActivityStream {
  @PrimaryColumn({ type: "varchar" })
  activityId!: string;

  @OneToOne(() => Activity, (a) => a.stream, { onDelete: "CASCADE" })
  @JoinColumn({ name: "activityId" })
  activity?: Relation<Activity>;

  @Column({ type: "simple-json" })
  data!: StreamData;
}
