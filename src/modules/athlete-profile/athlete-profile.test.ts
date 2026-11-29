import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp } from "../../test-utils.js";

describe("profil (D54)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  const patch = (body: object) => request(t.app).patch("/api/v1/profile").send(body);

  it("profil vide par défaut, puis mise à jour partielle", async () => {
    expect((await request(t.app).get("/api/v1/profile")).body).toMatchObject({ sex: null, maxHr: null });
    expect((await patch({ sex: "female", maxHr: 188 })).body).toMatchObject({ sex: "female", maxHr: 188, restingHr: null });
    expect((await patch({ restingHr: 52 })).body).toMatchObject({ sex: "female", maxHr: 188, restingHr: 52 });
  });

  it.each([
    [{ sex: "autre" }],
    [{ maxHr: 300 }],
    [{ champInconnu: 1 }],
    [{ restingHr: 100, maxHr: 100 }],
  ])("refuse %j (400)", async (body) => {
    const res = await patch(body);
    expect(res.status).toBe(400);
    expect(res.type).toBe("application/problem+json");
  });
});
