import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Between, type DataSource, type EntityManager } from "typeorm";
import { Activity, ActivityStream } from "../activities/activity.entity.js";
import { FitParseError, parseFitActivity, type ParsedActivity } from "./fit-parser.js";
import { RawImport, type RawImportStatus } from "./raw-import.entity.js";

/** Doublons entre sources (correction 7) : départs à moins de 60 s d'écart et durées à moins de 5 % près. */
export const DUPLICATE_START_TOLERANCE_MS = 60_000;
export const DUPLICATE_DURATION_TOLERANCE = 0.05;

export interface FileImportResult {
  file: string;
  status: RawImportStatus | "ignored";
  rawImportId?: string;
  activityId?: string;
  error?: string;
}

export function isSameActivity(a: { startTime: Date; durationSec: number }, b: { startTime: Date; durationSec: number }): boolean {
  const startGap = Math.abs(a.startTime.getTime() - b.startTime.getTime());
  const longest = Math.max(a.durationSec, b.durationSec);
  const durationGap = longest === 0 ? 0 : Math.abs(a.durationSec - b.durationSec) / longest;
  return startGap < DUPLICATE_START_TOLERANCE_MS && durationGap < DUPLICATE_DURATION_TOLERANCE;
}

/**
 * Cherche une activité déjà enregistrée qui correspond à `parsed` :
 * d'abord par identifiant externe (même source), puis par heure de départ et durée (toutes sources).
 */
async function findExistingActivity(m: EntityManager, parsed: ParsedActivity): Promise<Activity | null> {
  const byId = await m.findOneBy(Activity, { source: "fit", externalId: parsed.externalId });
  if (byId) return byId;
  const t = parsed.startTime.getTime();
  const near = await m.findBy(Activity, {
    startTime: Between(new Date(t - DUPLICATE_START_TOLERANCE_MS), new Date(t + DUPLICATE_START_TOLERANCE_MS)),
  });
  return near.find((a) => isSameActivity(a, parsed)) ?? null;
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && String((err as { code?: unknown }).code).startsWith("SQLITE_CONSTRAINT");
}

export function createImportService(opts: { dataSource: DataSource; rawStorageDir: string }) {
  const { dataSource, rawStorageDir } = opts;

  async function storeRaw(sha256: string, bytes: Uint8Array): Promise<string> {
    await mkdir(rawStorageDir, { recursive: true });
    const path = join(rawStorageDir, `${sha256}.fit`);
    // Nom dérivé du contenu : si le fichier existe déjà, c'est le même contenu.
    await writeFile(path, bytes, { flag: "wx" }).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "EEXIST") throw err;
    });
    return path;
  }

  async function alreadyImported(file: string, sha256: string): Promise<FileImportResult | null> {
    const existing = await dataSource.getRepository(RawImport).findOneBy({ sha256 });
    if (!existing) return null;
    return { file, status: "duplicate", rawImportId: existing.id, ...(existing.activityId && { activityId: existing.activityId }) };
  }

  /** Importe un fichier FIT. Idempotent : réimporter le même fichier ne crée rien. */
  async function importFit(bytes: Uint8Array, file: string): Promise<FileImportResult> {
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const known = await alreadyImported(file, sha256);
    if (known) return known;

    const storagePath = await storeRaw(sha256, bytes);
    const raw = { source: "fit" as const, kind: "activity_file" as const, originalName: file, sha256, storagePath, payload: null };

    let parsed: ParsedActivity;
    try {
      parsed = parseFitActivity(bytes);
    } catch (err) {
      if (!(err instanceof FitParseError)) throw err;
      const saved = await dataSource.transaction((m) => m.save(RawImport, { ...raw, status: "failed" as const, error: err.message, activityId: null }));
      return { file, status: "failed", rawImportId: saved.id, error: err.message };
    }

    try {
      return await dataSource.transaction(async (m) => {
        const existing = await findExistingActivity(m, parsed);
        if (existing) {
          const saved = await m.save(RawImport, { ...raw, status: "duplicate", error: null, activityId: existing.id });
          return { file, status: "duplicate", rawImportId: saved.id, activityId: existing.id };
        }
        const { stream, ...summary } = parsed;
        const activity = await m.save(Activity, { ...summary, source: "fit" });
        await m.save(ActivityStream, { activityId: activity.id, data: stream });
        const saved = await m.save(RawImport, { ...raw, status: "processed", error: null, activityId: activity.id });
        return { file, status: "processed", rawImportId: saved.id, activityId: activity.id };
      });
    } catch (err) {
      // Deux envois simultanés du même fichier : le second bute sur l'unicité du SHA-256.
      if (isUniqueViolation(err)) {
        const known = await alreadyImported(file, sha256);
        if (known) return known;
      }
      throw err;
    }
  }

  return { importFit };
}

export type ImportService = ReturnType<typeof createImportService>;
