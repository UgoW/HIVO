import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import type { RequestHandler } from "express";
import multer from "multer";
import yauzl from "yauzl";
import { HttpError } from "../../shared/http/errors.js";

/** Limites d'upload validées dans le plan (revue, point 9). Réglables pour les tests. */
export interface ImportLimits {
  maxRequestBytes: number;
  maxFiles: number;
  maxFitBytes: number;
  maxZipEntries: number;
  maxZipUncompressedBytes: number;
}

const MB = 1024 * 1024;
export const DEFAULT_IMPORT_LIMITS: ImportLimits = {
  maxRequestBytes: 100 * MB,
  maxFiles: 500,
  maxFitBytes: 10 * MB,
  maxZipEntries: 5000,
  maxZipUncompressedBytes: 500 * MB,
};

const tooLarge = (detail: string) => new HttpError(413, "Content Too Large", detail);

/**
 * Refuse les requêtes sans Content-Length ou dont le Content-Length dépasse la limite.
 * Le serveur HTTP de Node ne lit jamais plus d'octets que la longueur annoncée : la limite totale est donc garantie.
 */
export function requestSizeGate(limits: ImportLimits): RequestHandler {
  return (req, _res, next) => {
    const length = Number(req.headers["content-length"]);
    if (!req.headers["content-length"] || !Number.isFinite(length)) {
      return next(new HttpError(411, "Length Required", "En-tête Content-Length obligatoire pour un upload."));
    }
    if (length > limits.maxRequestBytes) {
      return next(tooLarge(`La requête dépasse ${limits.maxRequestBytes / MB} Mo.`));
    }
    next();
  };
}

/**
 * Dossier des fichiers reçus, propre au processus : deux processus (fichiers de test en parallèle, ou deux instances) ne se
 * voient pas, et le contrôle « fichiers temporaires supprimés » ne compte que les siens.
 */
export const UPLOAD_DIR = join(tmpdir(), `evo-uploads-${process.pid}`);

/** Multer écrit les fichiers sur disque au fil de l'envoi : rien n'est chargé entièrement en mémoire. */
export function uploadFiles(limits: ImportLimits): RequestHandler {
  const dest = UPLOAD_DIR;
  mkdirSync(dest, { recursive: true });
  const upload = multer({
    dest,
    limits: { fileSize: limits.maxRequestBytes, files: limits.maxFiles, fields: 0, parts: limits.maxFiles + 1 },
  }).array("files", limits.maxFiles);

  return (req, res, next) =>
    upload(req, res, (err: unknown) => {
      if (!(err instanceof multer.MulterError)) return next(err);
      if (err.code === "LIMIT_FILE_SIZE") return next(tooLarge(`Un fichier dépasse ${limits.maxRequestBytes / MB} Mo.`));
      if (err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_PART_COUNT") {
        return next(tooLarge(`Au plus ${limits.maxFiles} fichiers par requête.`));
      }
      next(new HttpError(400, "Bad Request", `Upload invalide (${err.code}) : envoyer les fichiers dans le champ « files ».`));
    });
}

export type UploadedKind = "fit" | "zip" | "other";

export function kindOf(originalName: string): UploadedKind {
  const ext = extname(originalName).toLowerCase();
  return ext === ".fit" ? "fit" : ext === ".zip" ? "zip" : "other";
}

const isFitEntry = (name: string) => !name.endsWith("/") && extname(name).toLowerCase() === ".fit";

function openZip(path: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) =>
    // validateEntrySizes : yauzl vérifie que la taille réelle décompressée ne dépasse pas la taille déclarée.
    yauzl.open(path, { lazyEntries: true, validateEntrySizes: true }, (err, zip) => (err ? reject(err) : resolve(zip))),
  );
}

/** Erreur de lecture d'archive (zip illisible ou chemin dangereux) → 400. */
function badArchive(name: string, err: unknown): HttpError {
  return new HttpError(400, "Bad Request", `Archive « ${name} » refusée : ${(err as Error).message}`);
}

/**
 * Première passe sur le répertoire central du zip, sans rien décompresser : nombre d'entrées, taille de chaque
 * .fit et taille totale décompressée. Comme yauzl vérifie ensuite que les données réelles respectent ces tailles,
 * une archive piégée (« zip bomb ») est refusée avant d'avoir décompressé quoi que ce soit.
 */
export async function checkZip(path: string, name: string, limits: ImportLimits): Promise<void> {
  const zip = await openZip(path).catch((err) => {
    throw badArchive(name, err);
  });
  try {
    if (zip.entryCount > limits.maxZipEntries) throw tooLarge(`L'archive « ${name} » contient plus de ${limits.maxZipEntries} fichiers.`);
    let total = 0;
    await new Promise<void>((resolve, reject) => {
      zip.on("entry", (entry: yauzl.Entry) => {
        total += entry.uncompressedSize;
        if (total > limits.maxZipUncompressedBytes) {
          return reject(tooLarge(`L'archive « ${name} » dépasse ${limits.maxZipUncompressedBytes / MB} Mo une fois décompressée.`));
        }
        if (isFitEntry(entry.fileName) && entry.uncompressedSize > limits.maxFitBytes) {
          return reject(tooLarge(`« ${entry.fileName} » dépasse ${limits.maxFitBytes / MB} Mo.`));
        }
        zip.readEntry();
      });
      zip.on("end", () => resolve());
      zip.on("error", (err) => reject(badArchive(name, err)));
      zip.readEntry();
    });
  } finally {
    zip.close();
  }
}

/** Deuxième passe : décompresse une à une les entrées .fit (au plus maxFitBytes chacune, déjà vérifié). */
export async function* fitEntries(path: string, name: string): AsyncGenerator<{ name: string; bytes: Buffer } | { name: string; ignored: true }> {
  const zip = await openZip(path).catch((err) => {
    throw badArchive(name, err);
  });
  try {
    while (true) {
      const entry = await new Promise<yauzl.Entry | null>((resolve, reject) => {
        zip.once("entry", resolve);
        zip.once("end", () => resolve(null));
        zip.once("error", (err) => reject(badArchive(name, err)));
        zip.readEntry();
      });
      zip.removeAllListeners("entry").removeAllListeners("end").removeAllListeners("error");
      if (!entry) return;
      if (entry.fileName.endsWith("/")) continue;
      const entryName = `${name}/${entry.fileName}`;
      if (!isFitEntry(entry.fileName)) {
        yield { name: entryName, ignored: true };
        continue;
      }
      const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) =>
        zip.openReadStream(entry, (err, s) => (err ? reject(badArchive(name, err)) : resolve(s))),
      );
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(chunk as Buffer);
      yield { name: entryName, bytes: Buffer.concat(chunks) };
    }
  } finally {
    zip.close();
  }
}

export const readUploaded = (path: string) => readFile(path);
