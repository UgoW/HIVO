import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp } from "../../test-utils.js";
import { KnowledgeChunk } from "./knowledge.entity.js";
import { makePdf } from "./pdf-fixture.js";

const article = () =>
  makePdf(
    [
      ["Training load and running injuries.", "A rapid increase in weekly running distance raises the injury risk in novice runners."],
      ["Recovery and sleep.", "Heart rate variability falls after hard sessions and recovers with sleep."],
    ],
    { title: "Load and injuries in runners" },
  );

describe("base documentaire (RAG, lot 2)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  beforeEach(() => t.dataSource.query("DELETE FROM knowledge_documents"));

  const upload = (pdf: Buffer, fields: Record<string, string> = {}, name = "article.pdf") => {
    let req = request(t.app).post("/api/v1/knowledge/documents").attach("file", pdf, name);
    for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
    return req;
  };

  it("indexe un PDF page par page : titre lu dans le PDF, numéros de page conservés", async () => {
    const res = await upload(article(), { year: "2014", reference: "10.2519/jospt.2014.5164" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ title: "Load and injuries in runners", year: 2014, reference: "10.2519/jospt.2014.5164", pageCount: 2, chunkCount: 2 });
    const chunks = await t.dataSource.getRepository(KnowledgeChunk).find({ order: { page: "ASC" } });
    expect(chunks.map((c) => c.page)).toEqual([1, 2]);
    expect(chunks[0]!.text).toContain("rapid increase in weekly running distance");
    expect(chunks[0]!.model).toBe("fake-bag-of-words");
  });

  it("la recherche renvoie l'extrait le plus proche en premier, avec sa page et sa référence", async () => {
    await upload(article());
    const { results } = await t.container.knowledge.search("weekly distance increase injury risk");
    expect(results[0]).toMatchObject({ page: 1, title: "Load and injuries in runners" });
    expect(results[0]!.score).toBeGreaterThan(results[1]!.score);
    const sleep = await t.container.knowledge.search("sleep heart rate variability");
    expect(sleep.results[0]!.page).toBe(2);
  });

  it("le même PDF n'est pas indexé deux fois (409)", async () => {
    await upload(article());
    expect((await upload(article())).status).toBe(409);
  });

  it("supprimer un document le retire de la recherche (et ses morceaux)", async () => {
    const doc = (await upload(article())).body;
    expect((await request(t.app).delete(`/api/v1/knowledge/documents/${doc.id}`)).status).toBe(204);
    expect((await t.container.knowledge.search("injury")).results).toEqual([]);
    expect(await t.dataSource.getRepository(KnowledgeChunk).count()).toBe(0);
    expect((await request(t.app).delete(`/api/v1/knowledge/documents/${doc.id}`)).status).toBe(404);
  });

  it("liste des documents", async () => {
    await upload(article());
    const res = await request(t.app).get("/api/v1/knowledge/documents");
    expect(res.body.map((d: { title: string }) => d.title)).toEqual(["Load and injuries in runners"]);
  });

  it.each([
    ["un fichier qui n'est pas un PDF", Buffer.from("bonjour"), 400],
    ["un PDF sans texte (scanné)", makePdf([[]]), 422],
    ["un PDF illisible", Buffer.from("%PDF-1.4 cassé"), 400],
  ])("refuse %s", async (_l, body, status) => {
    expect((await upload(body as Buffer)).status).toBe(status);
  });

  it("refuse un PDF de plus de 30 Mo (413)", async () => {
    const big = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(31 * 1024 * 1024)]);
    expect((await upload(big)).status).toBe(413);
  });

  it("outil search_knowledge : base vide signalée ; résultats avec chunkId", async () => {
    const tool = t.container.tools.search_knowledge;
    expect(await tool.run(tool.schema.parse({ query: "injury risk" }), { agentRunId: null })).toMatchObject({ results: [], note: expect.any(String) });
    await upload(article());
    const r = (await tool.run(tool.schema.parse({ query: "injury risk", k: 1 }), { agentRunId: null })) as { results: { chunkId: string }[] };
    expect(r.results).toHaveLength(1);
    expect(r.results[0]!.chunkId).toEqual(expect.any(String));
  });
});
