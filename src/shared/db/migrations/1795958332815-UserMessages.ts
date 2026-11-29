import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * D90 : demandes libres du coureur. Écrite à la main plutôt que générée : la version générée reconstruit la table agent_runs
 * (DROP TABLE), ce qui risquerait d'effacer agent_contributions par la clé étrangère ON DELETE CASCADE. Une colonne nullable
 * s'ajoute sans reconstruire la table.
 */
export class UserMessages1795958332815 implements MigrationInterface {
  name = "UserMessages1795958332815";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "agent_runs" ADD COLUMN "userMessages" text`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "agent_runs" DROP COLUMN "userMessages"`);
  }
}
