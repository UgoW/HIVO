import { createHash } from "node:crypto";
import type { Logger } from "pino";
import { Between, type DataSource, type EntityManager } from "typeorm";
import type { SecretBox } from "../../shared/crypto/secret-box.js";
import { HttpError } from "../../shared/http/errors.js";
import { addDays, toLocalDay } from "../../shared/time/days.js";
import { Activity } from "../activities/activity.entity.js";
import { DUPLICATE_START_TOLERANCE_MS, isSameActivity } from "../imports/import.service.js";
import { RawImport } from "../imports/raw-import.entity.js";
import { DailyWellness } from "../wellness/daily-wellness.entity.js";
import { GarminApiError, type GarminClient, type GarminResponse } from "./garmin-client.js";
import { GARMIN_CONNECTION_ID, GarminConnection } from "./garmin-connection.entity.js";
import { mapGarminActivity, mapWellness, type GarminActivity, type WellnessDomain, type WellnessPatch } from "./garmin-mappers.js";

export const DEFAULT_IMPORT_DAYS = 365;

export interface SyncResult {
  range: { startDate: string; endDate: string };
  activities: { created: number; updated: number; unchanged: number; duplicate: number; skipped: number };
  /** Activités créées par cette synchro : elles déclenchent l'analyse (D39). */
  createdActivityIds: string[];
  wellnessDays: number;
}

