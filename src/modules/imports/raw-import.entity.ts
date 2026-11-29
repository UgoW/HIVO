import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, type Relation } from "typeorm";
import { Activity, type ActivitySource } from "../activities/activity.entity.js";

export type RawImportStatus = "processed" | "duplicate" | "failed";
/** activity_file : fichier FIT ; garmin_activity : une activité de l'API ; garmin_daily : une réponse de données quotidiennes. */
export type RawImportKind = "activity_file" | "garmin_activity" | "garmin_daily";

/**
 * Donnée brute reçue (D23) : un fichier FIT importé ou, plus tard, une réponse de l'API Garmin.
 * Conservée en plus des données normalisées, pour pouvoir tout recalculer sans resynchroniser.
 */
@Entity("raw_imports")
export class RawImport {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "text" })
  source!: ActivitySource;

  @Column({ type: "text" })
  kind!: RawImportKind;

  @Column({ type: "text", nullable: true })
  originalName!: string | null;

  /** Empreinte SHA-256 du contenu : un fichier identique n'est jamais importé deux fois. */
  @Index({ unique: true })
  @Column({ type: "text" })
  sha256!: string;

  /** Chemin du fichier brut sur disque (fichiers FIT). */
  @Column({ type: "text", nullable: true })
  storagePath!: string | null;

  /** Contenu brut JSON (réponses de l'API Garmin). */
  @Column({ type: "text", nullable: true })
  payload!: string | null;

  @Column({ type: "text" })
  status!: RawImportStatus;

  @Column({ type: "text", nullable: true })
  error!: string | null;

  @Column({ type: "varchar", nullable: true })
  activityId!: string | null;

  @ManyToOne(() => Activity, { nullable: true, onDelete: "SET NULL" })
  @JoinColumn({ name: "activityId" })
  activity?: Relation<Activity> | null;

  @CreateDateColumn({ type: "datetime" })
  receivedAt!: Date;
}
