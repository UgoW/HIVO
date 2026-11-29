/** Faux serveur Garmin pour les tests : suit le contrat du document d'intégration Garmin. */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import { GARMIN_PATHS } from "./garmin-client.js";

export const VALID_API_KEY = "cle-personnelle-de-test";

/** JWT non signé (le client ne fait que lire `exp`). */
export function fakeJwt(expSeconds?: number): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "none" })}.${b64(expSeconds == null ? { sub: "u" } : { sub: "u", exp: expSeconds })}.sig`;
}

export interface FakeGarminState {
  activities: unknown[];
  dailySummaries: unknown[];
  sleep: unknown;
  hrv: unknown;
  weight: unknown;
  /** Lignes "MÉTHODE chemin?query" reçues, dans l'ordre. */
  calls: string[];
  /** Jetons émis ; seul le dernier est accepté. */
  issued: string[];
  /** Si défini, les N prochains appels de données répondent avec ce statut. */
  failNext?: { status: number; count: number };
  tokenExpSeconds?: number;
}

export async function startFakeGarmin(): Promise<{ baseUrl: string; state: FakeGarminState; close: () => Promise<void> }> {
  const state: FakeGarminState = { activities: [], dailySummaries: [], sleep: [], hrv: { hrvSummaries: [] }, weight: { dailyWeightSummaries: [] }, calls: [], issued: [] };
  const app = express();

  app.use((req, _res, next) => {
    state.calls.push(`${req.method} ${req.originalUrl}`);
    next();
  });

  app.post(GARMIN_PATHS.token, (req, res) => {
    if (req.headers.authorization !== `ApiKey ${VALID_API_KEY}` || req.headers.accept !== "*/*") return res.status(401).end();
    const jwt = fakeJwt(state.tokenExpSeconds) + state.issued.length; // jeton différent à chaque échange
    state.issued.push(jwt);
    res.type("text/plain").send(jwt);
  });

  // Toutes les routes de données exigent le dernier jeton émis.
  app.use((req, res, next) => {
    if (req.headers.authorization !== `Bearer ${state.issued.at(-1)}` || req.headers.accept !== "application/json") {
      return res.status(401).end();
    }
    if (state.failNext && state.failNext.count > 0) {
      state.failNext.count--;
      return res.status(state.failNext.status).end();
    }
    next();
  });

  app.get(GARMIN_PATHS.activities, (req, res) => {
    const start = Number(req.query.start);
    const limit = Number(req.query.limit);
    res.json(state.activities.slice(start, start + limit));
  });
  app.get(GARMIN_PATHS.dailySummaries, (_req, res) => res.json(state.dailySummaries));
  app.get(GARMIN_PATHS.sleep, (_req, res) => res.json(state.sleep));
  app.get("/hrv-service/hrv/daily/:start/:end", (_req, res) => res.json(state.hrv));
  app.get("/weight-service/weight/range/:start/:end", (_req, res) => res.json(state.weight));

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    state,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
