import cors from "cors";
import express, { Router, type Express } from "express";
import type { Logger } from "pino";
import { pinoHttp } from "pino-http";
import type { DataSource } from "typeorm";
import type { Container } from "./container.js";
import { activitiesRoutes } from "./modules/activities/activities.routes.js";
import { athleteProfileRoutes } from "./modules/athlete-profile/athlete-profile.routes.js";
import { garminRoutes } from "./modules/garmin/garmin.routes.js";
import { goalRoutes } from "./modules/goal/goal.routes.js";
import { importsRoutes } from "./modules/imports/imports.routes.js";
import { jobsRoutes } from "./modules/jobs/jobs.routes.js";
import { metricsRoutes } from "./modules/metrics/metrics.routes.js";
import { agentRunsRoutes } from "./modules/orchestration/agent-runs.routes.js";
import { knowledgeRoutes } from "./modules/knowledge/knowledge.routes.js";
import { painRoutes } from "./modules/pain/pain.routes.js";
import { healthRoutes } from "./modules/system/health.routes.js";
import { trainingPlanRoutes } from "./modules/training-plan/training-plan.routes.js";
import { wellnessRoutes } from "./modules/wellness/wellness.routes.js";
import type { Config } from "./shared/config/env.js";
import { errorHandler, notFound } from "./shared/http/errors.js";
import { toLocalDay } from "./shared/time/days.js";

export interface AppDeps {
  config: Config;
  logger: Logger;
  dataSource: DataSource;
  container: Container;
  /** Horloge injectable (tests) : « aujourd'hui » par défaut des routes. */
  now?: () => Date;
}

export function createApp({ config, logger, dataSource, container, now }: AppDeps): Express {
  const app = express();
  app.disable("x-powered-by");

  app.use(pinoHttp({ logger }));
  if (config.CORS_ORIGIN) app.use(cors({ origin: config.CORS_ORIGIN }));
  app.use(express.json({ limit: "100kb" }));

  const api = Router();
  api.use(healthRoutes(dataSource));

  // Pas d'authentification (D47 annulée) : le serveur n'écoute que sur 127.0.0.1 (main.ts), accès par tunnel SSH.
  api.use("/imports", importsRoutes({ importService: container.importService, dataSource, limits: container.importLimits }));
  api.use("/garmin", garminRoutes(container.garmin));
  api.use("/jobs", jobsRoutes(container.queue));
  api.use("/profile", athleteProfileRoutes(dataSource));
  const clock = { timeZone: config.ATHLETE_TZ, ...(now && { now }) };
  const today = () => toLocalDay((now ?? (() => new Date()))(), config.ATHLETE_TZ);
  api.use("/agent-runs", agentRunsRoutes({ dataSource, orchestrator: container.orchestrator, events: container.events, plans: container.plans, queue: container.queue, today }));
  api.use("/pain", painRoutes({ dataSource, queue: container.queue, ...clock }));
  api.use("/knowledge", knowledgeRoutes({ knowledge: container.knowledge }));
  api.use("/goal", goalRoutes({ dataSource, queue: container.queue, ...clock }));
  api.use("/activities", activitiesRoutes({ dataSource, metrics: container.metrics, ...clock }));
  api.use("/wellness", wellnessRoutes({ dataSource, ...clock }));
  api.use("/metrics", metricsRoutes({ dataSource, metrics: container.metrics, ...clock }));
  api.use("/plan", trainingPlanRoutes({ dataSource, plans: container.plans }));

  app.use("/api/v1", api);
  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}
