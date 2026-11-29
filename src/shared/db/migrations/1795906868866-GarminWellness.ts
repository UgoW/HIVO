import { MigrationInterface, QueryRunner } from "typeorm";

export class GarminWellness1795906868866 implements MigrationInterface {
    name = 'GarminWellness1795906868866'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "garmin_connection" ("id" integer PRIMARY KEY NOT NULL, "apiKeyEncrypted" text NOT NULL, "lastImportAt" datetime, "updatedAt" datetime NOT NULL DEFAULT (datetime('now')))`);
        await queryRunner.query(`CREATE TABLE "daily_wellness" ("day" text PRIMARY KEY NOT NULL, "restingHr" integer, "stressAvg" real, "bodyBatteryMax" integer, "sleepSeconds" integer, "sleepScore" integer, "hrvMs" real, "weightKg" real, "updatedAt" datetime NOT NULL DEFAULT (datetime('now')))`);
        await queryRunner.query(`DROP INDEX "IDX_c2c07e1505a6a5645289060215"`);
        await queryRunner.query(`CREATE TABLE "temporary_activities" ("id" varchar PRIMARY KEY NOT NULL, "source" text NOT NULL, "externalId" text, "sport" text NOT NULL, "subSport" text, "startTime" datetime NOT NULL, "durationSec" real NOT NULL, "elapsedSec" real, "distanceM" real, "avgHr" integer, "maxHr" integer, "avgSpeedMps" real, "maxSpeedMps" real, "elevationGainM" real, "elevationLossM" real, "avgCadenceSpm" real, "calories" integer, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), "name" text, "garminTrainingLoad" real, "vo2Max" real, CONSTRAINT "uq_activity_source_external" UNIQUE ("source", "externalId"))`);
        await queryRunner.query(`INSERT INTO "temporary_activities"("id", "source", "externalId", "sport", "subSport", "startTime", "durationSec", "elapsedSec", "distanceM", "avgHr", "maxHr", "avgSpeedMps", "maxSpeedMps", "elevationGainM", "elevationLossM", "avgCadenceSpm", "calories", "createdAt") SELECT "id", "source", "externalId", "sport", "subSport", "startTime", "durationSec", "elapsedSec", "distanceM", "avgHr", "maxHr", "avgSpeedMps", "maxSpeedMps", "elevationGainM", "elevationLossM", "avgCadenceSpm", "calories", "createdAt" FROM "activities"`);
        await queryRunner.query(`DROP TABLE "activities"`);
        await queryRunner.query(`ALTER TABLE "temporary_activities" RENAME TO "activities"`);
        await queryRunner.query(`CREATE INDEX "IDX_c2c07e1505a6a5645289060215" ON "activities" ("startTime") `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "IDX_c2c07e1505a6a5645289060215"`);
        await queryRunner.query(`ALTER TABLE "activities" RENAME TO "temporary_activities"`);
        await queryRunner.query(`CREATE TABLE "activities" ("id" varchar PRIMARY KEY NOT NULL, "source" text NOT NULL, "externalId" text, "sport" text NOT NULL, "subSport" text, "startTime" datetime NOT NULL, "durationSec" real NOT NULL, "elapsedSec" real, "distanceM" real, "avgHr" integer, "maxHr" integer, "avgSpeedMps" real, "maxSpeedMps" real, "elevationGainM" real, "elevationLossM" real, "avgCadenceSpm" real, "calories" integer, "createdAt" datetime NOT NULL DEFAULT (datetime('now')), CONSTRAINT "uq_activity_source_external" UNIQUE ("source", "externalId"))`);
        await queryRunner.query(`INSERT INTO "activities"("id", "source", "externalId", "sport", "subSport", "startTime", "durationSec", "elapsedSec", "distanceM", "avgHr", "maxHr", "avgSpeedMps", "maxSpeedMps", "elevationGainM", "elevationLossM", "avgCadenceSpm", "calories", "createdAt") SELECT "id", "source", "externalId", "sport", "subSport", "startTime", "durationSec", "elapsedSec", "distanceM", "avgHr", "maxHr", "avgSpeedMps", "maxSpeedMps", "elevationGainM", "elevationLossM", "avgCadenceSpm", "calories", "createdAt" FROM "temporary_activities"`);
        await queryRunner.query(`DROP TABLE "temporary_activities"`);
        await queryRunner.query(`CREATE INDEX "IDX_c2c07e1505a6a5645289060215" ON "activities" ("startTime") `);
        await queryRunner.query(`DROP TABLE "daily_wellness"`);
        await queryRunner.query(`DROP TABLE "garmin_connection"`);
    }

}
