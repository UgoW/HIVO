/**
 * Agents testés avec fakeModel (documentation LangChain « Unit testing ») : aucun appel à l'API Anthropic.
 * Le modèle factice joue des réponses scriptées (appels d'outils, puis réponse structurée) ; on vérifie que les vrais outils
 * sont exécutés et que la réponse respecte le schéma.
 */
import { AIMessage } from "@langchain/core/messages";
import { fakeModel } from "langchain";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp } from "../../test-utils.js";
import { makePdf } from "../knowledge/pdf-fixture.js";
import { AGENT_TOOLS, FINAL_ANSWER_NOW, MODEL_CALLS_PER_AGENT, runAgent, traceOf } from "./agents.js";

const NOW = new Date("2026-01-12T08:00:00Z");

describe("agents (modèle factice)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  beforeAll(async () => (t = await createTestApp({}, { now: () => NOW })));
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.dataSource.query("DELETE FROM plan_changes");
    await t.dataSource.query("DELETE FROM training_plans");
  });
  const deps = (model: ReturnType<typeof fakeModel>) => ({ model, tools: t.container.tools, ctx: { agentRunId: null } });

  it("Récupération : appelle ses outils réels, puis renvoie une évaluation structurée", async () => {
    const model = fakeModel()
      .respondWithTools([{ name: "get_wellness_trends", args: {} }, { name: "get_load_metrics", args: {} }])
      .respondWithTools([
        {
          name: "RecoveryAssessment",
          args: {
            status: "orange",
            factors: [{ indicator: "VFC", observation: "indisponible", impact: "neutral" }],
            maxIntensityZone: 3,
            forDays: 2,
            rationale: "Données de récupération insuffisantes : prudence.",
            unavailableIndicators: ["VFC", "FC au repos", "sommeil"],
          },
        },
      ]);

    const { output, toolCalls } = await runAgent("recovery", deps(model), "Bilan du matin du 2026-01-12.");
    expect(output).toMatchObject({ status: "orange", maxIntensityZone: 3 });
    expect(toolCalls.map((c) => c.name)).toEqual(["get_wellness_trends", "get_load_metrics"]);

    // Le deuxième appel au modèle a bien reçu les résultats réels des outils.
    const toolResults = model.calls[1]!.messages.filter((m) => m.getType() === "tool").map((m) => String(m.content));
    expect(toolResults[0]).toContain("insufficient_history");
    expect(toolResults[1]).toContain("profil incomplet");
  });

  it("chaque agent n'a que ses outils (D32) ; aucun agent ne peut écrire le programme (D33 révisée, D71)", () => {
    const all = Object.values(AGENT_TOOLS).flat() as string[];
    expect(all).not.toContain("commit_plan_version");
    // Le Stratège ne garde que ce que les vérifications du serveur ne lui donnent pas (point 5 de docs/agents.md).
    expect(AGENT_TOOLS.strategist).toEqual(["get_goal", "get_current_plan", "search_knowledge"]);
    expect(Object.keys(t.container.tools)).not.toContain("get_load_status");
    expect(AGENT_TOOLS.recovery).not.toContain("draft_plan_changes");
  });

  it("Stratège : grille de critique complète exigée par le schéma (D72) ; une grille incomplète est renvoyée au modèle", async () => {
    const ok = { verdict: "ok", evidence: "conforme" };
    const full = { coverage: ok, paces: ok, volume: ok, recovery: ok, key_sessions: ok, pain_rules: ok, sources: ok };
    const decision = (critique: object) => ({ name: "StrategistDecision", args: { critique, decision: "rejected", arbitration: "A.", rationale: "R.", revisionInstructions: null, sources: [] } });
    const model = fakeModel().respondWithTools([decision({ paces: ok })]).respondWithTools([decision(full)]);
    const { output } = await runAgent("strategist", deps(model), "Proposition du Coach : …");
    expect(output.critique.volume.verdict).toBe("ok");
    expect(model.callCount).toBe(2);
  });

  it("Coach : un appel d'outil invalide est renvoyé au modèle comme une erreur, que l'agent peut corriger", async () => {
    const model = fakeModel()
      .respondWithTools([{ name: "draft_plan_changes", args: { changes: [{ op: "remove", ref: "inexistante" }] } }])
      .respondWithTools([{ name: "PlanProposal", args: { baseVersion: null, summary: "Aucun changement.", changes: [], rationale: "Rien à adapter.", tensions: [], responses: [], sources: [] } }]);
    const { output } = await runAgent("coach", deps(model), "Adapter la semaine.");
    expect(output.changes).toEqual([]);
    const draft = JSON.parse(String(model.calls[1]!.messages.find((m) => m.getType() === "tool")!.content));
    expect(draft).toMatchObject({ valid: false, error: expect.stringContaining("séance inconnue") });
  });

  it("arguments d'outil hors schéma : l'erreur revient au modèle, l'agent continue", async () => {
    const model = fakeModel()
      .respondWithTools([{ name: "get_upcoming_sessions", args: { days: 999 } }])
      .respondWithTools([{ name: "PlanProposal", args: { baseVersion: null, summary: "Rien.", changes: [], rationale: "Rien.", tensions: [], responses: [], sources: [] } }]);
    const { output } = await runAgent("coach", deps(model), "Prochaines séances ?");
    expect(output.summary).toBe("Rien.");
    const toolMsg = model.calls[1]!.messages.find((m) => m.getType() === "tool")!;
    expect(String(toolMsg.content)).toMatch(/error|schema/i);
  });

  it(`au-delà de ${MODEL_CALLS_PER_AGENT} appels au modèle, l'exécution s'arrête en erreur (plafond de coût)`, async () => {
    let model = fakeModel();
    for (let i = 0; i < MODEL_CALLS_PER_AGENT + 2; i++) model = model.respondWithTools([{ name: "get_goal", args: {} }]);
    await expect(runAgent("coach", deps(model), "Boucle infinie")).rejects.toThrow();
    expect(model.callCount).toBeLessThanOrEqual(MODEL_CALLS_PER_AGENT);
  });

  it("agent qui boucle sur ses outils : aux 2 derniers appels, seuls les outils de réponse finale restent, et il répond", async () => {
    let model = fakeModel();
    for (let i = 0; i < MODEL_CALLS_PER_AGENT - 1; i++) model = model.respondWithTools([{ name: "get_goal", args: {} }]);
    model = model.respondWithTools([{ name: "PlanProposal", args: { summary: "Final.", rationale: "Plafond.", baseVersion: null, changes: [] } }]);
    const { output } = await runAgent("coach", deps(model), "Boucle");
    expect(output.summary).toBe("Final.");
    const system = (i: number) => JSON.stringify(model.calls[i]!.messages.find((m) => m.getType() === "system")?.content);
    expect(system(MODEL_CALLS_PER_AGENT - 3)).not.toContain(FINAL_ANSWER_NOW);
    expect(system(MODEL_CALLS_PER_AGENT - 2)).toContain(FINAL_ANSWER_NOW);
  });

  it("refus du modèle : ModelRefusalError au lieu d'une réponse vide présentée comme un succès (D48)", async () => {
    const model = fakeModel().respond(new AIMessage({ content: [{ type: "refusal", refusal: "Je ne peux pas répondre." }] as never }));
    await expect(runAgent("analyst", deps(model), "Analyse")).rejects.toMatchObject({ name: "ModelRefusalError" });
  });

  it("citations (D65) : une source non renvoyée par search_knowledge est retirée de la réponse et signalée", async () => {
    await t.container.knowledge.ingestPdf(makePdf([["A rapid increase in weekly running distance raises the injury risk."]]), "a.pdf", { title: "Load study" });
    const real = (await t.container.knowledge.search("weekly distance injury")).results[0]!;
    const cite = (chunkId: string) => ({ chunkId, documentId: real.documentId, title: "Load study", page: 1, quote: "rapid increase" });
    const model = fakeModel()
      .respondWithTools([{ name: "search_knowledge", args: { query: "weekly distance injury risk" } }])
      .respondWithTools([
        {
          name: "PlanProposal",
          args: { baseVersion: null, summary: "S.", changes: [], rationale: "R.", tensions: [], responses: [], sources: [cite(real.chunkId), cite("chunk-invente")] },
        },
      ]);
    const { output, rejectedSources } = await runAgent("coach", deps(model), "Adapter le programme.");
    expect(output.sources.map((x) => x.chunkId)).toEqual([real.chunkId]);
    expect(rejectedSources).toEqual([{ ...cite("chunk-invente"), reason: "extrait non renvoyé par search_knowledge" }]);
  });

  it("citations : sans appel à search_knowledge, aucune source n'est acceptée", async () => {
    const model = fakeModel().respondWithTools([
      { name: "PlanProposal", args: { baseVersion: null, summary: "S.", changes: [], rationale: "R.", tensions: [], responses: [], sources: [{ chunkId: "x", documentId: "d", title: "T", page: 1, quote: "q" }] } },
    ]);
    const { output, rejectedSources } = await runAgent("coach", deps(model), "Adapter.");
    expect(output.sources).toEqual([]);
    expect(rejectedSources).toHaveLength(1);
  });

  it("citation non mot pour mot (D89) : retirée et signalée ; casse et espaces ignorés", async () => {
    await t.container.knowledge.ingestPdf(makePdf([["Tapering reduces volume while keeping some intensity."]]), "b.pdf", { title: "Taper" });
    const hit = (await t.container.knowledge.search("taper volume intensity")).results.find((x) => x.title === "Taper")!;
    const src = (quote: string) => ({ chunkId: hit.chunkId, documentId: hit.documentId, title: "Taper", page: 1, quote });
    const model = fakeModel()
      .respondWithTools([{ name: "search_knowledge", args: { query: "taper volume intensity" } }])
      .respondWithTools([
        {
          name: "PlanProposal",
          args: { baseVersion: null, summary: "S.", changes: [], rationale: "R.", sources: [src("REDUCES  volume while keeping"), src("reduces volume while keeping all intensity"), src("  ")] },
        },
      ]);
    const { output, rejectedSources } = await runAgent("coach", deps(model), "Adapter.");
    expect(output.sources.map((x) => x.quote)).toEqual(["REDUCES  volume while keeping"]);
    expect(rejectedSources).toEqual([
      { ...src("reduces volume while keeping all intensity"), reason: "citation non mot pour mot" },
      { ...src("  "), reason: "citation non mot pour mot" }, // une citation vide ne prouve rien
    ]);
  });

  it("réponse structurée hors schéma : corrigée par le modèle, sans rappel final sur un message de l'assistant (400 Anthropic)", async () => {
    const model = fakeModel()
      .respondWithTools([{ name: "PlanProposal", args: { baseVersion: null, summary: "Incomplet." } }])
      .respondWithTools([{ name: "PlanProposal", args: { baseVersion: null, summary: "S.", changes: [], rationale: "R.", tensions: [], responses: [], sources: [] } }]);
    const { output } = await runAgent("coach", deps(model), "Adapter.");
    expect(output.summary).toBe("S.");
    expect(model.callCount).toBe(2);
    expect(model.calls.every((c) => c.messages.at(-1)!.getType() !== "ai")).toBe(true);
  });

  it("outil appelé en même temps qu'une réponse finale hors schéma : il reçoit un résultat « non exécuté » (sinon 400 Anthropic)", async () => {
    const ok = { name: "PlanProposal", args: { baseVersion: null, summary: "S.", changes: [], rationale: "R.", tensions: [], responses: [], sources: [] } };
    const model = fakeModel().respondWithTools([{ name: "get_goal", args: {} }, { name: "PlanProposal", args: { summary: "x" } }]).respondWithTools([ok]);
    await runAgent("coach", deps(model), "Adapter.");
    const sent = model.calls[1]!.messages;
    const ids = sent.flatMap((m) => (m as AIMessage).tool_calls?.map((c) => c.id) ?? []);
    const results = sent.filter((m) => m.getType() === "tool").map((m) => (m as unknown as { tool_call_id: string }).tool_call_id);
    expect(ids.every((id) => results.includes(id!))).toBe(true);
  });

  it("Stratège qui omet revisionInstructions et sources (test E2E n°4) : réponse acceptée du premier coup, complétée par le serveur", async () => {
    const ok = { verdict: "ok", evidence: "conforme" };
    const critique = { coverage: ok, paces: ok, volume: ok, recovery: ok, key_sessions: ok, pain_rules: ok, sources: ok };
    const model = fakeModel().respondWithTools([{ name: "StrategistDecision", args: { critique, decision: "accepted", arbitration: "A.", rationale: "R." } }]);
    const { output } = await runAgent("strategist", deps(model), "Proposition du Coach : …");
    expect(model.callCount).toBe(1);
    expect(output).toMatchObject({ decision: "accepted", revisionInstructions: null, sources: [] });
  });

  it("réponses finales hors schéma répétées jusqu'au plafond : la trace garde les erreurs de format et les résultats d'outils", async () => {
    let model = fakeModel().respondWithTools([{ name: "get_goal", args: {} }]);
    for (let i = 0; i < MODEL_CALLS_PER_AGENT; i++) model = model.respondWithTools([{ name: "PlanProposal", args: { summary: `essai ${i}` } }]);
    const err = await runAgent("coach", deps(model), "Adapter.").catch((e: unknown) => e);
    expect(String((err as Error).message)).toContain("plafond");
    const trace = traceOf(err)!;
    expect(trace.formatErrors.length).toBeGreaterThanOrEqual(MODEL_CALLS_PER_AGENT - 2);
    expect(trace.formatErrors[0]).toMatch(/structured output/i);
    expect(trace.toolCalls[0]).toMatchObject({ name: "get_goal", result: expect.any(String) });
  });

  it("une erreur du modèle (ex. limite de débit) remonte à l'appelant", async () => {
    const model = fakeModel().respond(new Error("rate limit"));
    await expect(runAgent("analyst", deps(model), "Analyse")).rejects.toThrow("rate limit");
  });
});
