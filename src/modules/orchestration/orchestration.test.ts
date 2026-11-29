/**
 * Graphe d'orchestration testé avec un fakeModel par agent (D50) : aucun appel à l'API Anthropic.
 * Chaque test scripte les réponses de chaque agent, puis vérifie les embranchements, la pause, la reprise et la traçabilité.
 */
import { fakeModel } from "langchain";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp } from "../../test-utils.js";
import type { AgentName } from "../agents/agents.js";
import { CRITIQUE_CRITERIA } from "../agents/schemas.js";
import { Job, type AgentTrigger } from "../jobs/job.entity.js";
import type { PlanChangeOp, SessionInput } from "../training-plan/plan-changes.js";
import { Activity } from "../activities/activity.entity.js";
import { ATHLETE_PROFILE_ID, AthleteProfile } from "../athlete-profile/athlete-profile.entity.js";
import { GOAL_ID, Goal } from "../goal/goal.entity.js";
import { PainReport } from "../pain/pain-report.entity.js";
import { PlanChange } from "../training-plan/training-plan.entity.js";
import { AgentContribution, AgentRun } from "./agent-run.entity.js";
import type { RunEvent } from "./run-events.js";

const START = Date.parse("2026-01-12T08:00:00Z"); // lundi 12 janvier, 9 h à Paris
let clock = START;

type Fake = ReturnType<typeof fakeModel>;
let models: Record<AgentName, Fake>;
const resetModels = () => (models = { analyst: fakeModel(), recovery: fakeModel(), coach: fakeModel(), strategist: fakeModel() });

const session = (day: string, type: SessionInput["type"], durationMin: number): SessionInput => ({
  day, type, title: type, durationMin, distanceKm: null, targetZone: 2, paceMinSecPerKm: null, paceMaxSecPerKm: null, instructions: null,
});

/** Une séance par semaine du 19 janvier au 16 février : la création couvre chaque semaine jusqu'à la course du 1er mars (D78). */
const fillWeeks: PlanChangeOp[] = ["2026-01-20", "2026-01-27", "2026-02-03", "2026-02-10", "2026-02-17"].map((day) => ({ op: "add", session: session(day, "easy", 40) }));

/** Réponses structurées types, telles qu'un agent les produirait. */
const answers = {
  analyst: (summary = "Charge stable.") => ({ name: "AnalysisReport", args: { summary, sessionAnalyses: [], trends: [], signals: [], profileUpdates: [], unavailableIndicators: [] } }),
  recovery: (status: "green" | "orange" | "red" = "green") => ({
    name: "RecoveryAssessment",
    args: { status, factors: [], maxIntensityZone: status === "green" ? 5 : 3, forDays: 2, rationale: "R.", unavailableIndicators: [] },
  }),
  coach: (changes: PlanChangeOp[], baseVersion: number | null = 1, responses: { instruction: string; action: "applied" | "disputed"; justification: string }[] = []) => ({
    name: "PlanProposal",
    args: { baseVersion, summary: "S.", changes, rationale: "R.", tensions: [], responses, sources: [] },
  }),
  /** Décision du Stratège ; `problems` : critères de la grille notés « problem » (D72), les autres « ok ». */
  decision: (decision: "accepted" | "rejected" | "revise", revisionInstructions: string | null = null, problems: (typeof CRITIQUE_CRITERIA)[number][] = []) => ({
    name: "StrategistDecision",
    args: {
      critique: Object.fromEntries(CRITIQUE_CRITERIA.map((c) => [c, problems.includes(c) ? { verdict: "problem", evidence: `${c} incohérent` } : { verdict: "ok", evidence: "conforme" }])),
      decision,
      arbitration: "A.",
      rationale: "R.",
      revisionInstructions,
      sources: [],
    },
  }),
};

