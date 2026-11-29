import { describe, expect, it } from "vitest";
import { loadConfig } from "./env.js";

const valid = {
  ATHLETE_TZ: "Europe/Paris",
  ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
};

describe("loadConfig", () => {
  it("applique les valeurs par défaut", () => {
    const c = loadConfig(valid);
    expect(c).toMatchObject({ NODE_ENV: "development", PORT: 3000 });
  });

  it("supprime les slashes finals de GARMIN_API_BASE", () => {
    expect(loadConfig({ ...valid, GARMIN_API_BASE: "https://example.test//" }).GARMIN_API_BASE).toBe("https://example.test");
    expect(loadConfig(valid).GARMIN_API_BASE).toBe("https://personal.connectapi.garmin.com");
  });

  it("traite un CORS_ORIGIN vide comme absent", () => {
    expect(loadConfig({ ...valid, CORS_ORIGIN: "" }).CORS_ORIGIN).toBeUndefined();
  });

  it.each([
    ["fuseau horaire invalide", { ATHLETE_TZ: "Paris/Mars" }, "ATHLETE_TZ"],
    ["fuseau horaire manquant", { ATHLETE_TZ: undefined }, "ATHLETE_TZ"],
    ["port non numérique", { PORT: "abc" }, "PORT"],
    ["clé de chiffrement trop courte", { ENCRYPTION_KEY: Buffer.alloc(16).toString("base64") }, "ENCRYPTION_KEY"],
  ])("refuse : %s", (_label, override, field) => {
    expect(() => loadConfig({ ...valid, ...override })).toThrow(field);
  });
});
