import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createGarminClient, dayChunks, GarminApiError, jwtExpiry } from "./garmin-client.js";
import { fakeJwt, startFakeGarmin, VALID_API_KEY } from "./fake-garmin.js";

describe("client Garmin", () => {
  let fake: Awaited<ReturnType<typeof startFakeGarmin>>;
  let clock: number;
  const client = (apiKey = VALID_API_KEY) =>
    createGarminClient({ baseUrl: `${fake.baseUrl}///`, getApiKey: async () => apiKey, now: () => clock });

  beforeAll(async () => (fake = await startFakeGarmin()));
  afterAll(() => fake.close());
  beforeEach(() => {
    clock = Date.parse("2026-01-15T12:00:00Z");
    Object.assign(fake.state, { calls: [], issued: [], failNext: undefined, tokenExpSeconds: undefined, activities: [] });
  });

  const tokenCalls = () => fake.state.calls.filter((c) => c.startsWith("POST")).length;

  it("lit l'expiration d'un JWT, ou null s'il n'en a pas", () => {
    expect(jwtExpiry(fakeJwt(1_800_000_000))).toBe(1_800_000_000_000);
    expect(jwtExpiry(fakeJwt())).toBeNull();
    expect(jwtExpiry("pas-un-jwt")).toBeNull();
  });

  it("échange la clé (Authorization: ApiKey), puis réutilise le jeton tant qu'il reste plus d'une heure", async () => {
    fake.state.tokenExpSeconds = clock / 1000 + 3 * 3600; // valable 3 h
    const c = client();
    await c.dailySummaries("2026-01-01", "2026-01-02");
    await c.dailySummaries("2026-01-01", "2026-01-02");
    expect(tokenCalls()).toBe(1);

    clock += 2 * 3600_000 + 1; // il reste moins d'une heure : renouvellement
    await c.dailySummaries("2026-01-01", "2026-01-02");
    expect(tokenCalls()).toBe(2);
  });

  it("sans exp lisible, considère le jeton valable 24 h", async () => {
    const c = client();
    await c.dailySummaries("2026-01-01", "2026-01-02");
    clock += 22 * 3600_000;
    await c.dailySummaries("2026-01-01", "2026-01-02");
    expect(tokenCalls()).toBe(1);
    clock += 1.5 * 3600_000; // 23 h 30 : moins d'une heure restante
    await c.dailySummaries("2026-01-01", "2026-01-02");
    expect(tokenCalls()).toBe(2);
  });

  it("401 sur un appel de données : nouveau jeton puis une seule nouvelle tentative", async () => {
    const c = client();
    fake.state.failNext = { status: 401, count: 1 };
    await expect(c.dailySummaries("2026-01-01", "2026-01-02")).resolves.toHaveLength(1);
    expect(tokenCalls()).toBe(2);

    fake.state.failNext = { status: 401, count: 2 };
    await expect(c.dailySummaries("2026-01-01", "2026-01-02")).rejects.toMatchObject({ status: 401 });
  });

  it("204 ou 404 : aucune donnée ; autre erreur : GarminApiError avec le statut", async () => {
    const c = client();
    fake.state.failNext = { status: 404, count: 1 };
    expect(await c.dailySummaries("2026-01-01", "2026-01-02")).toEqual([{ path: expect.any(String), body: null }]);
    fake.state.failNext = { status: 503, count: 1 };
    const err = await c.dailySummaries("2026-01-01", "2026-01-02").catch((e) => e);
    expect(err).toBeInstanceOf(GarminApiError);
    expect(err.status).toBe(503);
  });

  it("clé refusée à l'échange", async () => {
    await expect(client("mauvaise").verifyApiKey("mauvaise")).rejects.toMatchObject({ status: 401 });
  });

  it("activités : pages de 50 jusqu'à une page incomplète", async () => {
    fake.state.activities = Array.from({ length: 120 }, (_, i) => ({ activityId: i }));
    const { items, responses } = await client().activities("2026-01-01", "2026-01-15");
    expect(items).toHaveLength(120);
    expect(responses.map((r) => r.path)).toEqual([
      "/activitylist-service/activities/search/activities?start=0&limit=50&startDate=2026-01-01&endDate=2026-01-15",
      "/activitylist-service/activities/search/activities?start=50&limit=50&startDate=2026-01-01&endDate=2026-01-15",
      "/activitylist-service/activities/search/activities?start=100&limit=50&startDate=2026-01-01&endDate=2026-01-15",
    ]);
  });

  it("activités : plafond de 2000", async () => {
    fake.state.activities = Array.from({ length: 2100 }, (_, i) => ({ activityId: i }));
    const { items, responses } = await client().activities("2020-01-01", "2026-01-15");
    expect(items).toHaveLength(2000);
    expect(responses).toHaveLength(40);
  });

  it("tranches : 365 j (résumés), 31 j (sommeil), 180 j (VFC), une seule plage (poids)", async () => {
    const c = client();
    expect(await c.dailySummaries("2025-01-01", "2026-01-15")).toHaveLength(2);
    expect(await c.sleep("2025-12-01", "2026-01-15")).toHaveLength(2);
    expect(await c.hrv("2025-01-01", "2026-01-15")).toHaveLength(3);
    const [w] = await c.weight("2025-01-01", "2026-01-15");
    expect(w!.path).toBe("/weight-service/weight/range/2025-01-01/2026-01-15?includeAll=false");
    expect(fake.state.calls).toContain("GET /hrv-service/hrv/daily/2025-01-01/2025-06-29");
  });

  it("dayChunks : bornes incluses, dernière tranche tronquée", () => {
    expect(dayChunks("2026-01-01", "2026-03-05", 31)).toEqual([
      ["2026-01-01", "2026-01-31"],
      ["2026-02-01", "2026-03-03"],
      ["2026-03-04", "2026-03-05"],
    ]);
    expect(dayChunks("2026-01-01", "2026-01-01", 31)).toEqual([["2026-01-01", "2026-01-01"]]);
  });
});
