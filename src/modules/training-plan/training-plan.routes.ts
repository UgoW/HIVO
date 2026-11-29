import { Router } from "express";
import type { DataSource } from "typeorm";
import { z } from "zod";
import { HttpError } from "../../shared/http/errors.js";
import { PlanChange, PlannedSession, TrainingPlan } from "./training-plan.entity.js";
import type { TrainingPlanService } from "./training-plan.service.js";

const versionParams = z.object({ version: z.coerce.number().int().min(1) });
const limitQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });

/** Programme d'entraînement (D27) : version courante, historique des versions et journal des modifications. Lecture seule : seul le Stratège écrit (D33). */
export function trainingPlanRoutes(deps: { dataSource: DataSource; plans: TrainingPlanService }): Router {
  const { dataSource, plans } = deps;
  const router = Router();

  router.get("/", async (_req, res) => {
    res.json(await plans.currentPlan());
  });

  router.get("/versions", async (req, res) => {
    const { limit } = limitQuery.parse(req.query);
    res.json(await dataSource.getRepository(TrainingPlan).find({ order: { version: "DESC" }, take: limit }));
  });

  router.get("/versions/:version", async (req, res) => {
    const { version } = versionParams.parse(req.params);
    const plan = await dataSource.getRepository(TrainingPlan).findOneBy({ version });
    if (!plan) throw new HttpError(404, "Not Found", `Version ${version} introuvable.`);
    const sessions = await dataSource.getRepository(PlannedSession).find({ where: { planId: plan.id }, order: { day: "ASC" } });
    res.json({ ...plan, sessions });
  });

  router.get("/changes", async (req, res) => {
    const { limit } = limitQuery.parse(req.query);
    res.json(await dataSource.getRepository(PlanChange).find({ order: { toVersion: "DESC" }, take: limit }));
  });

  return router;
}
