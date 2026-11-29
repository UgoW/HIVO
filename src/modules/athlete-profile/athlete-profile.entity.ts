import { Column, Entity, PrimaryColumn, UpdateDateColumn } from "typeorm";
import type { Sex } from "../metrics/trimp.js";

/** Profil du coureur unique (une seule ligne, id = 1). */
@Entity("athlete_profile")
export class AthleteProfile {
  @PrimaryColumn({ type: "integer" })
  id!: number;

  /** Coefficient du TRIMP de Banister (D54). Tant qu'il est vide, la charge est indisponible. */
  @Column({ type: "text", nullable: true })
  sex!: Sex | null;

  @Column({ type: "integer", nullable: true })
  maxHr!: number | null;

  @Column({ type: "integer", nullable: true })
  restingHr!: number | null;

  @Column({ type: "real", nullable: true })
  vo2Max!: number | null;

  @UpdateDateColumn({ type: "datetime" })
  updatedAt!: Date;
}

export const ATHLETE_PROFILE_ID = 1;
