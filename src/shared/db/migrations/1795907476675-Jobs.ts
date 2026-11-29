import { MigrationInterface, QueryRunner } from "typeorm";

export class Jobs1795907476675 implements MigrationInterface {
    name = 'Jobs1795907476675'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "jobs" ("id" varchar PRIMARY KEY NOT NULL, "type" text NOT NULL, "status" text NOT NULL, "payload" text NOT NULL, "result" text, "error" text, "attempts" integer NOT NULL DEFAULT (0), "maxAttempts" integer NOT NULL DEFAULT (3), "runAfter" datetime NOT NULL, "scheduledFor" datetime, "startedAt" datetime, "finishedAt" datetime, "createdAt" datetime NOT NULL DEFAULT (datetime('now')))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "uq_jobs_occurrence" ON "jobs" ("type", "scheduledFor") `);
        await queryRunner.query(`CREATE INDEX "idx_jobs_pick" ON "jobs" ("status", "runAfter") `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "idx_jobs_pick"`);
        await queryRunner.query(`DROP INDEX "uq_jobs_occurrence"`);
        await queryRunner.query(`DROP TABLE "jobs"`);
    }

}
