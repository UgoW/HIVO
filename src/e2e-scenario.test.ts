/**
 * Le scénario E2E (scripts/e2e.ts) déroulé en entier avec des modèles factices : vérifie qu'il ne plante pas, que ses contrôles
 * tournent et que le rapport est produit, avant que l'utilisateur ne le lance avec le vrai modèle (payant).
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeModel } from "langchain";
import { afterAll, describe, expect, it } from "vitest";
import { runE2E, SYNTHETIC_DOCUMENT, wrapLine } from "../scripts/e2e.js";
import { KnowledgeChunk } from "./modules/knowledge/knowledge.entity.js";
import { makePdf } from "./modules/knowledge/pdf-fixture.js";
import { FakeEmbeddings } from "./modules/knowledge/embeddings.js";
import { addDays, toLocalDay } from "./shared/time/days.js";
import { baseTestEnv, createTestApp } from "./test-utils.js";

describe("document synthétique du scénario", () => {
  it("indexé en entier : aucune phrase tronquée par la largeur de la page (test n°5)", async () => {
    const t = await createTestApp();
    try {
      const doc = await t.container.knowledge.ingestPdf(makePdf(SYNTHETIC_DOCUMENT.map((p) => p.flatMap((l) => wrapLine(l)))), "s.pdf");
      const text = (await t.dataSource.getRepository(KnowledgeChunk).findBy({ documentId: doc.id })).map((c) => c.text).join(" ").replace(/\s+/g, " ");
      for (const sentence of SYNTHETIC_DOCUMENT.flat()) expect(text).toContain(sentence);
    } finally {
      await t.close();
    }
  });
});

describe("scénario E2E (modèles factices)", () => {
  const dir = mkdtempSync(join(tmpdir(), "evo-e2e-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("prépare les données, enchaîne les 6 étapes, exécute les contrôles et écrit le rapport", async () => {
    Object.assign(process.env, baseTestEnv(), { CHECKPOINT_DB_PATH: ":memory:" });
    const analyst = fakeModel();
    const recovery = fakeModel();
    const coach = fakeModel();
    const strategist = fakeModel();
    // Étape A : le Coach factice propose un programme minimal (la course seule), le Stratège factice l'accepte ;
    // l'orchestrateur l'enregistre, ce qui permet aux étapes B à E de tourner.
    let raceDay = addDays(toLocalDay(new Date(), "Europe/Paris"), 70);
    while (new Date(`${raceDay}T00:00:00Z`).getUTCDay() !== 0) raceDay = addDays(raceDay, 1);
    const race = { day: raceDay, type: "race", title: "10 km", durationMin: null, distanceKm: 10, targetZone: 4, paceMinSecPerKm: 290, paceMaxSecPerKm: 300, instructions: null };
    const proposal = (changes: unknown[]) => ({ name: "PlanProposal", args: { baseVersion: null, summary: "S.", changes, rationale: "R.", tensions: [], responses: [], sources: [] } });
    const ok = { verdict: "ok", evidence: "conforme" };
    const decision = (d: string) => ({
      name: "StrategistDecision",
      args: { critique: { coverage: ok, paces: ok, volume: ok, recovery: ok, key_sessions: ok, pain_rules: ok, sources: ok }, decision: d, arbitration: "A.", rationale: "R.", revisionInstructions: null, sources: [] },
    });
    // Une séance facile par semaine jusqu'à la course (invariant de couverture), puis la course.
    const weekly = [];
    for (let d = addDays(toLocalDay(new Date(), "Europe/Paris"), 1); d < raceDay; d = addDays(d, 7)) {
      weekly.push({ op: "add", session: { day: d, type: "easy", title: "Footing", durationMin: 30, distanceKm: null, targetZone: 2, paceMinSecPerKm: null, paceMaxSecPerKm: null, instructions: null } });
    }
    coach.respondWithTools([proposal([...weekly, { op: "add", session: race }])]);
    strategist.respondWithTools([decision("accepted")]);
    for (let i = 0; i < 6; i++) {
      analyst.respondWithTools([{ name: "AnalysisReport", args: { summary: "S.", sessionAnalyses: [], trends: [], signals: [], profileUpdates: [], unavailableIndicators: [] } }]);
      recovery.respondWithTools([{ name: "RecoveryAssessment", args: { status: "orange", factors: [], maxIntensityZone: 3, forDays: 2, rationale: "R.", unavailableIndicators: [] } }]);
      if (i < 4) coach.respondWithTools([proposal([])]); // B, C, D et F (E utilise le Coach scripté)
      if (i < 5) strategist.respondWithTools([decision("rejected")]);
    }
    const models = { analyst, recovery, coach, strategist };

    const path = await runE2E({ dryRun: false, baseDir: dir, embeddings: new FakeEmbeddings(), modelFor: (a) => models[a] });
    const md = readFileSync(path, "utf8");
    const json = JSON.parse(readFileSync(path.replace(/\.md$/, ".json"), "utf8"));

    expect(json.preparation.every((c: { ok: boolean }) => c.ok)).toBe(true);
    expect(json.steps.map((s: { status: string }) => s.status)).toEqual(["done", "done", "done", "done", "done", "done"]);
    const a = json.steps[0].checks;
    expect(a.find((c: { label: string }) => c.label.startsWith("Programme proposé non vide")).ok).toBe(true);
    expect(a.find((c: { label: string }) => c.label.startsWith("Après validation")).ok).toBe(true);
    // Contrôles de fond : une seule séance (la course) ne garde pas le volume récent.
    expect(a.find((c: { label: string }) => c.label.startsWith("Volume de la 1re semaine")).ok).toBe(false);
    // B : l'horloge est avancée au 1er jour du programme (demain), où une séance est prévue.
    expect(json.steps[1].checks.find((c: { label: string }) => c.label.startsWith("Une séance était prévue")).ok).toBe(true);
    // C : la Récupération factice est « orange », donc ce contrôle réussit.
    expect(json.steps[2].checks[0]).toMatchObject({ ok: true });
    // E : le Stratège factice rejette tout ; le Coach scripté a bien été utilisé, et le contrôle de jugement échoue.
    const e = json.steps[4];
    expect(e.agents.find((x: { agent: string }) => x.agent === "coach").output.summary).toBe("Coach scripté (scénario E2E).");
    expect(e.checks[0].ok).toBe(false);
    expect(md).toContain("## E. Désaccord forcé");
    // F : la demande libre est enregistrée ; le Coach factice ne retire aucune séance, donc le contrôle du voyage dépend du programme.
    expect(json.steps[5].checks[0]).toMatchObject({ ok: true });
    // Le voyage commence sur une séance prévue (une séance par semaine dans le programme factice) ; le Coach factice ne la retire pas.
    expect(json.steps[5].checks[2]).toMatchObject({ ok: true });
    expect(json.steps[5].checks[3]).toMatchObject({ ok: false });
    expect(md).toContain("### Échanges Coach ↔ Stratège");
    expect(md).toContain("**coach** (tour 0)");
  }, 120_000);
});
