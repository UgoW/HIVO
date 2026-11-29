import express from "express";
import { pino } from "pino";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp } from "../../test-utils.js";
import { errorHandler, HttpError } from "./errors.js";

describe("erreurs au format RFC 9457", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());

  it("route d'API inconnue → 404 problem+json", async () => {
    const res = await request(t.app).get("/api/inexistant");
    expect(res.status).toBe(404);
    expect(res.type).toBe("application/problem+json");
    expect(res.body).toMatchObject({ type: "about:blank", title: "Not Found", status: 404, instance: "/api/inexistant" });
  });

  it("JSON mal formé → 400", async () => {
    const res = await request(t.app).post("/api/v1/agent-runs").set("Content-Type", "application/json").send("{pas du json");
    expect(res.status).toBe(400);
    expect(res.type).toBe("application/problem+json");
    expect(res.body.title).toBe("Bad Request");
  });

  it("validation Zod → 400 avec le détail des champs", async () => {
    const res = await request(t.app).post("/api/v1/agent-runs").send({});
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([expect.objectContaining({ path: "message" })]);
  });

  it("erreur inattendue → 500 sans divulguer le message interne", async () => {
    const app = express();
    app.get("/boom", () => {
      throw new Error("secret interne");
    });
    app.get("/teapot", () => {
      throw new HttpError(418, "I'm a teapot", "détail");
    });
    app.use(errorHandler(pino({ level: "silent" })));

    const boom = await request(app).get("/boom");
    expect(boom.status).toBe(500);
    expect(JSON.stringify(boom.body)).not.toContain("secret interne");

    const teapot = await request(app).get("/teapot");
    expect(teapot.body).toMatchObject({ status: 418, title: "I'm a teapot", detail: "détail" });
  });
});
