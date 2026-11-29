import { Router } from "express";
import type { DataSource } from "typeorm";
import { z } from "zod";
import { dayParam } from "../../shared/http/query.js";
import { toLocalDay } from "../../shared/time/days.js";
import { GOAL_ID, Goal } from "../goal/goal.entity.js";
import type { MetricsService } from "./metrics.service.js";

const query = z.object({ day: dayParam.optional() });

/** Indicateurs calculés (D29 à D31), les mêmes que ceux que lisent les agents. */
export function metricsRoutes(deps: { dataSource: DataSource; metrics: MetricsService; timeZone: string; now?: () => Date }): Router {
  const { dataSource, metrics, timeZone } = deps;
  const now = deps.now ?? (() => new Date());
  const router = Router();
  const dayOf = (q: unknown) => query.parse(q).day ?? toLocalDay(now(), timeZone);

  router.get("/load", async (req, res) => {
    res.json(await metrics.loadStatus(dayOf(req.query)));
  });

  router.get("/recovery", async (req, res) => {
    res.json(await metrics.wellnessTrends(dayOf(req.query)));
  });

  router.get("/progression", async (req, res) => {
    const goal = await dataSource.getRepository(Goal).findOneBy({ id: GOAL_ID });
    res.json(await metrics.progression(dayOf(req.query), goal?.distanceM ?? null));
  });

  return router;
}
