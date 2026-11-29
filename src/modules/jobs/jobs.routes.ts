import { Router } from "express";
import { z } from "zod";
import type { JobQueue } from "./job-queue.js";

const listQuery = z.object({
  status: z.enum(["queued", "running", "done", "failed"]).optional(),
  type: z.enum(["garmin_sync", "daily_recovery", "weekly_planning", "agent_run"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** Supervision des tâches de fond (D44). */
export function jobsRoutes(queue: JobQueue): Router {
  const router = Router();
  router.get("/", async (req, res) => {
    res.json(await queue.list(listQuery.parse(req.query)));
  });
  return router;
}
