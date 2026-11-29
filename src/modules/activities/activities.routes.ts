import { Router } from "express";
import type { DataSource } from "typeorm";
import { z } from "zod";
import { HttpError } from "../../shared/http/errors.js";
import { dayParam } from "../../shared/http/query.js";
import { addDays, toLocalDay } from "../../shared/time/days.js";
import type { MetricsService } from "../metrics/metrics.service.js";
import { ActivityStream } from "./activity.entity.js";

const listQuery = z.object({
  from: dayParam.optional(),
  to: dayParam.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
const idParams = z.object({ id: z.uuid() });

export function activitiesRoutes(deps: { dataSource: DataSource; metrics: MetricsService; timeZone: string; now?: () => Date }): Router {
  const { dataSource, metrics, timeZone } = deps;
  const now = deps.now ?? (() => new Date());
  const router = Router();

  /** Activités d'une période (par défaut : les 90 derniers jours), de la plus récente à la plus ancienne. */
  router.get("/", async (req, res) => {
    const q = listQuery.parse(req.query);
    const to = q.to ?? toLocalDay(now(), timeZone);
    res.json(await metrics.activities({ from: q.from ?? addDays(to, -89), to, limit: q.limit, offset: q.offset }));
  });

  router.get("/:id", async (req, res) => {
    const { id } = idParams.parse(req.params);
    const detail = await metrics.activityDetail(id);
    if (!detail) throw new HttpError(404, "Not Found", "Activité introuvable.");
    res.json(detail);
  });

  /** Séries seconde par seconde (D26) ; 404 si l'activité n'en a pas (activités Garmin). */
  router.get("/:id/streams", async (req, res) => {
    const { id } = idParams.parse(req.params);
    const stream = await dataSource.getRepository(ActivityStream).findOneBy({ activityId: id });
    if (!stream) throw new HttpError(404, "Not Found", "Pas de séries pour cette activité.");
    res.json(stream.data);
  });

  return router;
}
