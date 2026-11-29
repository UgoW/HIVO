import { Router } from "express";
import type { DataSource } from "typeorm";
import { HttpError } from "../../shared/http/errors.js";

export function healthRoutes(dataSource: DataSource): Router {
  const router = Router();

  router.get("/health", async (_req, res) => {
    try {
      await dataSource.query("SELECT 1");
    } catch {
      throw new HttpError(503, "Service Unavailable", "La base de données ne répond pas.");
    }
    res.json({ status: "ok", database: "ok" });
  });

  return router;
}