describe("orchestration multi-agents (LangGraph)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let easyRef: string;

  beforeAll(async () => {
    resetModels();
    t = await createTestApp({}, { now: () => new Date(clock), modelFor: (agent) => models[agent] });
  });
  afterAll(() => t.close());

  beforeEach(async () => {
    clock = START;
    resetModels();
    for (const table of ["agent_contributions", "agent_runs", "jobs", "plan_changes", "training_plans", "goal"]) await t.dataSource.query(`DELETE FROM ${table}`);
    // Programme de départ (version 1) : semaine du 19 janvier, 200 min.
    await t.container.plans.commit({
      baseVersion: null,
      changes: [
        { op: "add", session: session("2026-01-19", "easy", 45) },
        { op: "add", session: session("2026-01-21", "intervals", 60) },
        { op: "add", session: session("2026-01-23", "easy", 50) },
        { op: "add", session: session("2026-01-25", "long", 45) },
      ],
      reason: "départ",
      today: "2026-01-12",
      approved: true,
    });
    easyRef = (await t.container.plans.currentPlan()).sessions.find((s) => s.day === "2026-01-23")!.ref;
  });

  /** Met en file une exécution et vide la file ; renvoie l'exécution enregistrée. */
  async function runOnce(triggers: AgentTrigger[] = ["daily_recovery"]) {
    const job = await t.container.queue.requestAgentRun(triggers);
    await t.container.runner.drain();
    return t.dataSource.getRepository(AgentRun).findOneByOrFail({ jobId: job.id });
  }
  const minorChange: PlanChangeOp[] = [{ op: "update", ref: "", fields: { durationMin: 55 } }]; // +5 min sur 200 : petit ajustement
  const majorChange = (): PlanChangeOp[] => [{ op: "update", ref: easyRef, fields: { durationMin: 100 } }]; // +50 min : +25 %
  const withRef = (c: PlanChangeOp[]) => c.map((x) => (x.op === "update" ? { ...x, ref: easyRef } : x));

  it("Analyste et Récupération en parallèle, puis Coach, puis Stratège ; les résultats sont transmis et tracés", async () => {
    const events: RunEvent[] = [];
    models.analyst.respondWithTools([answers.analyst("Analyse : charge stable, aucune alerte.")]);
    models.recovery.respondWithTools([answers.recovery("orange")]);
    models.coach.respondWithTools([answers.coach([])]);
    models.strategist.respondWithTools([answers.decision("rejected")]);

    // On capte les événements de l'exécution dès sa création.
    const origEmit = t.container.events.emit;
    t.container.events.emit = (runId, e) => {
      events.push(e);
      origEmit(runId, e);
    };
    const run = await runOnce();
    t.container.events.emit = origEmit;

    expect(run).toMatchObject({ status: "completed", outcome: "no_change", resultVersion: null });
    // Ordre : load_context, puis les deux agents en parallèle (tous deux démarrés avant la fin de l'un ou l'autre), puis Coach et Stratège.
    const started = events.filter((e) => e.type === "node_started").map((e) => (e as { node: string }).node);
    expect(started.slice(0, 1)).toEqual(["load_context"]);
    expect(new Set(started.slice(1, 3))).toEqual(new Set(["analyst", "recovery"]));
    expect(started.slice(3)).toEqual(["coach", "strategist"]);
    const firstFinish = events.findIndex((e) => e.type === "node_finished" && ["analyst", "recovery"].includes((e as { node: string }).node));
    const bothStarted = events.findIndex((e, i) => i > 0 && e.type === "node_started" && (e as { node: string }).node === started[2]);
    expect(bothStarted).toBeLessThan(firstFinish);

    // Le Coach a reçu le rapport de l'Analyste et l'évaluation de la Récupération (orchestration explicite).
    const coachRequest = String(models.coach.calls[0]!.messages.find((m) => m.getType() === "human")!.content);
    expect(coachRequest).toContain("Analyse : charge stable, aucune alerte.");
    expect(coachRequest).toContain('"status": "orange"');

    const contributions = await t.dataSource.getRepository(AgentContribution).find({ where: { runId: run.id } });
    expect(contributions.map((c) => c.agent).sort()).toEqual(["analyst", "coach", "recovery", "strategist"]);
    expect(await t.dataSource.getRepository(Job).findOneByOrFail({ type: "agent_run" })).toMatchObject({ status: "done" });
  });

  it("petit ajustement : le Stratège accepte, l'orchestrateur enregistre la proposition du Coach (D34, D71), nouvelle version tracée", async () => {
    models.analyst.respondWithTools([answers.analyst()]);
    models.recovery.respondWithTools([answers.recovery()]);
    models.coach.respondWithTools([answers.coach(withRef(minorChange))]);
    models.strategist.respondWithTools([answers.decision("accepted")]);

    const run = await runOnce();
    expect(run).toMatchObject({ status: "completed", outcome: "committed", resultVersion: 2 });
    const change = await t.dataSource.getRepository(PlanChange).findOneByOrFail({ toVersion: 2 });
    expect(change).toMatchObject({ classification: "minor", approvedByUser: false, agentRunId: run.id });
  });

  describe("changement important : pause en attente de validation (D34, D38)", () => {
    async function pausedRun() {
      models.analyst.respondWithTools([answers.analyst()]);
      models.recovery.respondWithTools([answers.recovery()]);
      models.coach.respondWithTools([answers.coach(majorChange())]);
      models.strategist.respondWithTools([answers.decision("accepted")]);
      return runOnce();
    }

    it("la pause termine la tâche et libère le verrou (correction 1) ; rien n'est écrit", async () => {
      const run = await pausedRun();
      expect(run.status).toBe("awaiting_approval");
      expect(run.pending).toMatchObject({ baseVersion: 1, changes: majorChange() });
      expect((await t.container.plans.currentPlan()).version).toBe(1);
      expect(await t.dataSource.getRepository(Job).findOneByOrFail({ type: "agent_run" })).toMatchObject({ status: "done" });

      const pending = await request(t.app).get("/api/v1/agent-runs/pending");
      expect(pending.body.map((r: AgentRun) => r.id)).toEqual([run.id]);
    });

    it("une autre exécution peut démarrer pendant la pause", async () => {
      await pausedRun();
      resetModels();
      models.analyst.respondWithTools([answers.analyst()]);
      models.recovery.respondWithTools([answers.recovery()]);
      models.coach.respondWithTools([answers.coach([])]);
      models.strategist.respondWithTools([answers.decision("rejected")]);
      const second = await runOnce(["new_activity"]);
      expect(second.status).toBe("completed");
    });

    it("validation : le changement est enregistré (version 2, approuvé par le coureur)", async () => {
      const run = await pausedRun();
      const res = await request(t.app).post(`/api/v1/agent-runs/${run.id}/approve`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: "completed", outcome: "approved", resultVersion: 2 });
      expect(await t.dataSource.getRepository(PlanChange).findOneByOrFail({ toVersion: 2 })).toMatchObject({ classification: "major", approvedByUser: true });
      // Une seconde validation est refusée.
      expect((await request(t.app).post(`/api/v1/agent-runs/${run.id}/approve`)).status).toBe(409);
    });

    it("refus : rien n'est écrit", async () => {
      const run = await pausedRun();
      const res = await request(t.app).post(`/api/v1/agent-runs/${run.id}/reject`);
      expect(res.body).toMatchObject({ status: "rejected_by_user", outcome: "rejected_by_user" });
      expect((await t.container.plans.currentPlan()).version).toBe(1);
    });

    it("proposition périmée : si le programme a changé pendant la pause, la validation répond 409 et l'exécution expire (correction 1)", async () => {
      const run = await pausedRun();
      await t.container.plans.commit({ baseVersion: 1, changes: withRef(minorChange), reason: "autre exécution", today: "2026-01-12", approved: false });
      const res = await request(t.app).post(`/api/v1/agent-runs/${run.id}/approve`);
      expect(res.status).toBe(409);
      expect(await t.dataSource.getRepository(AgentRun).findOneByOrFail({ id: run.id })).toMatchObject({ status: "expired", outcome: "expired" });
      expect((await t.container.plans.currentPlan()).version).toBe(2); // seule l'autre modification est appliquée
    });
  });

  it("au plus 2 révisions (D37) : le Coach est sollicité 3 fois, puis l'exécution s'arrête sans modification", async () => {
    models.analyst.respondWithTools([answers.analyst()]);
    models.recovery.respondWithTools([answers.recovery("red")]);
    for (let i = 0; i < 3; i++) {
      models.coach.respondWithTools([answers.coach(majorChange())]);
      models.strategist.respondWithTools([answers.decision("revise", `Réduis l'intensité (tour ${i + 1})`)]);
    }
    const run = await runOnce();
    expect(run).toMatchObject({ status: "completed", outcome: "revision_limit" });
    expect(models.coach.callCount).toBe(3);
    expect(models.strategist.callCount).toBe(3);
    // Les consignes du Stratège sont transmises au Coach au tour suivant.
    expect(String(models.coach.calls[1]!.messages.find((m) => m.getType() === "human")!.content)).toContain("Réduis l'intensité (tour 1)");
    expect(String(models.strategist.calls[2]!.messages.find((m) => m.getType() === "human")!.content)).toContain("Dernier tour");
    const rounds = (await t.dataSource.getRepository(AgentContribution).find({ where: { runId: run.id, agent: "coach" } })).map((c) => c.round).sort();
    expect(rounds).toEqual([0, 1, 2]);
  });

  it("reprise après un échec (D43) : seuls les nœuds non terminés sont rejoués", async () => {
    models.analyst.respondWithTools([answers.analyst()]);
    models.recovery.respondWithTools([answers.recovery()]);
    models.coach.respond(new Error("surcharge temporaire de l'API")).respondWithTools([answers.coach([])]);
    models.strategist.respondWithTools([answers.decision("rejected")]);

    await t.container.queue.requestAgentRun(["daily_recovery"]);
    await t.container.runner.drain(); // 1re tentative : échec dans le Coach
    let [run] = await t.dataSource.getRepository(AgentRun).find();
    expect(run!.status).toBe("running");
    expect(await t.dataSource.getRepository(Job).findOneByOrFail({ type: "agent_run" })).toMatchObject({ status: "queued", attempts: 1 });

    clock += 60_000; // délai avant nouvelle tentative
    await t.container.runner.drain();
    [run] = await t.dataSource.getRepository(AgentRun).find();
    expect(run).toMatchObject({ status: "completed", outcome: "no_change" });
    expect(models.analyst.callCount).toBe(1); // pas rejoué
    expect(models.recovery.callCount).toBe(1);
    expect(models.coach.callCount).toBe(2);
  });

  it("agent en échec (plafond d'appels) : sa trace est enregistrée (appels d'outils, tokens) pour comprendre l'échec", async () => {
    models.analyst.respondWithTools([answers.analyst()]);
    models.recovery.respondWithTools([answers.recovery()]);
    for (let i = 0; i < 14; i++) models.coach.respondWithTools([{ name: "get_goal", args: {} }]);
    await t.container.queue.requestAgentRun(["daily_recovery"]);
    await t.container.runner.drain();
    const failed = await t.dataSource.getRepository(AgentContribution).findOneByOrFail({ agent: "coach" });
    expect(failed.output).toEqual({ error: expect.stringContaining("plafond de 12 appels") });
    expect(failed.toolCalls.length).toBe(12);
    expect(failed.usage.modelCalls).toBe(12);
  });

  it("deux agents parallèles en échec : le message réunit leurs erreurs (au lieu du message générique de LangGraph)", async () => {
    models.analyst = fakeModel().alwaysThrow(new Error("ANTHROPIC_API_KEY manquante"));
    models.recovery = fakeModel().alwaysThrow(new Error("ANTHROPIC_API_KEY manquante"));
    await t.container.queue.requestAgentRun(["daily_recovery"]);
    await t.container.runner.drain();
    expect((await t.dataSource.getRepository(Job).findOneByOrFail({ type: "agent_run" })).error).toBe("ANTHROPIC_API_KEY manquante");
  });

  it("échec définitif après 3 tentatives : exécution en échec, avec le message", async () => {
    models.analyst = fakeModel().alwaysThrow(new Error("ANTHROPIC_API_KEY manquante"));
    // La Récupération tourne en parallèle : interrompue par l'échec de l'Analyste, elle est rejouée à chaque tentative.
    for (let i = 0; i < 3; i++) models.recovery.respondWithTools([answers.recovery()]);
    await t.container.queue.requestAgentRun(["daily_recovery"]);
    for (let i = 0; i < 3; i++) {
      await t.container.runner.drain();
      clock += 10 * 60_000;
    }
    const [run] = await t.dataSource.getRepository(AgentRun).find();
    expect(run).toMatchObject({ status: "failed", error: "ANTHROPIC_API_KEY manquante" });
  });

  describe("suivi en direct par SSE (D45)", () => {
    const parse = (text: string) =>
      text
        .split("\n\n")
        .filter((b) => b.startsWith("event:"))
        .map((b) => ({ event: b.split("\n")[0]!.slice(7), data: JSON.parse(b.split("\n")[1]!.slice(6)) }));

    it("en direct : instantané, puis chaque nœud, puis la pause ; le flux se ferme ensuite", async () => {
      models.analyst.respondWithTools([answers.analyst()]);
      models.recovery.respondWithTools([answers.recovery()]);
      models.coach.respondWithTools([answers.coach(majorChange())]);
      models.strategist.respondWithTools([answers.decision("accepted")]);

      // On crée l'exécution sans la lancer, on ouvre le flux, puis on lance l'exécution.
      await t.container.queue.requestAgentRun(["weekly_planning"]);
      const claimed = (await t.container.queue.claimNext(["agent_run"]))!;
      const created = await t.container.orchestrator.prepare(claimed);
      const sse = request(t.app).get(`/api/v1/agent-runs/${created.id}/events`).buffer(true).parse((res, cb) => {
        let body = "";
        res.on("data", (c: Buffer) => (body += c.toString()));
        res.on("end", () => cb(null, body));
      });
      const ssePromise = sse.then((r) => r); // envoie la requête
      await new Promise((r) => setTimeout(r, 50)); // le temps que le serveur s'abonne
      await t.container.orchestrator.runForJob(claimed, created);
      const res = await ssePromise;

      expect(res.headers["content-type"]).toContain("text/event-stream");
      const events = parse(res.body as string);
      expect(events[0]).toMatchObject({ event: "snapshot", data: { status: "running" } });
      expect(events.at(-1)).toMatchObject({ event: "awaiting_approval" });
      expect(events.filter((e) => e.event === "node_finished").map((e) => e.data.node)).toEqual(expect.arrayContaining(["analyst", "recovery", "coach", "strategist"]));
    });

    it("exécution déjà terminée : instantané seul, puis fermeture", async () => {
      models.analyst.respondWithTools([answers.analyst()]);
      models.recovery.respondWithTools([answers.recovery()]);
      models.coach.respondWithTools([answers.coach([])]);
      models.strategist.respondWithTools([answers.decision("rejected")]);
      const run = await runOnce();
      const res = await request(t.app).get(`/api/v1/agent-runs/${run.id}/events`);
      expect(parse(res.text)).toEqual([{ event: "snapshot", data: { status: "completed", outcome: "no_change", contributions: expect.any(Array) } }]);
    });
  });

  it("création sans séance race : renvoyée au Coach avec l'invariant à corriger (test E2E n°2)", async () => {
    await t.dataSource.query("DELETE FROM plan_changes");
    await t.dataSource.query("DELETE FROM training_plans");
    await t.dataSource.transaction((m) => m.save(Goal, { id: GOAL_ID, name: "10 km", raceDay: "2026-03-01", distanceM: 10_000, targetTimeSec: null }));
    const oneWeek: PlanChangeOp[] = [{ op: "add", session: session("2026-01-13", "easy", 40) }];
    const full: PlanChangeOp[] = [...oneWeek, ...fillWeeks, { op: "add", session: { ...session("2026-03-01", "race", 50), targetZone: 4 } }];
    models.analyst.respondWithTools([answers.analyst()]);
    models.recovery.respondWithTools([answers.recovery()]);
    models.coach.respondWithTools([answers.coach(oneWeek, null)]).respondWithTools([answers.coach(full, null)]);
    models.strategist.respondWithTools([answers.decision("accepted")]).respondWithTools([answers.decision("accepted")]);
    const run = await runOnce(["goal_changed"]);
    expect(run).toMatchObject({ status: "awaiting_approval", pending: { changes: full } });
    expect(String(models.coach.calls[1]!.messages.find((m) => m.getType() === "human")!.content)).toContain("exactement une séance race, le jour de la course (2026-03-01)");
  });

  it("de bout en bout (D40) : PUT /goal → programme initial construit, en attente de validation, puis validé en version 1", async () => {
    await t.dataSource.query("DELETE FROM plan_changes");
    await t.dataSource.query("DELETE FROM training_plans");
    // Programme conforme aux règles de prévention : sortie longue à 29 % du volume de sa semaine (50 / 170 min).
    const initial: PlanChangeOp[] = [
      { op: "add", session: session("2026-01-13", "easy", 40) },
      { op: "add", session: session("2026-01-14", "easy", 40) },
      { op: "add", session: session("2026-01-16", "easy", 40) },
      { op: "add", session: session("2026-01-17", "long", 50) },
      // Invariants de structure : une séance chaque semaine, puis une séance race le jour de la course.
      ...fillWeeks,
      { op: "add", session: { ...session("2026-03-01", "race", 50), targetZone: 4 } },
    ];
    models.analyst.respondWithTools([answers.analyst()]);
    models.recovery.respondWithTools([answers.recovery()]);
    models.coach.respondWithTools([{ name: "get_goal", args: {} }]).respondWithTools([answers.coach(initial, null)]);
    models.strategist.respondWithTools([answers.decision("accepted")]);

    const goal = await request(t.app).put("/api/v1/goal").send({ name: "10 km de Lyon", raceDay: "2026-03-01", distanceKm: 10, targetTimeSec: null });
    expect(goal.status).toBe(202);
    await t.container.runner.drain();

    const run = await t.dataSource.getRepository(AgentRun).findOneByOrFail({ jobId: goal.body.agentRunJobId });
    expect(run).toMatchObject({ status: "awaiting_approval", triggers: ["goal_changed"] });
    // Le Coach a lu l'objectif avec son outil, et la demande mentionnait la raison goal_changed.
    expect(String(models.coach.calls[1]!.messages.find((m) => m.getType() === "tool")!.content)).toContain("10 km de Lyon");
    expect(String(models.coach.calls[0]!.messages.find((m) => m.getType() === "human")!.content)).toContain("construire (ou reconstruire) le programme");

    // Aperçu structuré du programme proposé, au même format que GET /plan.
    const detail = await request(t.app).get(`/api/v1/agent-runs/${run.id}`);
    expect(detail.body.plan.current).toEqual({ version: null, sessions: [] });
    expect(detail.body.plan.proposed.sessions.map((x: { day: string; type: string }) => [x.day, x.type])).toEqual([
      ["2026-01-13", "easy"], ["2026-01-14", "easy"], ["2026-01-16", "easy"], ["2026-01-17", "long"],
      ...fillWeeks.map((c) => [(c as { session: SessionInput }).session.day, "easy"]),
      ["2026-03-01", "race"],
    ]);
    expect(detail.body.plan.proposed.sessions[0]).toEqual(expect.objectContaining({ ref: expect.any(String), durationMin: 40, targetZone: 2, status: "planned" }));

    const approved = await request(t.app).post(`/api/v1/agent-runs/${run.id}/approve`);
    expect(approved.body).toMatchObject({ status: "completed", outcome: "approved", resultVersion: 1 });
    expect((await request(t.app).get("/api/v1/plan")).body.sessions).toHaveLength(5 + fillWeeks.length);
  });

  /** Déclare une douleur modérée (5/10, genou) : sur 7 jours, seulement easy/recovery en zone 2 et 45 min au plus. */
  const declareModeratePain = () => request(t.app).post("/api/v1/pain").send({ bodyArea: "genou", intensity: 5, note: null });
  const intervalsTomorrow: PlanChangeOp[] = [{ op: "add", session: { ...session("2026-01-13", "intervals", 40), targetZone: 4 } }];
  const easyTomorrow: PlanChangeOp[] = [{ op: "add", session: session("2026-01-13", "recovery", 30) }];

  it("règle de prévention enfreinte (D57, D58) : renvoi automatique au Coach avec la règle à corriger, puis enregistrement", async () => {
    await declareModeratePain();
    models.analyst.respondWithTools([answers.analyst()]);
    models.recovery.respondWithTools([answers.recovery("orange")]);
    models.coach.respondWithTools([answers.coach(intervalsTomorrow)]).respondWithTools([answers.coach(easyTomorrow)]);
    models.strategist
      .respondWithTools([answers.decision("accepted")])
      .respondWithTools([answers.decision("accepted")]);

    const run = await runOnce(["pain_reported"]);
    // Proposition corrigée et conforme ; elle ajoute une séance dans une semaine vide : changement important (D38), en attente.
    expect(run).toMatchObject({ status: "awaiting_approval", pending: { changes: easyTomorrow } });
    const secondCoachRequest = String(models.coach.calls[1]!.messages.find((m) => m.getType() === "human")!.content);
    expect(secondCoachRequest).toContain("règles de prévention des blessures enfreintes");
    expect(secondCoachRequest).toContain("2026-01-13 : seules des séances easy/recovery");
    await t.dataSource.query("DELETE FROM pain_reports");
  });

  it("règle toujours enfreinte après 2 révisions : arrêt sans modification (rules_violation)", async () => {
    await declareModeratePain();
    models.analyst.respondWithTools([answers.analyst()]);
    models.recovery.respondWithTools([answers.recovery()]);
    for (let i = 0; i < 3; i++) {
      models.coach.respondWithTools([answers.coach(intervalsTomorrow)]);
      models.strategist.respondWithTools([answers.decision("accepted")]);
    }
    const run = await runOnce(["pain_reported"]);
    expect(run).toMatchObject({ status: "completed", outcome: "rules_violation", resultVersion: null });
    expect((await t.container.plans.currentPlan()).version).toBe(1);
    await t.dataSource.query("DELETE FROM pain_reports");
  });

  it("douleur déclarée (D58) : POST /pain lance une exécution ; une validation devenue contraire aux règles est refusée (409)", async () => {
    // Un changement important est en attente…
    const intense: PlanChangeOp[] = [{ op: "add", session: { ...session("2026-01-13", "intervals", 60), targetZone: 4 } }, ...majorChange()];
    models.analyst.respondWithTools([answers.analyst()]);
    models.recovery.respondWithTools([answers.recovery()]);
    models.coach.respondWithTools([answers.coach(intense)]);
    models.strategist.respondWithTools([answers.decision("accepted")]);
    const run = await runOnce();
    expect(run.status).toBe("awaiting_approval");

    // … puis le coureur déclare une douleur au genou (5/10) : le fractionné de demain n'est plus permis.
    const pain = await request(t.app).post("/api/v1/pain").send({ bodyArea: "genou", intensity: 5, note: "après la sortie" });
    expect(pain.status).toBe(201);
    expect(pain.body.agentRunJobId).toEqual(expect.any(String));
    const approve = await request(t.app).post(`/api/v1/agent-runs/${run.id}/approve`);
    expect(approve.status).toBe(409);
    expect(approve.body.detail).toMatch(/règles de prévention/);
    expect((await t.container.plans.currentPlan()).version).toBe(1);

    // Résoudre la douleur relance les agents.
    const resolved = await request(t.app).post(`/api/v1/pain/${pain.body.report.id}/resolve`);
    expect(resolved.body.report.resolvedDay).toBe("2026-01-12");
    expect((await request(t.app).post(`/api/v1/pain/${pain.body.report.id}/resolve`)).status).toBe(409);
    await t.dataSource.query("DELETE FROM pain_reports");
  });

  describe("débat entre le Stratège et le Coach (D71 à D73)", () => {
    const humanOf = (m: Fake, i: number) => String(m.calls[i]!.messages.find((x) => x.getType() === "human")!.content);

    it("accepted malgré un « problem » dans la critique : révision forcée, les problèmes sont transmis au Coach", async () => {
      models.analyst.respondWithTools([answers.analyst()]);
      models.recovery.respondWithTools([answers.recovery()]);
      models.coach.respondWithTools([answers.coach(withRef(minorChange))]).respondWithTools([answers.coach(withRef(minorChange))]);
      models.strategist.respondWithTools([answers.decision("accepted", null, ["paces"])]).respondWithTools([answers.decision("accepted")]);
      const run = await runOnce();
      expect(run).toMatchObject({ status: "completed", outcome: "committed", resultVersion: 2 });
      expect(models.coach.callCount).toBe(2);
      expect(humanOf(models.coach, 1)).toContain("paces : paces incohérent");
      // Au tour 1, le Coach reçoit sa proposition précédente.
      expect(humanOf(models.coach, 1)).toContain("Ta proposition précédente");
    });

    it("le Coach conteste une consigne : sa réponse et la consigne d'origine sont transmises au Stratège", async () => {
      models.analyst.respondWithTools([answers.analyst()]);
      models.recovery.respondWithTools([answers.recovery()]);
      models.coach
        .respondWithTools([answers.coach([])])
        .respondWithTools([answers.coach([], 1, [{ instruction: "Supprime le fractionné", action: "disputed", justification: "Récupération verte, ACWR optimal" }])]);
      models.strategist.respondWithTools([answers.decision("revise", "Supprime le fractionné")]).respondWithTools([answers.decision("rejected")]);
      await runOnce();
      const second = humanOf(models.strategist, 1);
      expect(second).toContain("Tes consignes au tour précédent :\nSupprime le fractionné");
      expect(second).toContain('"action": "disputed"');
      expect(second).toContain("Récupération verte, ACWR optimal");
    });

    it("dernier tour : accepted avec un problème restant → enregistré pour validation, problème signalé avec la proposition", async () => {
      models.analyst.respondWithTools([answers.analyst()]);
      models.recovery.respondWithTools([answers.recovery()]);
      for (let i = 0; i < 3; i++) {
        models.coach.respondWithTools([answers.coach(majorChange())]);
        models.strategist.respondWithTools([answers.decision("accepted", null, ["volume"])]);
      }
      const run = await runOnce();
      expect(models.coach.callCount).toBe(3);
      expect(run).toMatchObject({ status: "awaiting_approval", pending: { openIssues: ["volume : volume incohérent"] } });
    });

    it("le Stratège reçoit les vérifications du serveur (brouillon, programme résultant, allures, volume) sans appeler d'outil", async () => {
      models.analyst.respondWithTools([answers.analyst()]);
      models.recovery.respondWithTools([answers.recovery()]);
      models.coach.respondWithTools([answers.coach(withRef(minorChange))]);
      models.strategist.respondWithTools([answers.decision("rejected")]);
      await runOnce();
      const req = humanOf(models.strategist, 0);
      expect(req).toContain("Vérifications du serveur");
      expect(req).toMatch(/"draft": \{\s+"valid": true/);
      expect(req).toContain('"programAfterProposal"');
      expect(req).toContain('"weeklyVolumeRun"');
    });

    it("Stratège sans outil d'écriture (D71) : aucun agent ne peut enregistrer le programme lui-même", async () => {
      const { AGENT_TOOLS } = await import("../agents/agents.js");
      expect(Object.values(AGENT_TOOLS).flat()).not.toContain("commit_plan_version");
      expect(Object.keys(t.container.tools)).not.toContain("commit_plan_version");
    });
  });

  it("allègement avec une douleur active (D74) : sortie longue retirée sans attendre la validation", async () => {
    await t.dataSource.transaction((m) => m.save(PainReport, { bodyArea: "genou", intensity: 2, note: null, reportedDay: "2026-01-12", resolvedDay: null }));
    const longRef = (await t.container.plans.currentPlan()).sessions.find((x) => x.type === "long")!.ref;
    models.analyst.respondWithTools([answers.analyst()]);
    models.recovery.respondWithTools([answers.recovery("orange")]);
    models.coach.respondWithTools([answers.coach([{ op: "remove", ref: longRef }])]);
    models.strategist.respondWithTools([answers.decision("accepted")]);
    const run = await runOnce(["pain_reported"]);
    expect(run).toMatchObject({ status: "completed", outcome: "committed", resultVersion: 2 });
    expect(await t.dataSource.getRepository(PlanChange).findOneByOrFail({ toVersion: 2 })).toMatchObject({ classification: "major", approvedByUser: false });
    await t.dataSource.query("DELETE FROM pain_reports");
  });

  it("mémoire (D75) : la décision de l'exécution précédente est transmise aux agents de la suivante", async () => {
    models.analyst.respondWithTools([answers.analyst()]);
    models.recovery.respondWithTools([answers.recovery()]);
    models.coach.respondWithTools([answers.coach([])]);
    models.strategist.respondWithTools([{ ...answers.decision("rejected"), args: { ...answers.decision("rejected").args, rationale: "Semaine déjà équilibrée." } }]);
    await runOnce();
    resetModels();
    models.analyst.respondWithTools([answers.analyst()]);
    models.recovery.respondWithTools([answers.recovery()]);
    models.coach.respondWithTools([answers.coach([])]);
    models.strategist.respondWithTools([answers.decision("rejected")]);
    await runOnce(["weekly_planning"]);
    const request = String(models.analyst.calls[0]!.messages.find((x) => x.getType() === "human")!.content);
    expect(request).toContain("Décisions récentes :");
    expect(request).toContain("décision du Stratège rejected — Semaine déjà équilibrée.");
    // Planification : la semaine visée est explicite (D76).
    expect(request).toContain("Semaine à planifier : du lundi 2026-01-19 au dimanche 2026-01-25.");
  });

  describe("incohérences corrigées (D84 à D88)", () => {
    const humanOf = (m: Fake, i: number) => String(m.calls[i]!.messages.find((x) => x.getType() === "human")!.content);

    it("D84 : une séance au-dessus de la zone maximale de la Récupération renvoie la proposition au Coach", async () => {
      const z4Tomorrow: PlanChangeOp[] = [{ op: "add", session: { ...session("2026-01-13", "intervals", 40), targetZone: 4 } }];
      const z2Tomorrow: PlanChangeOp[] = [{ op: "add", session: session("2026-01-13", "easy", 30) }];
      models.analyst.respondWithTools([answers.analyst()]);
      models.recovery.respondWithTools([{ ...answers.recovery("orange"), args: { ...answers.recovery("orange").args, maxIntensityZone: 2, forDays: 2 } }]);
      models.coach.respondWithTools([answers.coach(z4Tomorrow)]).respondWithTools([answers.coach(z2Tomorrow)]);
      models.strategist.respondWithTools([answers.decision("accepted")]).respondWithTools([answers.decision("accepted")]);
      const run = await runOnce();
      expect(humanOf(models.coach, 1)).toMatch(/2026-01-13 : « intervals » en zone 4, au-dessus de la zone 2 conseillée par la Récupération/);
      expect(run.status).toBe("awaiting_approval"); // la séance ajoutée rend le changement important
      expect(run.pending!.changes).toEqual(z2Tomorrow);
    });

    it("D87 : en révision, le Coach n'envoie que ses corrections ; le code fusionne, le Stratège voit et le serveur enregistre la version complète", async () => {
      const sessions = (await t.container.plans.currentPlan()).sessions;
      const monday = sessions.find((x) => x.day === "2026-01-19")!.ref;
      const a: PlanChangeOp = { op: "update", ref: easyRef, fields: { durationMin: 55 } };
      const b: PlanChangeOp = { op: "update", ref: monday, fields: { durationMin: 50 } };
      const c: PlanChangeOp = { op: "update", ref: monday, fields: { instructions: "Footing en aisance respiratoire." } };
      models.analyst.respondWithTools([answers.analyst()]);
      models.recovery.respondWithTools([answers.recovery()]);
      models.coach.respondWithTools([answers.coach([a, b])]).respondWithTools([{ ...answers.coach([c]), args: { ...answers.coach([c]).args, dropPrevious: [1] } }]);
      models.strategist.respondWithTools([answers.decision("revise", "Ne rallonge pas le lundi.")]).respondWithTools([answers.decision("accepted")]);
      const run = await runOnce();
      expect(humanOf(models.coach, 1)).toContain('"n": 1');
      expect(humanOf(models.strategist, 1)).toContain("Footing en aisance respiratoire.");
      expect(run).toMatchObject({ status: "completed", outcome: "committed", resultVersion: 2 });
      expect((await t.dataSource.getRepository(PlanChange).findOneByOrFail({ toVersion: 2 })).changes).toEqual([a, c]);
      // La contribution du Coach garde ce qu'il a réellement envoyé : la correction seule.
      const round1 = await t.dataSource.getRepository(AgentContribution).findOneByOrFail({ runId: run.id, agent: "coach", round: 1 });
      expect(round1.output).toMatchObject({ changes: [c], dropPrevious: [1] });
    });

    it("D87 : dropPrevious omis dans la réponse finale → repris du dernier brouillon validé (rien n'est perdu)", async () => {
      const sessions = (await t.container.plans.currentPlan()).sessions;
      const monday = sessions.find((x) => x.day === "2026-01-19")!.ref;
      const a: PlanChangeOp = { op: "update", ref: easyRef, fields: { durationMin: 55 } };
      const b: PlanChangeOp = { op: "update", ref: monday, fields: { durationMin: 50 } };
      const c: PlanChangeOp = { op: "update", ref: monday, fields: { instructions: "Footing en aisance respiratoire." } };
      models.analyst.respondWithTools([answers.analyst()]);
      models.recovery.respondWithTools([answers.recovery()]);
      models.coach
        .respondWithTools([answers.coach([a, b])])
        .respondWithTools([{ name: "draft_plan_changes", args: { changes: [c], dropPrevious: [1] } }])
        .respondWithTools([answers.coach([c])]); // réponse finale sans dropPrevious
      models.strategist.respondWithTools([answers.decision("revise", "Ne rallonge pas le lundi.")]).respondWithTools([answers.decision("accepted")]);
      const run = await runOnce();
      expect(run).toMatchObject({ outcome: "committed" });
      expect((await t.dataSource.getRepository(PlanChange).findOneByOrFail({ toVersion: 2 })).changes).toEqual([a, c]);
    });

    it("D86 : la mise à jour du profil par l'Analyste est différée, puis appliquée à la décision finale", async () => {
      await t.dataSource.transaction(async (m) => {
        await m.save(AthleteProfile, { id: ATHLETE_PROFILE_ID, sex: "male", maxHr: 186, restingHr: 50, vo2Max: null });
        await m.save(Activity, { source: "fit", externalId: "max", sport: "running", startTime: new Date("2026-01-10T08:00:00Z"), durationSec: 1800, maxHr: 190 });
      });
      models.analyst.respondWithTools([{ name: "update_athlete_profile", args: { maxHr: 190, reason: "FC max observée 190" } }]).respondWithTools([answers.analyst()]);
      models.recovery.respondWithTools([answers.recovery()]);
      models.coach.respondWithTools([answers.coach([])]);
      models.strategist.respondWithTools([answers.decision("rejected")]);
      try {
        await runOnce();
        const toolResult = JSON.parse(String(models.analyst.calls[1]!.messages.find((x) => x.getType() === "tool")!.content));
        expect(toolResult).toMatchObject({ applied: { maxHr: 190 }, deferred: true });
        expect((await t.dataSource.getRepository(AthleteProfile).findOneByOrFail({ id: ATHLETE_PROFILE_ID })).maxHr).toBe(190);
      } finally {
        await t.dataSource.query("DELETE FROM activities");
        await t.dataSource.query("DELETE FROM athlete_profile");
      }
    });

    it("D88 : le brouillon du Coach contient le résumé du programme obtenu", async () => {
      const r = (await t.container.tools.draft_plan_changes.run({ changes: [{ op: "update", ref: easyRef, fields: { durationMin: 55 } }] }, { agentRunId: null })) as {
        program: { sessions: number; plannedMinutesPerWeek: Record<string, number> };
      };
      expect(r.program).toMatchObject({ sessions: 4, plannedMinutesPerWeek: { "2026-01-19": 205 } });
    });
  });

  describe("demande libre du coureur (D90)", () => {
    const post = (body: object) => request(t.app).post("/api/v1/agent-runs").send(body);

    it("POST /agent-runs : exécution user_request, message transmis aux 4 agents, enregistré sur l'exécution", async () => {
      models.analyst.respondWithTools([answers.analyst()]);
      models.recovery.respondWithTools([answers.recovery()]);
      models.coach.respondWithTools([answers.coach([])]);
      models.strategist.respondWithTools([answers.decision("rejected")]);
      models.analyst = fakeModel().respondWithTools([{ name: "get_pain_reports", args: {} }]).respondWithTools([answers.analyst()]);
      const res = await post({ message: "Je pars en vacances du 20 au 25 janvier, sans pouvoir courir." });
      expect(res.status).toBe(202);
      await t.container.runner.drain();
      const run = await t.dataSource.getRepository(AgentRun).findOneByOrFail({ jobId: res.body.agentRunJobId });
      expect(run).toMatchObject({ triggers: ["user_request"], userMessages: ["Je pars en vacances du 20 au 25 janvier, sans pouvoir courir."], status: "completed" });
      const analystContribution = await t.dataSource.getRepository(AgentContribution).findOneByOrFail({ runId: run.id, agent: "analyst" });
      expect(analystContribution.toolCalls).toEqual([{ name: "get_pain_reports", args: {} }]);
      for (const m of Object.values(models)) {
        expect(String(m.calls[0]!.messages.find((x) => x.getType() === "human")!.content)).toContain("« Je pars en vacances du 20 au 25 janvier");
      }
    });

    it("deux demandes avant le démarrage : une seule exécution, les deux messages regroupés", async () => {
      const first = await post({ message: "Vacances du 20 au 25." });
      const second = await post({ message: "Et une compétition de trail le 1er février." });
      expect(second.body.agentRunJobId).toBe(first.body.agentRunJobId);
      const job = await t.dataSource.getRepository(Job).findOneByOrFail({ id: first.body.agentRunJobId });
      expect(job.payload).toMatchObject({ triggers: ["user_request"], userMessages: ["Vacances du 20 au 25.", "Et une compétition de trail le 1er février."] });
    });

    it("message vide ou trop long : 400", async () => {
      expect((await post({ message: "   " })).status).toBe(400);
      expect((await post({ message: "x".repeat(1001) })).status).toBe(400);
    });
  });

  it("GET /agent-runs/:id : détail avec les contributions de chaque agent", async () => {
    models.analyst.respondWithTools([answers.analyst()]);
    models.recovery.respondWithTools([answers.recovery()]);
    models.coach.respondWithTools([answers.coach([])]);
    models.strategist.respondWithTools([answers.decision("rejected")]);
    const run = await runOnce();
    const res = await request(t.app).get(`/api/v1/agent-runs/${run.id}`);
    expect(res.body.contributions).toHaveLength(4);
    expect(res.body.contributions[0]).toHaveProperty("output");
  });
});
