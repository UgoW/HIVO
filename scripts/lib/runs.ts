// ════════════════════════════════════════════════════════════════════════════════════════
// 🛠  OUTIL DE DÉVELOPPEMENT — À SUPPRIMER AVANT LA LIVRAISON
//     Essais manuels du lot 1 (voir « Outils de développement » dans le README).
//     À retirer ensemble : scripts/essais.ts, scripts/lib/, scripts/agent-smoke.ts, scripts/agents-run.ts
//     et les commandes npm « essais », « agent:smoke », « agents:run » de package.json.
// ════════════════════════════════════════════════════════════════════════════════════════
/** Exécutions avec le VRAI modèle, partagées par les scripts d'essai. ⚠️ Chaque appel est facturé par Anthropic. */
import type { DataSource } from "typeorm";
import type { Container } from "../../src/container.js";
import { createChatModel, runAgent, type AgentName } from "../../src/modules/agents/agents.js";
import type { AgentTrigger } from "../../src/modules/jobs/job.entity.js";
import { AgentContribution, AgentRun } from "../../src/modules/orchestration/agent-run.entity.js";
import type { Config } from "../../src/shared/config/env.js";
import { toLocalDay } from "../../src/shared/time/days.js";

/** Tarifs Claude Haiku 5.5 (prompts < 100 000 tokens), en dollars par million de tokens. */
export const PRICE_PER_MTOK = { input: 0.1, output: 0.5 };
export const costOf = (inputTokens: number, outputTokens: number) => (inputTokens * PRICE_PER_MTOK.input + outputTokens * PRICE_PER_MTOK.output) / 1_000_000;

const usageLine = (calls: number, input: number, output: number, seconds: number) =>
  `${calls} appels au modèle · ${input} tokens en entrée · ${output} en sortie · ≈ ${costOf(input, output).toFixed(4)} $ · ${seconds.toFixed(1)} s`;

/** Un agent seul (le Stratège est exclu : il juge une proposition du Coach, absente d'un essai isolé). */
export const SINGLE_AGENTS: AgentName[] = ["recovery", "analyst", "coach"];

export async function runSingleAgent(name: AgentName, deps: { config: Config; container: Container }): Promise<void> {
  if (!SINGLE_AGENTS.includes(name)) throw new Error(`agent « ${name} » non autorisé seul`);
  const today = toLocalDay(new Date(), deps.config.ATHLETE_TZ);
  const requests: Record<string, string> = {
    recovery: `Bilan de récupération du ${today}. Évalue l'état de récupération du coureur avec tes outils.`,
    analyst: `Analyse du ${today}. Analyse les activités des 7 derniers jours, la charge et la progression.`,
    coach: `Essai du Coach seul, le ${today}. Aucun rapport d'Analyste ni d'évaluation de Récupération n'est fourni : considère la récupération comme bonne (aucune limite de zone). S'il existe un objectif et aucun programme, construis le programme complet jusqu'à la course ; sinon, adapte le programme en cours si nécessaire.`,
  };
  console.log(`→ Agent « ${name} », modèle ${deps.config.ANTHROPIC_MODEL}…`);
  const started = Date.now();
  const { output, toolCalls, usage } = await runAgent(
    name,
    { model: createChatModel(deps.config), tools: deps.container.tools, ctx: { agentRunId: null } },
    requests[name]!,
  );
  console.log("\n=== Outils appelés ===");
  for (const c of toolCalls) console.log(`- ${c.name} ${JSON.stringify(c.args)}`);
  console.log("\n=== Réponse structurée ===");
  console.log(JSON.stringify(output, null, 2));
  console.log(`\n=== Consommation : ${usageLine(usage.modelCalls, usage.inputTokens, usage.outputTokens, (Date.now() - started) / 1000)} ===`);
}

/**
 * UNE exécution complète du graphe, en une seule tentative (pas de relance automatique, donc pas d'appel en plus).
 * Renvoie l'exécution enregistrée.
 */
export async function runGraphOnce(
  triggers: AgentTrigger[],
  deps: { config: Config; container: Container; dataSource: DataSource },
  activityIds: string[] = [],
  userMessages: string[] = [],
): Promise<AgentRun> {
  const { container, dataSource, config } = deps;
  const job = await container.queue.requestAgentRun(triggers, activityIds, userMessages);
  await dataSource.transaction((m) => m.query("UPDATE jobs SET maxAttempts = 1 WHERE id = ?", [job.id]));
  const claimed = (await container.queue.claimNext(["agent_run"]))!;
  const run = await container.orchestrator.prepare(claimed);
  console.log(`→ Exécution ${run.id} (raisons : ${(claimed.payload as { triggers: string[] }).triggers.join(", ")}), modèle ${config.ANTHROPIC_MODEL}\n`);

  const started = Date.now();
  const unsubscribe = container.events.subscribe(run.id, (e) => {
    const t = ((Date.now() - started) / 1000).toFixed(1).padStart(5);
    if (e.type === "node_started") console.log(`${t} s  ▶ ${e.node}`);
    if (e.type === "node_finished") console.log(`${t} s  ✔ ${e.node}${e.summary ? ` : ${e.summary}` : ""}`);
    if (e.type === "awaiting_approval") console.log(`${t} s  ⏸ changement important, en attente de validation :\n          ${e.reasons.join("\n          ")}`);
  });

  try {
    const result = await container.orchestrator.runForJob(claimed, run);
    await container.queue.complete(claimed, result);
  } catch (err) {
    await container.queue.fail(claimed, (err as Error).message);
    console.error("\n✖ Échec :", (err as Error).message);
  } finally {
    unsubscribe();
  }
  const final = await dataSource.getRepository(AgentRun).findOneByOrFail({ id: run.id });
  console.log(`\n=== Résultat : ${final.status}${final.outcome ? ` (${final.outcome})` : ""}${final.resultVersion ? `, programme version ${final.resultVersion}` : ""} ===`);
  if (final.decision) console.log(JSON.stringify(final.decision, null, 2));
  const contributions = await dataSource.getRepository(AgentContribution).findBy({ runId: run.id });
  const u = contributions.reduce((a, c) => ({ i: a.i + c.usage.inputTokens, o: a.o + c.usage.outputTokens, n: a.n + c.usage.modelCalls }), { i: 0, o: 0, n: 0 });
  console.log(`\n=== Consommation : ${usageLine(u.n, u.i, u.o, (Date.now() - started) / 1000)} ===`);
  return final;
}
