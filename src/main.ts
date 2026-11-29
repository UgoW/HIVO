import { createApp } from "./app.js";
import { createContainer } from "./container.js";
import { loadConfig } from "./shared/config/env.js";
import { createDataSource } from "./shared/db/data-source.js";
import { createLogger } from "./shared/logger.js";

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }

  const logger = createLogger(config);
  const dataSource = createDataSource(config.DATABASE_PATH);
  await dataSource.initialize(); // applique aussi les migrations en attente
  logger.info({ database: config.DATABASE_PATH }, "base de données prête");

  const container = createContainer({ config, logger, dataSource });
  const app = createApp({ config, logger, dataSource, container });
  // Sans authentification, le serveur ne doit pas être joignable depuis le réseau : localhost seulement (accès par tunnel SSH).
  const server = app.listen(config.PORT, "127.0.0.1", () => logger.info({ port: config.PORT, host: "127.0.0.1" }, "API démarrée"));

  // Tâches de fond (D41, D43) : reprise des tâches interrompues, rattrapage, planification, puis moteur.
  const requeued = await container.queue.requeueInterrupted();
  if (requeued) logger.warn({ requeued }, "tâches interrompues remises en file");
  if (config.SCHEDULER_ENABLED) await container.scheduler.start();
  else logger.warn("planification automatique désactivée (SCHEDULER_ENABLED=false)");
  container.runner.start();

  const shutdown = (signal: string) => {
    logger.info({ signal }, "arrêt en cours");
    server.close(async () => {
      await container.scheduler.stop();
      await container.runner.stop(); // laisse finir la tâche en cours
      await dataSource.destroy();
      process.exit(0);
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("Échec du démarrage :", err);
  process.exit(1);
});
