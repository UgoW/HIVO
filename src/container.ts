import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { SqliteSaver } from "@langchain/langgraph-checkpoint-sqlite";
import type { Logger } from "pino";
import type { DataSource } from "typeorm";
import { createChatModel, type AgentName } from "./modules/agents/agents.js";
import { createGarminClient } from "./modules/garmin/garmin-client.js";
import { createGarminService, type GarminService } from "./modules/garmin/garmin-sync.service.js";
import { createImportService } from "./modules/imports/import.service.js";
import { DEFAULT_IMPORT_LIMITS, type ImportLimits } from "./modules/imports/upload.js";
import { createScheduledHandlers } from "./modules/jobs/handlers.js";
import { createJobQueue } from "./modules/jobs/job-queue.js";
import { createJobRunner, type JobRunner } from "./modules/jobs/job-runner.js";
import { createMetricsService } from "./modules/metrics/metrics.service.js";
import { buildRunGraph } from "./modules/orchestration/graph.js";
import { createOrchestrator } from "./modules/orchestration/orchestrator.service.js";
import { createRunEvents } from "./modules/orchestration/run-events.js";
import { createToolRegistry } from "./modules/tools/tool-registry.js";
import { E5Embeddings, type NamedEmbeddings } from "./modules/knowledge/embeddings.js";
import { createKnowledgeService } from "./modules/knowledge/knowledge.service.js";
import { createTrainingPlanService } from "./modules/training-plan/training-plan.service.js";
import { createScheduler } from "./modules/jobs/scheduler.js";
import type { Config } from "./shared/config/env.js";
import { createSecretBox } from "./shared/crypto/secret-box.js";

export interface ContainerDeps {
  config: Config;
  logger: Logger;
  dataSource: DataSource;
  importLimits?: ImportLimits;
  /** Horloge injectable (tests). */
  now?: () => Date;
  /** Modèle de chaque agent ; par défaut le vrai modèle (D2). Les tests fournissent des fakeModel. */
  modelFor?: (agent: AgentName) => BaseChatModel;
  /** Embeddings du RAG ; par défaut le modèle local e5. Les tests fournissent des embeddings factices. */
  embeddings?: NamedEmbeddings;
}

/** Construit tous les services une seule fois, pour l'API comme pour les tâches de fond. */
export function createContainer({ config, logger, dataSource, importLimits = DEFAULT_IMPORT_LIMITS, now, modelFor, embeddings }: ContainerDeps) {
  const importService = createImportService({ dataSource, rawStorageDir: config.RAW_STORAGE_DIR });

  const secretBox = createSecretBox(config.ENCRYPTION_KEY);
  // La clé est relue et déchiffrée à chaque échange de jeton : elle n'est pas gardée en mémoire.
  let garmin: GarminService;
  const garminClient = createGarminClient({ baseUrl: config.GARMIN_API_BASE, getApiKey: () => garmin.getApiKey() });
  garmin = createGarminService({ dataSource, client: garminClient, secretBox, timeZone: config.ATHLETE_TZ, logger, ...(now && { now }) });

  // La file réveille le moteur dès qu'une tâche est ajoutée.
  const metrics = createMetricsService({ dataSource, timeZone: config.ATHLETE_TZ });
  const plans = createTrainingPlanService({ dataSource });
  // Couche d'outils unique (D11) : utilisée par les agents et, au lot 3, par le serveur MCP.
  const knowledge = createKnowledgeService({
    dataSource,
    embeddings: embeddings ?? new E5Embeddings({ model: config.EMBEDDINGS_MODEL, cacheDir: config.EMBEDDINGS_CACHE_DIR }),
  });
  const tools = createToolRegistry({ dataSource, metrics, plans, knowledge, timeZone: config.ATHLETE_TZ, ...(now && { now }) });

  // Orchestration (D36) : sauvegarde de l'état du graphe dans sa propre base SQLite (connexion séparée de TypeORM).
  if (config.CHECKPOINT_DB_PATH !== ":memory:") mkdirSync(dirname(config.CHECKPOINT_DB_PATH), { recursive: true });
  const checkpointer = SqliteSaver.fromConnString(config.CHECKPOINT_DB_PATH);
  const models = new Map<AgentName, BaseChatModel>();
  // Le vrai modèle n'est créé qu'au premier appel : l'API démarre sans clé Anthropic.
  const defaultModelFor = (agent: AgentName) => models.get(agent) ?? models.set(agent, createChatModel(config)).get(agent)!;
  const events = createRunEvents();
  const graph = buildRunGraph({ dataSource, tools, plans, events, checkpointer, modelFor: modelFor ?? defaultModelFor });
  const orchestrator = createOrchestrator({ dataSource, graph, events, logger, timeZone: config.ATHLETE_TZ, ...(now && { now }) });

  // La file réveille le moteur dès qu'une tâche est ajoutée.
  let runner: JobRunner;
  const queue = createJobQueue({ dataSource, ...(now && { now }), onEnqueue: () => runner?.kick() });
  runner = createJobRunner({
    queue,
    handlers: {
      ...createScheduledHandlers({ garmin, queue, ...(now && { now }) }),
      agent_run: (_payload, job) => orchestrator.runForJob(job),
    },
    logger,
  });
  const scheduler = createScheduler({ queue, timeZone: config.ATHLETE_TZ, logger, ...(now && { now }) });

  return { importService, importLimits, garmin, queue, runner, scheduler, metrics, plans, knowledge, tools, events, graph, orchestrator, checkpointer };
}

export type Container = ReturnType<typeof createContainer>;
