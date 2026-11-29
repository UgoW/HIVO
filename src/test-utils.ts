import { pino } from "pino";
import { createApp } from "./app.js";
import { createContainer, type ContainerDeps } from "./container.js";
import { FakeEmbeddings } from "./modules/knowledge/embeddings.js";
import { loadConfig, type Config } from "./shared/config/env.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ImportLimits } from "./modules/imports/upload.js";
import { createDataSource } from "./shared/db/data-source.js";

export function baseTestEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "test",
    LOG_LEVEL: "silent",
    DATABASE_PATH: ":memory:",
    CHECKPOINT_DB_PATH: ":memory:",
    ATHLETE_TZ: "Europe/Paris",
    ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  };
}

/**
 * Application complète sur une base SQLite en mémoire. Le planificateur et le moteur de tâches ne sont pas démarrés :
 * les tests appellent `container.runner.drain()` ou `container.scheduler.catchUp()` eux-mêmes.
 */
export async function createTestApp(
  overrides: NodeJS.ProcessEnv = {},
  opts: { importLimits?: ImportLimits; now?: () => Date; modelFor?: ContainerDeps["modelFor"]; embeddings?: ContainerDeps["embeddings"] } = {},
) {
  const rawDir = mkdtempSync(join(tmpdir(), "evo-test-raw-"));
  const config: Config = loadConfig({ ...baseTestEnv(), RAW_STORAGE_DIR: rawDir, ...overrides });
  const dataSource = createDataSource(config.DATABASE_PATH);
  await dataSource.initialize();
  const logger = pino({ level: "silent" });
  // Embeddings factices par défaut : aucun téléchargement de modèle pendant les tests.
  const container = createContainer({ config, logger, dataSource, embeddings: new FakeEmbeddings(), ...opts });
  const app = createApp({ config, logger, dataSource, container, ...(opts.now && { now: opts.now }) });
  const close = async () => {
    await dataSource.destroy();
    rmSync(rawDir, { recursive: true, force: true });
  };
  return { app, config, dataSource, container, close };
}
