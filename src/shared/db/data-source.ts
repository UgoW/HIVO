import "reflect-metadata";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DataSource } from "typeorm";
import { entities } from "./entities.js";
import { migrations } from "./migrations/index.js";

/**
 * Crée la connexion SQLite (non initialisée).
 * Entités et migrations sont listées explicitement : pas de glob, donc le même code marche
 * avec tsx (sources .ts) et après compilation (dist/*.js).
 */
export function createDataSource(databasePath: string): DataSource {
  if (databasePath !== ":memory:") mkdirSync(dirname(databasePath), { recursive: true });

  const dataSource = new DataSource({
    type: "better-sqlite3",
    database: databasePath,
    enableWAL: true,
    prepareDatabase: (db: { pragma: (sql: string) => unknown }) => {
      db.pragma("foreign_keys = ON");
    },
    entities,
    migrations,
    migrationsRun: true,
    synchronize: false,
    logging: false,
  });
  return serializeTransactions(dataSource);
}

/**
 * Avec better-sqlite3, TypeORM partage **une seule connexion et un seul QueryRunner** pour toute l'application.
 * Deux transactions lancées en même temps (un import FIT pendant une synchro planifiée) s'imbriqueraient alors l'une
 * dans l'autre : validées ou annulées ensemble. On les exécute donc l'une après l'autre.
 *
 * Règles qui en découlent :
 * - toute écriture passe par `dataSource.transaction(...)` (une écriture isolée rejoindrait la transaction en cours d'un autre traitement) ;
 * - ne jamais appeler `dataSource.transaction` à l'intérieur d'une transaction (blocage) : utiliser le `manager` reçu.
 */
export function serializeTransactions(dataSource: DataSource): DataSource {
  const original = dataSource.transaction.bind(dataSource) as (...args: unknown[]) => Promise<unknown>;
  let tail: Promise<unknown> = Promise.resolve();
  dataSource.transaction = ((...args: unknown[]) => {
    const run = tail.then(() => original(...args));
    tail = run.catch(() => undefined);
    return run;
  }) as DataSource["transaction"];
  return dataSource;
}
