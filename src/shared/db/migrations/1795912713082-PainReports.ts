import { MigrationInterface, QueryRunner } from "typeorm";

export class PainReports1795912713082 implements MigrationInterface {
    name = 'PainReports1795912713082'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "pain_reports" ("id" varchar PRIMARY KEY NOT NULL, "reportedDay" text NOT NULL, "bodyArea" text NOT NULL, "intensity" integer NOT NULL, "note" text, "resolvedDay" text, "createdAt" datetime NOT NULL DEFAULT (datetime('now')))`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "pain_reports"`);
    }

}
