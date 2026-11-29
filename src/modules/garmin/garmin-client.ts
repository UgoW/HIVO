import { addDays, type LocalDay } from "../../shared/time/days.js";

/** Chemins de l'API Garmin personnelle (document d'intégration Garmin fourni par l'utilisateur). */
export const GARMIN_PATHS = {
  token: "/personalapitoken-service/personal-api/personal-api-key/token",
  activities: "/activitylist-service/activities/search/activities",
  dailySummaries: "/usersummary-service/v2/dailysummaries",
  sleep: "/sleep-service/sleep/dailySleepSummariesByDate",
  hrv: (start: LocalDay, end: LocalDay) => `/hrv-service/hrv/daily/${start}/${end}`,
  weight: (start: LocalDay, end: LocalDay) => `/weight-service/weight/range/${start}/${end}`,
} as const;

/** Tailles de tranches et pagination indiquées par le document. */
export const GARMIN_LIMITS = {
  activitiesPageSize: 50,
  maxActivities: 2000,
  dailySummariesChunkDays: 365,
  sleepChunkDays: 31,
  hrvChunkDays: 180,
} as const;

const DEFAULT_JWT_LIFETIME_MS = 24 * 3600_000;
const RENEW_BEFORE_MS = 3600_000;
const REQUEST_TIMEOUT_MS = 30_000;

export class GarminApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Date d'expiration d'un JWT (champ `exp`, en secondes), sans vérifier la signature : on ne fait que la lire. */
export function jwtExpiry(jwt: string): number | null {
  const payload = jwt.split(".")[1];
  if (!payload) return null;
  try {
    const exp = (JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { exp?: unknown }).exp;
    return typeof exp === "number" ? exp * 1000 : null;
  } catch {
    return null;
  }
}

/** Découpe [from, to] (bornes incluses) en tranches d'au plus `size` jours. */
export function dayChunks(from: LocalDay, to: LocalDay, size: number): [LocalDay, LocalDay][] {
  const chunks: [LocalDay, LocalDay][] = [];
  for (let start = from; start <= to; start = addDays(start, size)) {
    const end = addDays(start, size - 1);
    chunks.push([start, end < to ? end : to]);
  }
  return chunks;
}

export interface GarminClientOptions {
  baseUrl: string;
  /** Fournit la clé d'API personnelle (déchiffrée à la demande). */
  getApiKey: () => Promise<string>;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export interface GarminResponse {
  path: string;
  body: unknown;
}

export function createGarminClient(opts: GarminClientOptions) {
  const baseUrl = opts.baseUrl.replace(/\/+$/, "");
  const doFetch = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  let token: { jwt: string; expiresAt: number } | null = null;

  async function exchangeToken(apiKey: string): Promise<{ jwt: string; expiresAt: number }> {
    const res = await doFetch(baseUrl + GARMIN_PATHS.token, {
      method: "POST",
      headers: { Authorization: `ApiKey ${apiKey}`, Accept: "*/*" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new GarminApiError(res.status, `échange du jeton Garmin refusé (HTTP ${res.status})`);
    const jwt = (await res.text()).trim();
    if (!jwt) throw new GarminApiError(res.status, "réponse vide à l'échange du jeton Garmin");
    return { jwt, expiresAt: jwtExpiry(jwt) ?? now() + DEFAULT_JWT_LIFETIME_MS };
  }

  async function validToken(forceRenew = false): Promise<string> {
    if (forceRenew || !token || token.expiresAt - now() < RENEW_BEFORE_MS) {
      token = await exchangeToken(await opts.getApiKey());
    }
    return token.jwt;
  }

  /** GET JSON. 401 → nouveau jeton puis une seule nouvelle tentative ; 204/404 → null ; autre erreur → GarminApiError. */
  async function getJson(path: string, query: Record<string, string | number> = {}): Promise<GarminResponse> {
    const qs = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString();
    const fullPath = qs ? `${path}?${qs}` : path;
    const call = async (jwt: string) =>
      doFetch(baseUrl + fullPath, {
        headers: { Authorization: `Bearer ${jwt}`, Accept: "application/json" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

    let res = await call(await validToken());
    if (res.status === 401) res = await call(await validToken(true));
    if (res.status === 204 || res.status === 404) return { path: fullPath, body: null };
    if (!res.ok) throw new GarminApiError(res.status, `Garmin a répondu HTTP ${res.status} sur ${path}`);
    return { path: fullPath, body: await res.json() };
  }

  return {
    /** Vérifie une clé en l'échangeant contre un jeton (utilisé à l'enregistrement de la clé). */
    async verifyApiKey(apiKey: string): Promise<void> {
      await exchangeToken(apiKey);
    },

    /** Oublie le jeton en mémoire (après changement ou suppression de la clé). */
    resetToken(): void {
      token = null;
    },

    /** Activités de la période, par pages de 50, jusqu'à 2000. Renvoie chaque réponse brute et la liste aplatie. */
    async activities(startDate: LocalDay, endDate: LocalDay): Promise<{ responses: GarminResponse[]; items: unknown[] }> {
      const { activitiesPageSize: limit, maxActivities } = GARMIN_LIMITS;
      const responses: GarminResponse[] = [];
      const items: unknown[] = [];
      for (let start = 0; start < maxActivities; start += limit) {
        const r = await getJson(GARMIN_PATHS.activities, { start, limit, startDate, endDate });
        responses.push(r);
        const page = Array.isArray(r.body) ? r.body : [];
        items.push(...page);
        if (page.length < limit) break;
      }
      return { responses, items: items.slice(0, maxActivities) };
    },

    async dailySummaries(startDate: LocalDay, endDate: LocalDay): Promise<GarminResponse[]> {
      const chunks = dayChunks(startDate, endDate, GARMIN_LIMITS.dailySummariesChunkDays);
      return sequential(chunks, ([s, e]) => getJson(GARMIN_PATHS.dailySummaries, { startDate: s, endDate: e }));
    },

    async sleep(startDate: LocalDay, endDate: LocalDay): Promise<GarminResponse[]> {
      const chunks = dayChunks(startDate, endDate, GARMIN_LIMITS.sleepChunkDays);
      return sequential(chunks, ([s, e]) => getJson(GARMIN_PATHS.sleep, { startDate: s, endDate: e }));
    },

    async hrv(startDate: LocalDay, endDate: LocalDay): Promise<GarminResponse[]> {
      const chunks = dayChunks(startDate, endDate, GARMIN_LIMITS.hrvChunkDays);
      return sequential(chunks, ([s, e]) => getJson(GARMIN_PATHS.hrv(s, e)));
    },

    async weight(startDate: LocalDay, endDate: LocalDay): Promise<GarminResponse[]> {
      return [await getJson(GARMIN_PATHS.weight(startDate, endDate), { includeAll: "false" })];
    },
  };
}

/** Requêtes l'une après l'autre : on ne sollicite pas l'API en parallèle (limites de débit inconnues). */
async function sequential<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (const item of items) out.push(await fn(item));
  return out;
}

export type GarminClient = ReturnType<typeof createGarminClient>;
