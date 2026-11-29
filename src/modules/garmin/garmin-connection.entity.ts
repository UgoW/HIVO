import { Column, Entity, PrimaryColumn, UpdateDateColumn } from "typeorm";

/** Connexion Garmin du coureur unique (une seule ligne, id = 1). */
@Entity("garmin_connection")
export class GarminConnection {
  @PrimaryColumn({ type: "integer" })
  id!: number;

  /** Clé d'API personnelle Garmin, chiffrée en AES-256-GCM (jamais stockée en clair). */
  @Column({ type: "text" })
  apiKeyEncrypted!: string;

  @Column({ type: "datetime", nullable: true })
  lastImportAt!: Date | null;

  @UpdateDateColumn({ type: "datetime" })
  updatedAt!: Date;
}

export const GARMIN_CONNECTION_ID = 1;
