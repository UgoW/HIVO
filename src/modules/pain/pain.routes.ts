import { Router } from "express";
import type { DataSource } from "typeorm";
import { z } from "zod";
import { HttpError } from "../../shared/http/errors.js";
import { toLocalDay } from "../../shared/time/days.js";
import type { JobQueue } from "../jobs/job-queue.js";
import { BODY_AREAS, PainReport } from "./pain-report.entity.js";

const reportBody = z
  .object({
    bodyArea: z.enum(BODY_AREAS),
    intensity: z.number().int().min(0).max(10),
    note: z.string().trim().max(500).nullable().default(null),
  })
  .strict();
const idParams = z.object({ id: z.uuid() });

/** Douleurs déclarées (D58). Une déclaration ou une résolution relance les agents, qui adaptent les 7 prochains jours. */
export function painRoutes(deps: { dataSource: DataSource; queue: JobQueue; timeZone: string; now?: () => Date }): Router {
  const { dataSource, queue, timeZone } = deps;
  const now = deps.now ?? (() => new Date());
  const today = () => toLocalDay(now(), timeZone);
  const router = Router();

  router.get("/", async (_req, res) => {
    res.json(await dataSource.getRepository(PainReport).find({ order: { reportedDay: "DESC" }, take: 50 }));
  });

  router.post("/", async (req, res) => {
    const body = reportBody.parse(req.body);
    const report = await dataSource.transaction((m) => m.save(PainReport, { ...body, reportedDay: today(), resolvedDay: null }));
    const job = body.intensity > 0 ? await queue.requestAgentRun(["pain_reported"]) : null;
    res.status(201).json({ report, agentRunJobId: job?.id ?? null });
  });

  router.post("/:id/resolve", async (req, res) => {
    const { id } = idParams.parse(req.params);
    const report = await dataSource.getRepository(PainReport).findOneBy({ id });
    if (!report) throw new HttpError(404, "Not Found", "Déclaration introuvable.");
    if (report.resolvedDay) throw new HttpError(409, "Conflict", "Cette douleur est déjà déclarée résolue.");
    const saved = await dataSource.transaction((m) => m.save(PainReport, { ...report, resolvedDay: today() }));
    // Les contraintes sont levées : les agents peuvent reprendre une progression normale.
    const job = await queue.requestAgentRun(["pain_reported"]);
    res.json({ report: saved, agentRunJobId: job.id });
  });

  return router;
}
