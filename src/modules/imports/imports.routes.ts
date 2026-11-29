import { unlink } from "node:fs/promises";
import { Router } from "express";
import type { DataSource } from "typeorm";
import { z } from "zod";
import { HttpError } from "../../shared/http/errors.js";
import type { FileImportResult, ImportService } from "./import.service.js";
import { RawImport } from "./raw-import.entity.js";
import { checkZip, fitEntries, kindOf, readUploaded, requestSizeGate, uploadFiles, type ImportLimits } from "./upload.js";

const idParams = z.object({ id: z.uuid() });

function summarize(results: FileImportResult[]) {
  const summary = { processed: 0, duplicate: 0, failed: 0, ignored: 0 };
  for (const r of results) summary[r.status]++;
  return summary;
}

export function importsRoutes(deps: { importService: ImportService; dataSource: DataSource; limits: ImportLimits }): Router {
  const { importService, dataSource, limits } = deps;
  const router = Router();

  /**
   * Import de l'historique (D19, D22) : un ou plusieurs fichiers .fit ou .zip dans le champ multipart « files ».
   * Toutes les limites sont vérifiées avant d'importer quoi que ce soit : une requête refusée n'importe rien.
   * shortcut: traitement synchrone dans la requête ; à passer par la file de tâches (étape 4) si les gros zips sont trop lents.
   */
  router.post("/fit", requestSizeGate(limits), uploadFiles(limits), async (req, res) => {
    const files = (req.files ?? []) as Express.Multer.File[];
    try {
      if (files.length === 0) throw new HttpError(400, "Bad Request", "Aucun fichier reçu dans le champ « files ».");

      // 1. Vérification de toutes les limites, sans rien importer.
      for (const f of files) {
        const kind = kindOf(f.originalname);
        if (kind === "fit" && f.size > limits.maxFitBytes) {
          throw new HttpError(413, "Content Too Large", `« ${f.originalname} » dépasse ${limits.maxFitBytes / (1024 * 1024)} Mo.`);
        }
        if (kind === "zip") await checkZip(f.path, f.originalname, limits);
      }

      // 2. Import, fichier par fichier.
      const results: FileImportResult[] = [];
      for (const f of files) {
        const kind = kindOf(f.originalname);
        if (kind === "fit") {
          results.push(await importService.importFit(await readUploaded(f.path), f.originalname));
        } else if (kind === "zip") {
          for await (const entry of fitEntries(f.path, f.originalname)) {
            results.push("ignored" in entry ? { file: entry.name, status: "ignored" } : await importService.importFit(entry.bytes, entry.name));
          }
        } else {
          results.push({ file: f.originalname, status: "ignored" });
        }
      }

      res.json({ summary: summarize(results), results });
    } finally {
      // Les fichiers temporaires sont supprimés dans tous les cas (le brut utile est déjà copié dans le stockage).
      await Promise.all(files.map((f) => unlink(f.path).catch(() => undefined)));
    }
  });

  router.get("/:id", async (req, res) => {
    const { id } = idParams.parse(req.params);
    const raw = await dataSource.getRepository(RawImport).findOne({
      where: { id },
      select: { id: true, source: true, kind: true, originalName: true, status: true, error: true, activityId: true, receivedAt: true },
    });
    if (!raw) throw new HttpError(404, "Not Found", "Import introuvable.");
    res.json(raw);
  });

  return router;
}
