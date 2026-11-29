import { MigrationInterface, QueryRunner } from "typeorm";

export class InitActivitiesImports1795905772463 implements MigrationInterface {
    name = 'InitActivitiesImports1795905772463'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "activities" ("id" varchar PRIMARY KEY NOT NULL, "source" text NOT NULL, "externalId" text, "sport" text NOT NULL, "subSport" text, "startTime" datetime NOT NULL, "durationSec" real NOT NULL, "elapsedSec" real, "distanceM" real, "avgHr" integer, "maxHr" integer, "avgSpeedMps" real, "maxSpeedMps" real, "elevationGainM" real, "elevationLossM" real, "avgCadenceSpm" real, "calories" integer, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), CONSTRAINT "uq_activity_source_external" UNIQUE ("source", "externalId"))`);
        await queryRunner.query(`CREATE INDEX "IDX_c2c07e1505a6a5645289060215" ON "activities" ("startTime") `);
        await queryRunner.query(`CREATE TABLE "activity_streams" ("activityId" varchar PRIMARY KEY NOT NULL, "data" text NOT NULL)`);
        await queryRunner.query(`CREATE TABLE "raw_imports" ("id" varchar PRIMARY KEY NOT NULL, "source" text NOT NULL, "kind" text NOT NULL, "originalName" text, "sha256" text NOT NULL, "storagePath" text, "payload" text, "status" text NOT NULL, "error" text, "activityId" varchar, "receivedAt" datetime NOT NULL DEFAULT (datetime('now')))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_a4cf40ed2e43f9da028bb6c545" ON "raw_imports" ("sha256") `);
        await queryRunner.query(`CREATE TABLE "temporary_activity_streams" ("activityId" varchar PRIMARY KEY NOT NULL, "data" text NOT NULL, CONSTRAINT "FK_faae2196853eaa9e96fb76cd943" FOREIGN KEY ("activityId") REFERENCES "activities" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`);
        await queryRunner.query(`INSERT INTO "temporary_activity_streams"("activityId", "data") SELECT "activityId", "data" FROM "activity_streams"`);
        await queryRunner.query(`DROP TABLE "activity_streams"`);
        await queryRunner.query(`ALTER TABLE "temporary_activity_streams" RENAME TO "activity_streams"`);
        await queryRunner.query(`DROP INDEX "IDX_a4cf40ed2e43f9da028bb6c545"`);
        await queryRunner.query(`CREATE TABLE "temporary_raw_imports" ("id" varchar PRIMARY KEY NOT NULL, "source" text NOT NULL, "kind" text NOT NULL, "originalName" text, "sha256" text NOT NULL, "storagePath" text, "payload" text, "status" text NOT NULL, "error" text, "activityId" varchar, "receivedAt" datetime NOT NULL DEFAULT (datetime('now')), CONSTRAINT "FK_66630cbec9d85409dcc839878eb" FOREIGN KEY ("activityId") REFERENCES "activities" ("id") ON DELETE SET NULL ON UPDATE NO ACTION)`);
        await queryRunner.query(`INSERT INTO "temporary_raw_imports"("id", "source", "kind", "originalName", "sha256", "storagePath", "payload", "status", "error", "activityId", "receivedAt") SELECT "id", "source", "kind", "originalName", "sha256", "storagePath", "payload", "status", "error", "activityId", "receivedAt" FROM "raw_imports"`);
        await queryRunner.query(`DROP TABLE "raw_imports"`);
        await queryRunner.query(`ALTER TABLE "temporary_raw_imports" RENAME TO "raw_imports"`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_a4cf40ed2e43f9da028bb6c545" ON "raw_imports" ("sha256") `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "IDX_a4cf40ed2e43f9da028bb6c545"`);
        await queryRunner.query(`ALTER TABLE "raw_imports" RENAME TO "temporary_raw_imports"`);
        await queryRunner.query(`CREATE TABLE "raw_imports" ("id" varchar PRIMARY KEY NOT NULL, "source" text NOT NULL, "kind" text NOT NULL, "originalName" text, "sha256" text NOT NULL, "storagePath" text, "payload" text, "status" text NOT NULL, "error" text, "activityId" varchar, "receivedAt" datetime NOT NULL DEFAULT (datetime('now')))`);
        await queryRunner.query(`INSERT INTO "raw_imports"("id", "source", "kind", "originalName", "sha256", "storagePath", "payload", "status", "error", "activityId", "receivedAt") SELECT "id", "source", "kind", "originalName", "sha256", "storagePath", "payload", "status", "error", "activityId", "receivedAt" FROM "temporary_raw_imports"`);
        await queryRunner.query(`DROP TABLE "temporary_raw_imports"`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_a4cf40ed2e43f9da028bb6c545" ON "raw_imports" ("sha256") `);
        await queryRunner.query(`ALTER TABLE "activity_streams" RENAME TO "temporary_activity_streams"`);
        await queryRunner.query(`CREATE TABLE "activity_streams" ("activityId" varchar PRIMARY KEY NOT NULL, "data" text NOT NULL)`);
        await queryRunner.query(`INSERT INTO "activity_streams"("activityId", "data") SELECT "activityId", "data" FROM "temporary_activity_streams"`);
        await queryRunner.query(`DROP TABLE "temporary_activity_streams"`);
        await queryRunner.query(`DROP INDEX "IDX_a4cf40ed2e43f9da028bb6c545"`);
        await queryRunner.query(`DROP TABLE "raw_imports"`);
        await queryRunner.query(`DROP TABLE "activity_streams"`);
        await queryRunner.query(`DROP INDEX "IDX_c2c07e1505a6a5645289060215"`);
        await queryRunner.query(`DROP TABLE "activities"`);
    }

}
