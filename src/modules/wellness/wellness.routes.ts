import { Router } from "express";
import { Between, type DataSource } from "typeorm";
import { z } from "zod";
import { dayParam } from "../../shared/http/query.js";
import { addDays, daysBetween, toLocalDay } from "../../shared/time/days.js";
import { DailyWellness } from "./daily-wellness.entity.js";

const MAX_RANGE_DAYS = 400;
const query = z
  .object({ from: dayParam.optional(), to: dayParam.optional() })
  .refine((q) => !q.from || !q.to || q.from <= q.to, "from doit précéder to");

/** Données de santé quotidiennes (D16), par défaut sur les 30 derniers jours. */
export function wellnessRoutes(deps: { dataSource: DataSource; timeZone: string; now?: () => Date }): Router {
  const { dataSource, timeZone } = deps;
  const now = deps.now ?? (() => new Date());
  const router = Router();

  router.get("/", async (req, res) => {
    const q = query.parse(req.query);
    const to = q.to ?? toLocalDay(now(), timeZone);
    const from = q.from ?? addDays(to, -29);
    if (daysBetween(from, to) > MAX_RANGE_DAYS) {
      throw new z.ZodError([{ code: "custom", path: ["from"], message: `période limitée à ${MAX_RANGE_DAYS} jours`, input: from }]);
    }
    res.json(await dataSource.getRepository(DailyWellness).find({ where: { day: Between(from, to) }, order: { day: "ASC" } }));
  });

  return router;
}
