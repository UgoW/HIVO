import { MigrationInterface, QueryRunner } from "typeorm";

export class AgentRuns1795908785650 implements MigrationInterface {
    name = 'AgentRuns1795908785650'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "agent_runs" ("id" varchar PRIMARY KEY NOT NULL, "jobId" varchar, "triggers" text NOT NULL, "activityIds" text NOT NULL, "status" text NOT NULL, "outcome" text, "decision" text, "pending" text, "resultVersion" integer, "error" text, "usage" text, "finishedAt" datetime, "createdAt" datetime NOT NULL DEFAULT (datetime('now')))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_ceff1a0fd2dd96f8bc3b6f3fd6" ON "agent_runs" ("jobId") `);
        await queryRunner.query(`CREATE TABLE "agent_contributions" ("id" varchar PRIMARY KEY NOT NULL, "runId" varchar NOT NULL, "agent" text NOT NULL, "round" integer NOT NULL, "output" text NOT NULL, "toolCalls" text NOT NULL, "usage" text NOT NULL, "durationMs" integer NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')))`);
        await queryRunner.query(`CREATE INDEX "IDX_5c0f213b7acefea8051c8baf88" ON "agent_contributions" ("runId") `);
        await queryRunner.query(`DROP INDEX "IDX_5c0f213b7acefea8051c8baf88"`);
        await queryRunner.query(`CREATE TABLE "temporary_agent_contributions" ("id" varchar PRIMARY KEY NOT NULL, "runId" varchar NOT NULL, "agent" text NOT NULL, "round" integer NOT NULL, "output" text NOT NULL, "toolCalls" text NOT NULL, "usage" text NOT NULL, "durationMs" integer NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), CONSTRAINT "FK_5c0f213b7acefea8051c8baf885" FOREIGN KEY ("runId") REFERENCES "agent_runs" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`);
        await queryRunner.query(`INSERT INTO "temporary_agent_contributions"("id", "runId", "agent", "round", "output", "toolCalls", "usage", "durationMs", "createdAt") SELECT "id", "runId", "agent", "round", "output", "toolCalls", "usage", "durationMs", "createdAt" FROM "agent_contributions"`);
        await queryRunner.query(`DROP TABLE "agent_contributions"`);
        await queryRunner.query(`ALTER TABLE "temporary_agent_contributions" RENAME TO "agent_contributions"`);
        await queryRunner.query(`CREATE INDEX "IDX_5c0f213b7acefea8051c8baf88" ON "agent_contributions" ("runId") `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "IDX_5c0f213b7acefea8051c8baf88"`);
        await queryRunner.query(`ALTER TABLE "agent_contributions" RENAME TO "temporary_agent_contributions"`);
        await queryRunner.query(`CREATE TABLE "agent_contributions" ("id" varchar PRIMARY KEY NOT NULL, "runId" varchar NOT NULL, "agent" text NOT NULL, "round" integer NOT NULL, "output" text NOT NULL, "toolCalls" text NOT NULL, "usage" text NOT NULL, "durationMs" integer NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')))`);
        await queryRunner.query(`INSERT INTO "agent_contributions"("id", "runId", "agent", "round", "output", "toolCalls", "usage", "durationMs", "createdAt") SELECT "id", "runId", "agent", "round", "output", "toolCalls", "usage", "durationMs", "createdAt" FROM "temporary_agent_contributions"`);
        await queryRunner.query(`DROP TABLE "temporary_agent_contributions"`);
        await queryRunner.query(`CREATE INDEX "IDX_5c0f213b7acefea8051c8baf88" ON "agent_contributions" ("runId") `);
        await queryRunner.query(`DROP INDEX "IDX_5c0f213b7acefea8051c8baf88"`);
        await queryRunner.query(`DROP TABLE "agent_contributions"`);
        await queryRunner.query(`DROP INDEX "IDX_ceff1a0fd2dd96f8bc3b6f3fd6"`);
        await queryRunner.query(`DROP TABLE "agent_runs"`);
    }

}
