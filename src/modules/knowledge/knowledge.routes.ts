import { mkdirSync } from "node:fs";
import { readFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Router, type RequestHandler } from "express";
import multer from "multer";
import { z } from "zod";
import { HttpError } from "../../shared/http/errors.js";
import { DEFAULT_IMPORT_LIMITS, requestSizeGate } from "../imports/upload.js";
import { KNOWLEDGE, type KnowledgeService } from "./knowledge.service.js";

const metaBody = z.object({
  title: z.string().trim().max(300).optional(),
  authors: z.string().trim().max(500).optional(),
  year: z.coerce.number().int().min(1900).max(2100).optional(),
  reference: z.string().trim().max(500).optional(),
});
const idParams = z.object({ id: z.uuid() });

/** Un seul PDF (champ « file ») et ses métadonnées, écrit sur disque au fil de l'envoi. */
function uploadPdf(maxBytes: number): RequestHandler {
  const dest = join(tmpdir(), "evo-uploads");
  mkdirSync(dest, { recursive: true });
  const upload = multer({ dest, limits: { fileSize: maxBytes, files: 1, fields: 10 } }).single("file");
  return (req, res, next) =>
    upload(req, res, (err: unknown) => {
      if (!(err instanceof multer.MulterError)) return next(err);
      if (err.code === "LIMIT_FILE_SIZE") return next(new HttpError(413, "Content Too Large", `Le PDF dépasse ${maxBytes / (1024 * 1024)} Mo.`));
      next(new HttpError(400, "Bad Request", `Upload invalide (${err.code}) : un seul PDF dans le champ « file ».`));
    });
}

/** Base documentaire du RAG (D66) : ajout, liste et suppression de documents. */
export function knowledgeRoutes(deps: { knowledge: KnowledgeService; maxPdfBytes?: number }): Router {
  const { knowledge } = deps;
  const maxPdfBytes = deps.maxPdfBytes ?? KNOWLEDGE.maxPdfBytes;
  const router = Router();

  router.get("/documents", async (_req, res) => {
    res.json(await knowledge.list());
  });

  router.post("/documents", requestSizeGate({ ...DEFAULT_IMPORT_LIMITS, maxRequestBytes: maxPdfBytes + 64 * 1024 }), uploadPdf(maxPdfBytes), async (req, res) => {
    const file = req.file;
    try {
      if (!file) throw new HttpError(400, "Bad Request", "Aucun fichier reçu dans le champ « file ».");
      const bytes = await readFile(file.path);
      if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") throw new HttpError(400, "Bad Request", "Le fichier n'est pas un PDF.");
      const meta = metaBody.parse(req.body ?? {});
      res.status(201).json(await knowledge.ingestPdf(bytes, file.originalname, meta));
    } finally {
      if (file) await unlink(file.path).catch(() => undefined);
    }
  });

  router.delete("/documents/:id", async (req, res) => {
    const { id } = idParams.parse(req.params);
    await knowledge.remove(id);
    res.status(204).end();
  });

  return router;
}
