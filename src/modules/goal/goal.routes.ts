import { Router } from "express";
import type { DataSource } from "typeorm";
import { z } from "zod";
import { toLocalDay } from "../../shared/time/days.js";
import { dayParam } from "../../shared/http/query.js";
import type { JobQueue } from "../jobs/job-queue.js";
import { GOAL_ID, Goal } from "./goal.entity.js";

const goalBody = z
  .object({
    name: z.string().trim().min(1).max(120),
    raceDay: dayParam,
    distanceKm: z.number().positive().max(250),
    targetTimeSec: z.number().int().positive().max(48 * 3600).nullable().default(null),
  })
  .strict();

const toApi = (g: Goal) => ({ name: g.name, raceDay: g.raceDay, distanceKm: g.distanceM / 1000, targetTimeSec: g.targetTimeSec, updatedAt: g.updatedAt });

/** Course objectif (D24). La saisir ou la modifier déclenche la (re)construction du programme par les agents (D40). */
export function goalRoutes(deps: { dataSource: DataSource; queue: JobQueue; timeZone: string; now?: () => Date }): Router {
  const { dataSource, queue, timeZone } = deps;
  const now = deps.now ?? (() => new Date());
  const router = Router();

  router.get("/", async (_req, res) => {
    const goal = await dataSource.getRepository(Goal).findOneBy({ id: GOAL_ID });
    res.json({ goal: goal ? toApi(goal) : null });
  });

  router.put("/", async (req, res) => {
    const body = goalBody.parse(req.body);
    if (body.raceDay <= toLocalDay(now(), timeZone)) {
      throw new z.ZodError([{ code: "custom", path: ["raceDay"], message: "la course doit être dans le futur", input: body.raceDay }]);
    }
    const next = { id: GOAL_ID, name: body.name, raceDay: body.raceDay, distanceM: body.distanceKm * 1000, targetTimeSec: body.targetTimeSec };

    const { goal, changed } = await dataSource.transaction(async (m) => {
      const before = await m.findOneBy(Goal, { id: GOAL_ID });
      const changed = !before || before.name !== next.name || before.raceDay !== next.raceDay || before.distanceM !== next.distanceM || before.targetTimeSec !== next.targetTimeSec;
      return { goal: await m.save(Goal, next), changed };
    });

    // Un objectif identique ne relance pas les agents (pas d'appel au LLM inutile).
    const job = changed ? await queue.requestAgentRun(["goal_changed"]) : null;
    res.status(job ? 202 : 200).json({ goal: toApi(goal), agentRunJobId: job?.id ?? null });
  });

  return router;
}