type ActivityOutcome = { kind: Exclude<keyof SyncResult["activities"], "skipped">; id?: string };

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function createGarminService(deps: {
  dataSource: DataSource;
  client: GarminClient;
  secretBox: SecretBox;
  timeZone: string;
  logger: Logger;
  now?: () => Date;
}) {
  const { dataSource, client, secretBox, timeZone, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const connections = () => dataSource.getRepository(GarminConnection);
  let running = false;

  async function getApiKey(): Promise<string> {
    const c = await connections().findOneBy({ id: GARMIN_CONNECTION_ID });
    if (!c) throw new HttpError(409, "Conflict", "Clé Garmin non configurée : PUT /api/v1/garmin/credentials.");
    return secretBox.decrypt(c.apiKeyEncrypted);
  }

  /** Enregistre une donnée brute (D23). Un contenu identique déjà reçu n'est pas réenregistré : renvoie null. */
  async function saveRaw(m: EntityManager, kind: RawImport["kind"], name: string, payload: string, activityId: string | null, status: RawImport["status"]) {
    const hash = sha256(payload);
    if (await m.existsBy(RawImport, { sha256: hash })) return null;
    return m.save(RawImport, { source: "garmin", kind, originalName: name, sha256: hash, storagePath: null, payload, status, error: null, activityId });
  }

  async function upsertActivity(m: EntityManager, a: GarminActivity, payload: string): Promise<ActivityOutcome> {
    // Contenu identique à la dernière synchro : rien à faire.
    if (await m.existsBy(RawImport, { sha256: sha256(payload) })) return { kind: "unchanged" };

    const existing = await m.findOneBy(Activity, { source: "garmin", externalId: a.externalId });
    if (existing) {
      await m.update(Activity, { id: existing.id }, a);
      await saveRaw(m, "garmin_activity", a.externalId, payload, existing.id, "processed");
      return { kind: "updated", id: existing.id };
    }

    // Doublon avec une activité importée d'un fichier FIT (correction 7) : on garde l'existante, on rattache le brut.
    const t = a.startTime.getTime();
    const near = await m.findBy(Activity, {
      startTime: Between(new Date(t - DUPLICATE_START_TOLERANCE_MS), new Date(t + DUPLICATE_START_TOLERANCE_MS)),
    });
    const twin = near.find((n) => isSameActivity(n, a));
    if (twin) {
      await saveRaw(m, "garmin_activity", a.externalId, payload, twin.id, "duplicate");
      return { kind: "duplicate", id: twin.id };
    }

    const created = await m.save(Activity, { ...a, source: "garmin" });
    await saveRaw(m, "garmin_activity", a.externalId, payload, created.id, "processed");
    return { kind: "created", id: created.id };
  }

  /** Upsert par jour, domaine par domaine : chaque domaine n'écrase que ses propres colonnes. */
  async function upsertWellness(m: EntityManager, patches: WellnessPatch[]): Promise<void> {
    if (patches.length === 0) return;
    const columns = Object.keys(patches[0]!).filter((k) => k !== "day");
    await m
      .createQueryBuilder()
      .insert()
      .into(DailyWellness)
      .values(patches)
      .orUpdate([...columns, "updatedAt"], ["day"])
      .execute();
  }

  async function storeWellness(domain: WellnessDomain, responses: GarminResponse[], days: Set<string>) {
    for (const r of responses) {
      if (r.body == null) continue;
      const patches = mapWellness(domain, r.body);
      await dataSource.transaction(async (m) => {
        await upsertWellness(m, patches);
        await saveRaw(m, "garmin_daily", r.path, JSON.stringify(r.body), null, "processed");
      });
      for (const p of patches) days.add(p.day);
    }
  }

  return {
    async status() {
      const c = await connections().findOneBy({ id: GARMIN_CONNECTION_ID });
      return { configured: !!c, lastImportAt: c?.lastImportAt ?? null, syncing: running };
    },

    /** Vérifie la clé auprès de Garmin, puis l'enregistre chiffrée. */
    async setApiKey(apiKey: string): Promise<void> {
      try {
        await client.verifyApiKey(apiKey);
      } catch (err) {
        if (err instanceof GarminApiError && err.status >= 400 && err.status < 500) {
          throw new HttpError(400, "Bad Request", "Garmin a refusé cette clé d'API personnelle.");
        }
        throw new HttpError(502, "Bad Gateway", `Garmin injoignable : ${(err as Error).message}`);
      }
      await dataSource.transaction((m) => m.save(GarminConnection, { id: GARMIN_CONNECTION_ID, apiKeyEncrypted: secretBox.encrypt(apiKey) }));
      client.resetToken();
    },

    async deleteApiKey(): Promise<void> {
      await dataSource.transaction((m) => m.delete(GarminConnection, { id: GARMIN_CONNECTION_ID }));
      client.resetToken();
    },

    getApiKey,

    /** Importe activités et données quotidiennes de (aujourd'hui − days) à aujourd'hui, jours du coureur. */
    async sync({ days = DEFAULT_IMPORT_DAYS }: { days?: number } = {}): Promise<SyncResult> {
      if (running) throw new HttpError(409, "Conflict", "Une synchronisation Garmin est déjà en cours.");
      running = true;
      try {
        await getApiKey(); // 409 explicite si aucune clé, avant le moindre appel
        const endDate = toLocalDay(now(), timeZone);
        const startDate = addDays(endDate, -days);
        const result: SyncResult = {
          range: { startDate, endDate },
          activities: { created: 0, updated: 0, unchanged: 0, duplicate: 0, skipped: 0 },
          createdActivityIds: [],
          wellnessDays: 0,
        };

        try {
          const { items } = await client.activities(startDate, endDate);
          for (const item of items) {
            const mapped = mapGarminActivity(item, timeZone);
            if (!mapped) {
              result.activities.skipped++;
              continue;
            }
            const payload = JSON.stringify(item);
            const outcome = await dataSource.transaction((m) => upsertActivity(m, mapped, payload));
            result.activities[outcome.kind]++;
            if (outcome.kind === "created") result.createdActivityIds.push(outcome.id!);
          }

          const days = new Set<string>();
          await storeWellness("dailySummary", await client.dailySummaries(startDate, endDate), days);
          await storeWellness("sleep", await client.sleep(startDate, endDate), days);
          await storeWellness("hrv", await client.hrv(startDate, endDate), days);
          await storeWellness("weight", await client.weight(startDate, endDate), days);
          result.wellnessDays = days.size;
        } catch (err) {
          if (err instanceof GarminApiError) {
            throw new HttpError(502, "Bad Gateway", `Synchronisation Garmin interrompue : ${err.message}`);
          }
          throw err;
        }

        await dataSource.transaction((m) => m.update(GarminConnection, { id: GARMIN_CONNECTION_ID }, { lastImportAt: now() }));
        logger.info({ result }, "synchronisation Garmin terminée");
        return result;
      } finally {
        running = false;
      }
    },
  };
}

export type GarminService = ReturnType<typeof createGarminService>;
