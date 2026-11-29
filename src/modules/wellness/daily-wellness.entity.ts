import { Column, Entity, PrimaryColumn, UpdateDateColumn } from "typeorm";

/** Données de santé d'un jour (D16) : une ligne par jour calendaire du coureur. */
@Entity("daily_wellness")
export class DailyWellness {
  /** Jour "YYYY-MM-DD" tel que fourni par Garmin (jour calendaire du coureur). */
  @PrimaryColumn({ type: "text" })
  day!: string;

  @Column({ type: "integer", nullable: true })
  restingHr!: number | null;

  @Column({ type: "real", nullable: true })
  stressAvg!: number | null;

  @Column({ type: "integer", nullable: true })
  bodyBatteryMax!: number | null;

  @Column({ type: "integer", nullable: true })
  sleepSeconds!: number | null;

  @Column({ type: "integer", nullable: true })
  sleepScore!: number | null;

  /** VFC nocturne moyenne, en millisecondes. */
  @Column({ type: "real", nullable: true })
  hrvMs!: number | null;

  @Column({ type: "real", nullable: true })
  weightKg!: number | null;

  @UpdateDateColumn({ type: "datetime" })
  updatedAt!: Date;
}
