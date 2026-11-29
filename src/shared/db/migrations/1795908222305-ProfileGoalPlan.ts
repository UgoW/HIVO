import { MigrationInterface, QueryRunner } from "typeorm";

export class ProfileGoalPlan1795908222305 implements MigrationInterface {
    name = 'ProfileGoalPlan1795908222305'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "athlete_profile" ("id" integer PRIMARY KEY NOT NULL, "sex" text, "maxHr" integer, "restingHr" integer, "vo2Max" real, "updatedAt" datetime NOT NULL DEFAULT (datetime('now')))`);
        await queryRunner.query(`CREATE TABLE "goal" ("id" integer PRIMARY KEY NOT NULL, "name" text NOT NULL, "raceDay" text NOT NULL, "distanceM" real NOT NULL, "targetTimeSec" integer, "updatedAt" datetime NOT NULL DEFAULT (datetime('now')))`);
        await queryRunner.query(`CREATE TABLE "training_plans" ("id" varchar PRIMARY KEY NOT NULL, "version" integer NOT NULL, "summary" text, "agentRunId" varchar, "createdAt" datetime NOT NULL DEFAULT (datetime('now')))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_0a3d9f63e752d1993b363c2093" ON "training_plans" ("version") `);
        await queryRunner.query(`CREATE TABLE "planned_sessions" ("id" varchar PRIMARY KEY NOT NULL, "planId" varchar NOT NULL, "ref" varchar NOT NULL, "day" text NOT NULL, "type" text NOT NULL, "title" text NOT NULL, "durationMin" real, "distanceKm" real, "targetZone" integer, "paceMinSecPerKm" integer, "paceMaxSecPerKm" integer, "instructions" text, "status" text NOT NULL DEFAULT ('planned'), "activityId" varchar)`);
        await queryRunner.query(`CREATE INDEX "idx_sessions_plan_day" ON "planned_sessions" ("planId", "day") `);
        await queryRunner.query(`CREATE TABLE "plan_changes" ("id" varchar PRIMARY KEY NOT NULL, "fromVersion" integer, "toVersion" integer NOT NULL, "reason" text NOT NULL, "classification" text NOT NULL, "changes" text NOT NULL, "details" text NOT NULL, "approvedByUser" boolean NOT NULL DEFAULT (0), "agentRunId" varchar, "createdAt" datetime NOT NULL DEFAULT (datetime('now')))`);
        await queryRunner.query(`DROP INDEX "idx_sessions_plan_day"`);
        await queryRunner.query(`CREATE TABLE "temporary_planned_sessions" ("id" varchar PRIMARY KEY NOT NULL, "planId" varchar NOT NULL, "ref" varchar NOT NULL, "day" text NOT NULL, "type" text NOT NULL, "title" text NOT NULL, "durationMin" real, "distanceKm" real, "targetZone" integer, "paceMinSecPerKm" integer, "paceMaxSecPerKm" integer, "instructions" text, "status" text NOT NULL DEFAULT ('planned'), "activityId" varchar, CONSTRAINT "FK_205c728d8402c1d991f0192a11b" FOREIGN KEY ("planId") REFERENCES "training_plans" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`);
        await queryRunner.query(`INSERT INTO "temporary_planned_sessions"("id", "planId", "ref", "day", "type", "title", "durationMin", "distanceKm", "targetZone", "paceMinSecPerKm", "paceMaxSecPerKm", "instructions", "status", "activityId") SELECT "id", "planId", "ref", "day", "type", "title", "durationMin", "distanceKm", "targetZone", "paceMinSecPerKm", "paceMaxSecPerKm", "instructions", "status", "activityId" FROM "planned_sessions"`);
        await queryRunner.query(`DROP TABLE "planned_sessions"`);
        await queryRunner.query(`ALTER TABLE "temporary_planned_sessions" RENAME TO "planned_sessions"`);
        await queryRunner.query(`CREATE INDEX "idx_sessions_plan_day" ON "planned_sessions" ("planId", "day") `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "idx_sessions_plan_day"`);
        await queryRunner.query(`ALTER TABLE "planned_sessions" RENAME TO "temporary_planned_sessions"`);
        await queryRunner.query(`CREATE TABLE "planned_sessions" ("id" varchar PRIMARY KEY NOT NULL, "planId" varchar NOT NULL, "ref" varchar NOT NULL, "day" text NOT NULL, "type" text NOT NULL, "title" text NOT NULL, "durationMin" real, "distanceKm" real, "targetZone" integer, "paceMinSecPerKm" integer, "paceMaxSecPerKm" integer, "instructions" text, "status" text NOT NULL DEFAULT ('planned'), "activityId" varchar)`);
        await queryRunner.query(`INSERT INTO "planned_sessions"("id", "planId", "ref", "day", "type", "title", "durationMin", "distanceKm", "targetZone", "paceMinSecPerKm", "paceMaxSecPerKm", "instructions", "status", "activityId") SELECT "id", "planId", "ref", "day", "type", "title", "durationMin", "distanceKm", "targetZone", "paceMinSecPerKm", "paceMaxSecPerKm", "instructions", "status", "activityId" FROM "temporary_planned_sessions"`);
        await queryRunner.query(`DROP TABLE "temporary_planned_sessions"`);
        await queryRunner.query(`CREATE INDEX "idx_sessions_plan_day" ON "planned_sessions" ("planId", "day") `);
        await queryRunner.query(`DROP TABLE "plan_changes"`);
        await queryRunner.query(`DROP INDEX "idx_sessions_plan_day"`);
        await queryRunner.query(`DROP TABLE "planned_sessions"`);
        await queryRunner.query(`DROP INDEX "IDX_0a3d9f63e752d1993b363c2093"`);
        await queryRunner.query(`DROP TABLE "training_plans"`);
        await queryRunner.query(`DROP TABLE "goal"`);
        await queryRunner.query(`DROP TABLE "athlete_profile"`);
    }

}
