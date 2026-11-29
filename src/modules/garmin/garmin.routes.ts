import { Router } from "express";
import { z } from "zod";
import type { GarminService } from "./garmin-sync.service.js";

const credentialsBody = z.object({ apiKey: z.string().trim().min(1).max(4096) });
const syncBody = z.object({ days: z.number().int().min(1).max(3650).optional() }).default({});

export function garminRoutes(garmin: GarminService): Router {
  const router = Router();

  router.get("/status", async (_req, res) => {
    res.json(await garmin.status());
  });

  /** Enregistre la clé d'API personnelle (vérifiée auprès de Garmin, stockée chiffrée). Elle n'est jamais renvoyée. */
  router.put("/credentials", async (req, res) => {
    const { apiKey } = credentialsBody.parse(req.body);
    await garmin.setApiKey(apiKey);
    res.status(204).end();
  });

  router.delete("/credentials", async (_req, res) => {
    await garmin.deleteApiKey();
    res.status(204).end();
  });

  /**
   * Synchronisation manuelle (D21). `days` : profondeur en jours (365 par défaut, comme le document Garmin).
   * shortcut: exécutée dans la requête ; la file de tâches (étape 4) prendra le relais pour les synchros planifiées.
   */
  router.post("/sync", async (req, res) => {
    const { days } = syncBody.parse(req.body ?? {});
    res.json(await garmin.sync({ days }));
  });

  return router;
}
