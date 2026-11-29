import { MigrationInterface, QueryRunner } from "typeorm";

export class Knowledge1795949859996 implements MigrationInterface {
    name = 'Knowledge1795949859996'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "knowledge_documents" ("id" varchar PRIMARY KEY NOT NULL, "title" text NOT NULL, "authors" text, "year" integer, "reference" text, "fileName" text NOT NULL, "sha256" text NOT NULL, "pageCount" integer NOT NULL, "chunkCount" integer NOT NULL, "createdAt" datetime NOT NULL DEFAULT (datetime('now')))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_694c2edf462aa84423bd32dc2d" ON "knowledge_documents" ("sha256") `);
        await queryRunner.query(`CREATE TABLE "knowledge_chunks" ("id" varchar PRIMARY KEY NOT NULL, "documentId" varchar NOT NULL, "page" integer NOT NULL, "text" text NOT NULL, "embedding" blob NOT NULL, "model" text NOT NULL)`);
        await queryRunner.query(`CREATE INDEX "IDX_25808cd05336ffe2df9ce8ac83" ON "knowledge_chunks" ("documentId") `);
        await queryRunner.query(`DROP INDEX "IDX_25808cd05336ffe2df9ce8ac83"`);
        await queryRunner.query(`CREATE TABLE "temporary_knowledge_chunks" ("id" varchar PRIMARY KEY NOT NULL, "documentId" varchar NOT NULL, "page" integer NOT NULL, "text" text NOT NULL, "embedding" blob NOT NULL, "model" text NOT NULL, CONSTRAINT "FK_25808cd05336ffe2df9ce8ac832" FOREIGN KEY ("documentId") REFERENCES "knowledge_documents" ("id") ON DELETE CASCADE ON UPDATE NO ACTION)`);
        await queryRunner.query(`INSERT INTO "temporary_knowledge_chunks"("id", "documentId", "page", "text", "embedding", "model") SELECT "id", "documentId", "page", "text", "embedding", "model" FROM "knowledge_chunks"`);
        await queryRunner.query(`DROP TABLE "knowledge_chunks"`);
        await queryRunner.query(`ALTER TABLE "temporary_knowledge_chunks" RENAME TO "knowledge_chunks"`);
        await queryRunner.query(`CREATE INDEX "IDX_25808cd05336ffe2df9ce8ac83" ON "knowledge_chunks" ("documentId") `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "IDX_25808cd05336ffe2df9ce8ac83"`);
        await queryRunner.query(`ALTER TABLE "knowledge_chunks" RENAME TO "temporary_knowledge_chunks"`);
        await queryRunner.query(`CREATE TABLE "knowledge_chunks" ("id" varchar PRIMARY KEY NOT NULL, "documentId" varchar NOT NULL, "page" integer NOT NULL, "text" text NOT NULL, "embedding" blob NOT NULL, "model" text NOT NULL)`);
        await queryRunner.query(`INSERT INTO "knowledge_chunks"("id", "documentId", "page", "text", "embedding", "model") SELECT "id", "documentId", "page", "text", "embedding", "model" FROM "temporary_knowledge_chunks"`);
        await queryRunner.query(`DROP TABLE "temporary_knowledge_chunks"`);
        await queryRunner.query(`CREATE INDEX "IDX_25808cd05336ffe2df9ce8ac83" ON "knowledge_chunks" ("documentId") `);
        await queryRunner.query(`DROP INDEX "IDX_25808cd05336ffe2df9ce8ac83"`);
        await queryRunner.query(`DROP TABLE "knowledge_chunks"`);
        await queryRunner.query(`DROP INDEX "IDX_694c2edf462aa84423bd32dc2d"`);
        await queryRunner.query(`DROP TABLE "knowledge_documents"`);
    }

}
