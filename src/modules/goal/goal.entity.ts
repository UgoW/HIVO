import { Column, Entity, PrimaryColumn, UpdateDateColumn } from "typeorm";

/** Objectif : une course précise (D24). Une seule ligne, id = 1. */
@Entity("goal")
export class Goal {
  @PrimaryColumn({ type: "integer" })
  id!: number;

  @Column({ type: "text" })
  name!: string;

  /** Jour de la course, "YYYY-MM-DD", dans le fuseau du coureur. */
  @Column({ type: "text" })
  raceDay!: string;

  @Column({ type: "real" })
  distanceM!: number;

  @Column({ type: "integer", nullable: true })
  targetTimeSec!: number | null;

  @UpdateDateColumn({ type: "datetime" })
  updatedAt!: Date;
}

export const GOAL_ID = 1;
