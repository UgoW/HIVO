import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from "typeorm";

export const BODY_AREAS = ["pied", "cheville", "tibia", "mollet", "tendon_achille", "genou", "cuisse", "ischio", "hanche", "dos", "autre"] as const;
export type BodyArea = (typeof BODY_AREAS)[number];

/** Douleur déclarée par le coureur (D58, retour sur D25). Active tant qu'elle n'est pas déclarée résolue. */
@Entity("pain_reports")
export class PainReport {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  /** Jour de la déclaration, "YYYY-MM-DD" dans le fuseau du coureur. */
  @Column({ type: "text" })
  reportedDay!: string;

  @Column({ type: "text" })
  bodyArea!: BodyArea;

  /** Intensité de 0 à 10 : 1-3 vigilance, 4-6 récupération seulement, 7-10 suspension. */
  @Column({ type: "integer" })
  intensity!: number;

  @Column({ type: "text", nullable: true })
  note!: string | null;

  @Column({ type: "text", nullable: true })
  resolvedDay!: string | null;

  @CreateDateColumn({ type: "datetime" })
  createdAt!: Date;
}
