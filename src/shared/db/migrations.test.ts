import "reflect-metadata";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DataSource } from "typeorm";
import { afterEach, describe, expect, it } from "vitest";
import { createDataSource } from "./data-source.js";
import { migrations } from "./migrations/index.js";

/**
 * SQLite recrée une table pour la plupart des changements de colonnes (DROP puis RENAME).
 * Avec foreign_keys = ON, un DROP peut déclencher les ON DELETE CASCADE / SET NULL et effacer des données liées.
 * Ce test applique les migrations une à une sur une base remplie et vérifie que rien n'est perdu.
 */
describe("migrations", () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("s'appliquent une à une sans perdre les données liées", async () => {
    dir = mkdtempSync(join(tmpdir(), "evo-mig-"));
    const path = join(dir, "evo.db");
    const open = (upTo: number) =>
      new DataSource({
        type: "better-sqlite3",
        database: path,
        migrations: migrations.slice(0, upTo),
        prepareDatabase: (db: { pragma: (s: string) => unknown }) => {
          db.pragma("foreign_keys = ON");
        },
      });

    // Première migration, puis des données qui dépendent de la table activities.
    const first = open(1);
    await first.initialize();
    await first.runMigrations();
    await first.query(`INSERT INTO activities (id, source, sport, startTime, durationSec) VALUES ('a1', 'fit', 'running', '2026-01-01 08:00:00.000', 3600)`);
    await first.query(`INSERT INTO activity_streams (activityId, data) VALUES ('a1', '{}')`);
    await first.query(`INSERT INTO raw_imports (id, source, kind, sha256, status, activityId) VALUES ('r1', 'fit', 'activity_file', 'x', 'processed', 'a1')`);
    await first.destroy();

    // Toutes les migrations suivantes.
    const all = open(migrations.length);
    await all.initialize();
    await all.runMigrations();
    expect(await all.query(`SELECT activityId FROM activity_streams`)).toEqual([{ activityId: "a1" }]);
    expect(await all.query(`SELECT activityId FROM raw_imports`)).toEqual([{ activityId: "a1" }]);
    expect(await all.query(`PRAGMA foreign_key_check`)).toEqual([]);
    await all.destroy();
  });

  it("le schéma produit par les migrations correspond aux entités", async () => {
    dir = mkdtempSync(join(tmpdir(), "evo-mig-"));
    const ds = createDataSource(join(dir, "evo.db"));
    await ds.initialize(); // applique les migrations
    const pending = await ds.driver.createSchemaBuilder().log();
    expect(pending.upQueries.map((q) => q.query)).toEqual([]);
    await ds.destroy();
  });
});
