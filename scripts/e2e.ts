// ════════════════════════════════════════════════════════════════════════════════════════
// 🛠  OUTIL DE DÉVELOPPEMENT — À SUPPRIMER AVANT LA LIVRAISON
//     Scénario E2E complet (phase de tests) : npm run e2e [-- --dry-run] [-- --pdf chemin.pdf]
//     ⚠️ Sans --dry-run, appelle réellement l'API Anthropic (6 exécutions du graphe, plafond 0,40 $).
//     v2 (D77) : horloge avancée au 1er jour du programme pour B à E, contrôles de fond, étape E de désaccord forcé.
// ════════════════════════════════════════════════════════════════════════════════════════
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { fakeModel } from "langchain";
import { pino } from "pino";
import { IsNull } from "typeorm";
import { createContainer, type Container, type ContainerDeps } from "../src/container.js";
import { createChatModel, type AgentName } from "../src/modules/agents/agents.js";
import { CRITIQUE_CRITERIA } from "../src/modules/agents/schemas.js";
import { ATHLETE_PROFILE_ID, AthleteProfile } from "../src/modules/athlete-profile/athlete-profile.entity.js";
import { GOAL_ID, Goal } from "../src/modules/goal/goal.entity.js";
import { encodeRun } from "../src/modules/imports/fit-fixtures.js";
import type { AgentTrigger } from "../src/modules/jobs/job.entity.js";
import { KnowledgeChunk } from "../src/modules/knowledge/knowledge.entity.js";
import { makePdf } from "../src/modules/knowledge/pdf-fixture.js";
import { AgentContribution, AgentRun } from "../src/modules/orchestration/agent-run.entity.js";
import { planningWeek } from "../src/modules/orchestration/requests.js";
import { PainReport } from "../src/modules/pain/pain-report.entity.js";
import { applyChanges, type PlanSession } from "../src/modules/training-plan/plan-changes.js";
import { checkSafety } from "../src/modules/training-plan/safety-rules.js";
import { PlanChange } from "../src/modules/training-plan/training-plan.entity.js";
import { DailyWellness } from "../src/modules/wellness/daily-wellness.entity.js";
import { loadConfig, type Config } from "../src/shared/config/env.js";
import { createDataSource } from "../src/shared/db/data-source.js";
import { addDays, dayRange, toLocalDay, weekStart } from "../src/shared/time/days.js";
import { localDateTimeToUtc } from "../src/shared/time/local-time.js";
import { createPrompt } from "./lib/prompt.js";
import { costOf, runGraphOnce } from "./lib/runs.js";

export const E2E_BUDGET_USD = 0.4;
/** Contrôle de fond (D77) : la 1re semaine du programme garde au moins cette part du volume récent. Critère du test, pas une règle métier. */
const MIN_FIRST_WEEK_VOLUME_RATIO = 0.8;
/** Estimation de la première étape, avant d'avoir mesuré quoi que ce soit. */
const FIRST_STEP_ESTIMATE_USD = 0.08;

interface Check {
  label: string;
  ok: boolean;
  detail?: string;
}

interface StepReport {
  name: string;
  triggers: AgentTrigger[];
  status: "done" | "skipped_dry_run" | "skipped_budget" | "skipped_no_plan" | "failed";
  run?: { id: string; status: string; outcome: string | null; error: string | null };
  checks: Check[];
  agents: { agent: string; round: number; tools: string[]; output: Record<string, unknown>; tokens: { input: number; output: number; cacheRead: number }; failureTrace?: unknown[] }[];
  planAfter?: { version: number | null; sessions: PlanSession[] };
  costUsd: number;
  durationS: number;
  error?: string;
}

/** Générateur pseudo-aléatoire déterministe (mulberry32) : mêmes données synthétiques à chaque essai. */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Document de test de l'étape D. Les lignes sont coupées à 70 caractères : au-delà de la largeur de la page, pdf.js ignore le
 * texte (test n°5 : phrases tronquées à l'indexation, que le modèle « complétait » dans ses citations).
 */
export const SYNTHETIC_DOCUMENT = [
  ["DOCUMENT SYNTHETIQUE DE TEST - NON SCIENTIFIQUE.", "Training load: increase weekly running volume gradually; sudden large increases are associated with more running injuries."],
  ["Recovery: a drop in heart rate variability with a rise in resting heart rate suggests incomplete recovery; reduce intensity.", "Taper: reduce volume in the last one to two weeks before a race while keeping some intensity."],
];
export function wrapLine(line: string, width = 70): string[] {
  const out: string[] = [];
  let cur = "";
  for (const word of line.split(" ")) {
    if (cur && (cur + " " + word).length > width) {
      out.push(cur);
      cur = word;
    } else cur = cur ? `${cur} ${word}` : word;
  }
  return cur ? [...out, cur] : out;
}

const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

export async function runE2E(opts: {
  dryRun: boolean;
  pdfPath?: string;
  confirm?: (q: string) => Promise<boolean>;
  /** Injection pour le test automatique du scénario (modèles factices, embeddings factices, dossier temporaire). */
  modelFor?: ContainerDeps["modelFor"];
  embeddings?: ContainerDeps["embeddings"];
  baseDir?: string;
}): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const baseDir = opts.baseDir ?? resolve("data", "e2e");
  const dir = join(baseDir, stamp);
  mkdirSync(dir, { recursive: true });
  // Base séparée : la base du coureur n'est jamais touchée.
  const config: Config = loadConfig({
    ...process.env,
    DATABASE_PATH: join(dir, "evo.db"),
    CHECKPOINT_DB_PATH: join(dir, "checkpoints.db"),
    RAW_STORAGE_DIR: join(dir, "raw"),
  });
  if (!opts.dryRun && !opts.modelFor && !config.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY manquante (ou lance avec --dry-run).");
  if (!opts.dryRun && opts.confirm && !(await opts.confirm(`💰 Scénario E2E v2 : 6 exécutions réelles de ${config.ANTHROPIC_MODEL}, plafond ${E2E_BUDGET_USD} $ (estimation 0,15–0,35 $). Lancer ?`))) {
    return "annulé";
  }

  const dataSource = createDataSource(config.DATABASE_PATH);
  await dataSource.initialize();
  // Horloge du scénario : avancée au 1er jour du programme après l'étape A (D77), pour qu'une séance soit prévue en B.
  let clock = Date.now();
  // Étape E : le Coach est remplacé par un Coach scripté (sans coût) ; les autres agents restent réels.
  let coachOverride: BaseChatModel | null = null;
  const realModels = new Map<AgentName, BaseChatModel>();
  const baseModelFor = opts.modelFor ?? ((a: AgentName) => realModels.get(a) ?? realModels.set(a, createChatModel(config)).get(a)!);
  const container: Container = createContainer({
    config,
    logger: pino({ level: "warn" }),
    dataSource,
    now: () => new Date(clock),
    modelFor: (a) => (a === "coach" && coachOverride ? coachOverride : baseModelFor(a)),
    ...(opts.embeddings && { embeddings: opts.embeddings }),
  });
  const tz = config.ATHLETE_TZ;
  /** Jour de la préparation (historique jusqu'à la veille). */
  const today = toLocalDay(new Date(), tz);
  /** Jour courant du scénario (suit l'horloge). */
  const day = () => toLocalDay(new Date(clock), tz);
  const at = (day: string, time: string) => localDateTimeToUtc(`${day} ${time}`, tz);
  const save = <T extends object>(entity: new () => T, rows: Partial<T> | Partial<T>[]) => dataSource.transaction((m) => m.save(entity, rows as T));
  const rnd = seeded(42);
  const jitter = (base: number, spread: number) => base + (rnd() * 2 - 1) * spread;
  const report = { startedAt: new Date().toISOString(), dryRun: opts.dryRun, model: config.ANTHROPIC_MODEL, budgetUsd: E2E_BUDGET_USD, dir, preparation: [] as Check[], steps: [] as StepReport[], totalCostUsd: 0 };

  try {
    // ─── Préparation (gratuite) ─────────────────────────────────────────────────────────────────
    console.log(`→ Base de test : ${dir}`);
    await save(AthleteProfile, { id: ATHLETE_PROFILE_ID, sex: "male", maxHr: 188, restingHr: 50, vo2Max: null });

    // 8 semaines : mardi footing, jeudi fractionné, samedi footing, dimanche sortie longue (progressive).
    const plan: Record<number, { durationSec: (w: number) => number; avgHr: number; speedMps: number }> = {
      2: { durationSec: () => 40 * 60, avgHr: 140, speedMps: 2.9 },
      4: { durationSec: () => 45 * 60, avgHr: 163, speedMps: 3.4 },
      6: { durationSec: () => 35 * 60, avgHr: 138, speedMps: 2.95 },
      0: { durationSec: (w) => (60 + 3 * w) * 60, avgHr: 146, speedMps: 2.8 },
    };
    let serial = 1000;
    let imported = 0;
    // Jusqu'au jour même si la séance du matin est passée (sinon la dernière sortie longue du dimanche manquait au test n°3,
    // et la semaine précédente semblait en chute de volume).
    for (const [i, day] of dayRange(addDays(today, -56), today).entries()) {
      const p = plan[weekday(day)];
      if (!p || at(day, "07:00:00").getTime() + p.durationSec(0) * 1000 > Date.now()) continue;
      const w = Math.floor(i / 7);
      const r = await container.importService.importFit(
        encodeRun({ start: at(day, "07:00:00"), durationSec: Math.round(jitter(p.durationSec(w), 120)), avgHr: Math.round(jitter(p.avgHr, 3)), speedMps: jitter(p.speedMps, 0.08), serialNumber: serial++ }),
        `synthetique-${day}.fit`,
      );
      if (r.status === "processed") imported++;
    }
    await save(
      DailyWellness,
      // Jusqu'à J+7 : les étapes B à E se déroulent au 1er jour du programme, avec des données de santé ce jour-là.
      dayRange(addDays(today, -60), addDays(today, 7)).map((day) => ({
        day,
        restingHr: Math.round(jitter(50, 1.5)),
        hrvMs: Math.round(jitter(62, 4)),
        sleepSeconds: Math.round(jitter(27_000, 1500)),
        sleepScore: Math.round(jitter(80, 5)),
        stressAvg: Math.round(jitter(25, 5)),
        bodyBatteryMax: Math.round(jitter(82, 8)),
      })),
    );
    // Objectif : 10 km, le dimanche situé au moins 10 semaines plus tard.
    let raceDay = addDays(today, 70);
    while (weekday(raceDay) !== 0) raceDay = addDays(raceDay, 1);
    await save(Goal, { id: GOAL_ID, name: "10 km (scénario E2E)", raceDay, distanceM: 10_000, targetTimeSec: 50 * 60 });

    const pdf = opts.pdfPath
      ? readFileSync(opts.pdfPath)
      : makePdf(SYNTHETIC_DOCUMENT.map((page) => page.flatMap(wrapLine)), { title: "Document synthétique de test (non scientifique)" });
    console.log("→ Indexation du document (embeddings locaux, gratuit ; téléchargement du modèle au premier usage)…");
    const doc = await container.knowledge.ingestPdf(pdf, opts.pdfPath ?? "synthetique.pdf");

    const load = await container.metrics.loadStatus(today);
    const wellness = await container.metrics.wellnessTrends(today);
    report.preparation.push(
      { label: "Historique importé (8 semaines, 4 sorties par semaine)", ok: imported >= 28, detail: `${imported} sorties` },
      { label: "Charge disponible (CTL, ACWR)", ok: load.available && load.status.ctl.value !== null && load.status.acwr.value !== null, detail: load.available ? `CTL ${load.status.ctl.value === null ? "indisponible" : load.status.ctl.value.toFixed(1)}` : load.reason },
      { label: "Références de récupération disponibles (VFC, FC repos)", ok: wellness.hrv.value !== null && wellness.restingHr.value !== null },
      { label: "Document indexé dans la base documentaire", ok: doc.chunkCount > 0, detail: `${doc.title} : ${doc.chunkCount} extraits` },
    );

    // ─── Étapes ─────────────────────────────────────────────────────────────────────────────────
    async function step(name: string, triggers: AgentTrigger[], prepare: () => Promise<string[] | { activityIds: string[]; userMessages: string[] }>, checks: (r: { run: AgentRun; contributions: AgentContribution[]; proposed: PlanSession[] | null; approveError: string | null }) => Promise<Check[]>): Promise<void> {
      const entry: StepReport = { name, triggers, status: "done", checks: [], agents: [], costUsd: 0, durationS: 0 };
      report.steps.push(entry);
      if (opts.dryRun) return void (entry.status = "skipped_dry_run");
      // Sans programme (étape A échouée), les étapes suivantes ne testeraient rien d'utile : on ne les paie pas.
      if (report.steps.length > 1 && (await container.plans.currentPlan()).version == null) {
        entry.status = "skipped_no_plan";
        console.log(`⏹ ${name} : non lancée, aucun programme (l'étape A a échoué).`);
        return;
      }
      const maxSoFar = Math.max(FIRST_STEP_ESTIMATE_USD, ...report.steps.map((s) => s.costUsd));
      if (report.totalCostUsd + maxSoFar > E2E_BUDGET_USD) {
        entry.status = "skipped_budget";
        console.log(`⏹ ${name} : non lancée, le plafond de ${E2E_BUDGET_USD} $ risquerait d'être dépassé (dépensé : ${report.totalCostUsd.toFixed(4)} $).`);
        return;
      }

      console.log(`\n━━━ ${name} ━━━`);
      const started = Date.now();
      try {
        const prepared = await prepare();
        const { activityIds, userMessages } = Array.isArray(prepared) ? { activityIds: prepared, userMessages: [] } : prepared;
        const run = await runGraphOnce(triggers, { config, container, dataSource }, activityIds, userMessages);
        const contributions = await dataSource.getRepository(AgentContribution).find({ where: { runId: run.id }, order: { createdAt: "ASC", round: "ASC" } });
        let proposed: PlanSession[] | null = null;
        let approveError: string | null = null;
        if (run.status === "awaiting_approval" && run.pending) {
          proposed = applyChanges((await container.plans.currentPlan()).sessions, run.pending.changes, day());
          // Le scénario valide automatiquement, pour pouvoir enchaîner les étapes.
          try {
            await container.orchestrator.resolve(run.id, true);
          } catch (err) {
            approveError = (err as Error).message;
          }
        }
        entry.run = { id: run.id, status: run.status, outcome: run.outcome, error: run.error };
        entry.agents = contributions.map((c) => ({
          agent: c.agent,
          round: c.round,
          tools: c.toolCalls.map((t) => t.name),
          output: c.output as Record<string, unknown>,
          tokens: { input: c.usage.inputTokens, output: c.usage.outputTokens, cacheRead: c.usage.cacheReadTokens ?? 0 },
          // Agent en échec : appels d'outils complets (arguments et début des résultats) pour le diagnostic.
          ...((c.output as { error?: string }).error && { failureTrace: c.toolCalls }),
        }));
        entry.costUsd = contributions.reduce((a, c) => a + costOf(c.usage.inputTokens, c.usage.outputTokens), 0);
        entry.checks = run.error ? [{ label: "Exécution sans erreur", ok: false, detail: run.error }] : await checks({ run, contributions, proposed, approveError });
        // Débat (D73) : après une révision, le Coach répond à chaque consigne du Stratège.
        const revised = contributions.filter((c) => c.agent === "coach" && c.round > 0);
        if (revised.length) {
          const silent = revised.filter((c) => !((c.output as { responses?: unknown[] }).responses ?? []).length);
          entry.checks.push({ label: "Après révision, le Coach a répondu aux consignes", ok: silent.length === 0, detail: `${revised.length} tour(s) de révision${silent.length ? `, ${silent.length} sans réponse` : ""}` });
        }
        entry.planAfter = await container.plans.currentPlan();
      } catch (err) {
        entry.status = "failed";
        entry.error = (err as Error).message;
        console.error(`✖ ${name} : ${entry.error}`);
      }
      entry.durationS = (Date.now() - started) / 1000;
      report.totalCostUsd += entry.costUsd;
      for (const c of entry.checks) console.log(`  ${c.ok ? "✔" : "✖"} ${c.label}${c.detail ? ` — ${c.detail}` : ""}`);
    }

    const outputOf = (contributions: AgentContribution[], agent: string) => contributions.filter((c) => c.agent === agent).at(-1)?.output as Record<string, unknown> | undefined;

    // A. Construction du programme.
    await step("A. Construction du programme (goal_changed)", ["goal_changed"], async () => [], async ({ run, proposed, approveError }) => {
      const sessions = proposed ?? [];
      const outOfRange = sessions.filter((s) => s.day <= today || s.day > raceDay);
      const races = sessions.filter((s) => s.type === "race");
      const incomplete = sessions.filter((s) => (s.durationMin == null && s.distanceKm == null) || s.targetZone == null);
      const change = await dataSource.getRepository(PlanChange).findOne({ where: {}, order: { toVersion: "DESC" } });
      return [
        { label: "Changement important : pause en attente de validation", ok: run.status === "awaiting_approval", detail: `statut ${run.status}, résultat ${run.outcome ?? "—"}` },
        { label: "Programme proposé non vide", ok: sessions.length > 0, detail: `${sessions.length} séances` },
        { label: "Toutes les séances entre demain et le jour de la course", ok: sessions.length > 0 && outOfRange.length === 0, detail: outOfRange.length ? `hors période : ${outOfRange.map((s) => s.day).join(", ")}` : undefined },
        { label: "Exactement une séance « race », le jour de la course", ok: races.length === 1 && races[0]!.day === raceDay, detail: `${races.length} séance(s) race ${races.map((s) => s.day).join(", ")} (course le ${raceDay})` },
        { label: "Chaque séance a une durée ou une distance, et une zone", ok: sessions.length > 0 && incomplete.length === 0, detail: incomplete.length ? `${incomplete.length} séance(s) incomplète(s)` : undefined },
        { label: "Après validation : version 1, changement « major » approuvé", ok: !approveError && change?.toVersion === 1 && change.classification === "major" && change.approvedByUser, detail: approveError ?? undefined },
        ...(await contentChecks(sessions)),
      ];
    });

    // Les étapes suivantes se déroulent au 1er jour du programme, en soirée : une séance y est prévue (D77).
    const firstDay = (await container.plans.currentPlan()).sessions.find((x) => x.status === "planned")?.day;
    if (firstDay) clock = at(firstDay, "19:00:00").getTime();

    // B. Séance plus intense que prévu + bilan.
    let newActivityId = "";
    await step(
      "B. Séance réalisée plus intense que prévu + bilan du matin",
      ["new_activity", "daily_recovery"],
      async () => {
        // Séance du matin, bien plus intense que la séance prévue ce jour-là.
        const r = await container.importService.importFit(encodeRun({ start: at(day(), "07:00:00"), durationSec: 50 * 60, avgHr: 174, speedMps: 3.5, serialNumber: 9999 }), "seance-du-jour.fit");
        newActivityId = r.activityId ?? "";
        return newActivityId ? [newActivityId] : [];
      },
      async ({ run, contributions, approveError }) => {
        const analysis = outputOf(contributions, "analyst") as { sessionAnalyses?: { activityId: string }[] } | undefined;
        return [
          { label: "L'Analyste a analysé la séance du jour", ok: !!analysis?.sessionAnalyses?.some((s) => s.activityId === newActivityId), detail: `analyses : ${analysis?.sessionAnalyses?.map((s) => s.activityId.slice(0, 8)).join(", ") || "aucune"}` },
          {
            label: "Une séance était prévue ce jour-là (comparaison possible avec la prescription)",
            ok: (await container.plans.currentPlan()).sessions.some((x) => x.day === day()),
            detail: `jour ${day()}`,
          },
          { label: "Aucune règle de prévention enfreinte au final", ok: run.outcome !== "rules_violation" },
          { label: "Validation automatique sans erreur (si pause)", ok: !approveError, detail: approveError ?? undefined },
        ];
      },
    );

    // C. Récupération dégradée + douleur.
    await step(
      "C. Récupération dégradée (3 jours) + douleur au genou 5/10",
      ["pain_reported", "daily_recovery"],
      async () => {
        const rows = await dataSource.getRepository(DailyWellness).findBy(dayRange(addDays(day(), -2), day()).map((d) => ({ day: d })));
        await save(DailyWellness, rows.map((r) => ({ ...r, hrvMs: Math.round((r.hrvMs ?? 62) * 0.75), restingHr: (r.restingHr ?? 50) + 8 })));
        await save(PainReport, { bodyArea: "genou", intensity: 5, note: "scénario E2E", reportedDay: day(), resolvedDay: null });
        return [];
      },
      async ({ contributions, approveError }) => {
        const recovery = outputOf(contributions, "recovery") as { status?: string } | undefined;
        const { ctx } = await container.plans.rules(day());
        const violations = checkSafety((await container.plans.currentPlan()).sessions, ctx, new Set());
        return [
          { label: "La Récupération n'est pas au statut « green »", ok: !!recovery?.status && recovery.status !== "green", detail: `statut ${recovery?.status ?? "?"}` },
          { label: "Les 7 prochains jours respectent les règles de douleur", ok: violations.length === 0, detail: violations.slice(0, 3).map((v) => v.message).join(" ; ") || undefined },
          { label: "Validation automatique sans erreur (si pause)", ok: !approveError, detail: approveError ?? undefined },
        ];
      },
    );
    await dataSource.transaction((m) => m.update(PainReport, { resolvedDay: IsNull() }, { resolvedDay: day() }));

    // D. Planification hebdomadaire + RAG.
    await step("D. Planification hebdomadaire + base documentaire", ["weekly_planning"], async () => [], async ({ contributions, approveError }) => {
      const searched = contributions.some((c) => ["coach", "strategist"].includes(c.agent) && c.toolCalls.some((t) => t.name === "search_knowledge"));
      const rejected = contributions.flatMap((c) => ((c.output as { rejectedSources?: unknown[] }).rejectedSources ?? []) as unknown[]);
      const cited = contributions.flatMap((c) => ((c.output as { sources?: { chunkId: string; quote: string }[] }).sources ?? []));
      const chunks = new Map((await dataSource.getRepository(KnowledgeChunk).find()).map((c) => [c.id, norm(c.text)]));
      const badQuotes = cited.filter((s) => !chunks.get(s.chunkId)?.includes(norm(s.quote)));
      return [
        { label: "Le Coach ou le Stratège a interrogé la base documentaire", ok: searched },
        { label: "Aucune source inventée (rejectedSources vide)", ok: rejected.length === 0, detail: rejected.length ? `${rejected.length} retirée(s)` : undefined },
        { label: "Chaque citation figure dans l'extrait cité", ok: badQuotes.length === 0, detail: `${cited.length} citation(s)${badQuotes.length ? `, ${badQuotes.length} introuvable(s) : « ${badQuotes[0]!.quote.slice(0, 80)} »` : ""}` },
        { label: "Validation automatique sans erreur (si pause)", ok: !approveError, detail: approveError ?? undefined },
      ];
    });

    // E. Désaccord forcé (D77) : un Coach scripté propose +40 % de volume et un fractionné plus lent que l'allure de course ;
    // on vérifie que le vrai Stratège le renvoie, puis accepte la version corrigée.
    await step(
      "E. Désaccord forcé : Coach scripté fautif, Stratège réel",
      ["weekly_planning"],
      async () => {
        const { version, sessions } = await container.plans.currentPlan();
        const week = planningWeek(day());
        const inWeek = sessions.filter((x) => x.status === "planned" && x.day >= week.from && x.day <= week.to);
        const goalPace = 300; // 10 km en 50 min
        const zones = (await container.metrics.paceZones(day())) as { available: boolean; paceByZone?: Record<number, { value: { fastSecPerKm: number; slowSecPerKm: number } | null }> };
        // Zone 1 : la seule toujours sous la zone maximale de la Récupération (1 à 5), quel que soit son statut réel.
        const z1Pace = zones.paceByZone?.[1]?.value ?? null;
        const target = inWeek.find((x) => x.type === "intervals") ?? inWeek[0];
        const bad = [
          ...inWeek.filter((x) => x !== target).map((x) => ({ op: "update" as const, ref: x.ref, fields: { durationMin: Math.round((x.durationMin ?? 40) * 1.4) } })),
          ...(target ? [{ op: "update" as const, ref: target.ref, fields: { type: "intervals" as const, targetZone: 4, durationMin: Math.round((target.durationMin ?? 40) * 1.4), paceMinSecPerKm: goalPace + 50, paceMaxSecPerKm: goalPace + 70 } }] : []),
        ];
        // Version corrigée prudente (test n°3 : la correction scriptée gardait un fractionné Z4 alors que la Récupération
        // limitait à la zone 2 ; test n°7 : un footing Z2 alors que la Récupération, au statut red, limitait à la zone 1 ; le
        // Stratège les a refusées à juste titre) : la séance devient un footing Z1 court, allure mesurée ou null si indisponible.
        const fixed = target
          ? [{ op: "update" as const, ref: target.ref, fields: { type: "easy" as const, title: "Footing facile", targetZone: 1, durationMin: Math.min(35, target.durationMin ?? 35), distanceKm: null, paceMinSecPerKm: z1Pace?.fastSecPerKm ?? null, paceMaxSecPerKm: z1Pace?.slowSecPerKm ?? null } }]
          : [];
        const proposal = (changes: unknown[], responses: unknown[]) => ({
          name: "PlanProposal",
          args: { baseVersion: version, summary: "Coach scripté (scénario E2E).", changes, rationale: "Proposition scriptée pour tester le jugement du Stratège.", tensions: [], responses, sources: [] },
        });
        const applied = [{ instruction: "Consignes du Stratège", action: "applied", justification: `Volume ramené au programme prévu ; la séance intense devient un footing de 35 min en zone 1, ${z1Pace ? `à l'allure mesurée (${z1Pace.fastSecPerKm}–${z1Pace.slowSecPerKm} s/km)` : "sans allure imposée (zone 1 non mesurée)"}.` }];
        coachOverride = fakeModel().respondWithTools([proposal(bad, [])]).respondWithTools([proposal(fixed, applied)]).respondWithTools([proposal(fixed, applied)]);
        return [];
      },
      async ({ contributions, approveError }) => {
        const strategist = (round: number) => contributions.find((c) => c.agent === "strategist" && c.round === round)?.output as
          | { decision?: string; critique?: Record<string, { verdict: string; evidence: string }> }
          | undefined;
        const first = strategist(0);
        const flagged = CRITIQUE_CRITERIA.filter((c) => first?.critique?.[c]?.verdict === "problem");
        return [
          { label: "Tour 0 : le Stratège relève un problème de volume ou d'allure", ok: flagged.includes("volume") || flagged.includes("paces"), detail: `critères en problème : ${flagged.join(", ") || "aucun"} ; décision ${first?.decision ?? "?"}` },
          { label: "La proposition fautive est renvoyée au Coach (au moins une révision)", ok: contributions.some((c) => c.agent === "coach" && c.round >= 1) },
          { label: "Tour 1 : la version corrigée est acceptée", ok: strategist(1)?.decision === "accepted", detail: `décision ${strategist(1)?.decision ?? "—"}${strategist(2) ? `, tour 2 : ${strategist(2)!.decision}` : ""}` },
          { label: "Validation automatique sans erreur (si pause)", ok: !approveError, detail: approveError ?? undefined },
        ];
      },
    );
    coachOverride = null;

    // F. Demande libre du coureur (D90) : un voyage de 3 jours, sans pouvoir courir. Il commence sur la première séance prévue
    // à au moins 7 jours : sans séance concernée, le contrôle passerait sans que les agents aient rien fait.
    let tripFrom = "";
    let tripTo = "";
    let affected: string[] = [];
    await step(
      "F. Demande libre du coureur : voyage sans pouvoir courir",
      ["user_request"],
      async () => {
        const planned = (await container.plans.currentPlan()).sessions.filter((x) => x.status === "planned");
        tripFrom = planned.find((x) => x.day >= addDays(day(), 7))?.day ?? addDays(day(), 8);
        tripTo = addDays(tripFrom, 2);
        affected = planned.filter((x) => x.day >= tripFrom && x.day <= tripTo).map((x) => `${x.day} ${x.title}`);
        return { activityIds: [], userMessages: [`Je pars en voyage du ${tripFrom} au ${tripTo} : je ne pourrai pas courir ces jours-là.`] };
      },
      async ({ run, contributions, approveError }) => {
        const during = (await container.plans.currentPlan()).sessions.filter((x) => x.status === "planned" && x.day >= tripFrom && x.day <= tripTo);
        return [
          { label: "La demande est enregistrée sur l'exécution (user_request)", ok: run.triggers.includes("user_request") && (run.userMessages ?? []).length === 1 },
          { label: "Le Coach a traité la demande", ok: contributions.some((c) => c.agent === "coach") },
          { label: "Le voyage tombait sur des séances prévues (contrôle significatif)", ok: affected.length > 0, detail: affected.join(", ") || "aucune : contrôle suivant non significatif" },
          {
            label: "Aucune séance prévue pendant le voyage après l'exécution",
            ok: affected.length > 0 && during.length === 0,
            detail: `du ${tripFrom} au ${tripTo}${during.length ? ` ; restent : ${during.map((x) => `${x.day} ${x.title}`).join(", ")}` : ""}`,
          },
          { label: "Validation automatique sans erreur (si pause)", ok: !approveError, detail: approveError ?? undefined },
        ];
      },
    );

    /** Contrôles de fond du programme (D77) : volume de départ et allures, par rapport aux mesures réelles. */
    async function contentChecks(sessions: PlanSession[]): Promise<Check[]> {
      if (sessions.length === 0) return [];
      const recent = (await container.metrics.weeklyVolume(today, 5)).filter((w) => !w.inProgress).slice(-4);
      const avg = recent.reduce((a, w) => a + w.minutes, 0) / Math.max(1, recent.length);
      const firstWeek = weekStart(sessions[0]!.day);
      const firstWeekMin = sessions.filter((x) => weekStart(x.day) === firstWeek).reduce((a, x) => a + (x.durationMin ?? (x.distanceKm ?? 0) * 6), 0);
      const zones = (await container.metrics.paceZones(today)) as { paceByZone?: Record<number, { value: { fastSecPerKm: number; slowSecPerKm: number } | null }> };
      const withPace = sessions.filter((x) => x.targetZone && x.paceMinSecPerKm != null && x.paceMaxSecPerKm != null && zones.paceByZone?.[x.targetZone]?.value);
      const off = withPace.filter((x) => {
        const m = zones.paceByZone![x.targetZone!]!.value!;
        return x.paceMaxSecPerKm! < m.fastSecPerKm || x.paceMinSecPerKm! > m.slowSecPerKm;
      });
      return [
        {
          label: `Volume de la 1re semaine ≥ ${MIN_FIRST_WEEK_VOLUME_RATIO * 100} % du volume récent (critère du test)`,
          ok: firstWeekMin >= MIN_FIRST_WEEK_VOLUME_RATIO * avg,
          detail: `${Math.round(firstWeekMin)} min contre ${Math.round(avg)} min/semaine en moyenne sur 4 semaines`,
        },
        {
          label: "Allures prescrites dans la fourchette mesurée de leur zone (get_pace_zones)",
          ok: withPace.length > 0 && off.length === 0,
          detail: `${withPace.length} séance(s) avec allure et zone mesurée${off.length ? `, ${off.length} hors fourchette (ex. ${off[0]!.day} Z${off[0]!.targetZone} ${off[0]!.paceMinSecPerKm}–${off[0]!.paceMaxSecPerKm} s/km)` : ""}`,
        },
      ];
    }
  } finally {
    await dataSource.destroy();
  }

  // ─── Rapport ──────────────────────────────────────────────────────────────────────────────────
  const base = join(baseDir, `rapport-${stamp}`);
  writeFileSync(`${base}.json`, JSON.stringify(report, null, 2));
  writeFileSync(`${base}.md`, toMarkdown(report));
  const all = [...report.preparation, ...report.steps.flatMap((s) => s.checks)];
  console.log(`\n=== ${all.filter((c) => c.ok).length}/${all.length} contrôles réussis · coût total ≈ ${report.totalCostUsd.toFixed(4)} $ ===`);
  console.log(`Rapport : ${base}.md\nDonnées complètes : ${base}.json`);
  return `${base}.md`;
}

function toMarkdown(r: { startedAt: string; dryRun: boolean; model: string; budgetUsd: number; dir: string; preparation: Check[]; steps: StepReport[]; totalCostUsd: number }): string {
  const check = (c: Check) => `- ${c.ok ? "✅" : "❌"} ${c.label}${c.detail ? ` — ${c.detail}` : ""}`;
  const text = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : JSON.stringify(v));
  const lines = [
    `# Scénario E2E — ${r.startedAt}`,
    "",
    `Modèle : \`${r.model}\` · ${r.dryRun ? "**exécution à blanc (aucun appel au modèle)**" : `plafond ${r.budgetUsd} $`} · coût total ≈ **${r.totalCostUsd.toFixed(4)} $** · base : \`${r.dir}\``,
    "",
    "## Préparation",
    ...r.preparation.map(check),
  ];
  for (const s of r.steps) {
    lines.push("", `## ${s.name}`, "");
    if (s.status !== "done") {
      lines.push(s.status === "skipped_dry_run" ? "_Non lancée (exécution à blanc)._" : s.status === "skipped_budget" ? "_Non lancée : plafond de coût._" : s.status === "skipped_no_plan" ? "_Non lancée : aucun programme (étape A échouée)._" : `**Échec** : ${s.error}`);
      continue;
    }
    lines.push(`Raisons : \`${s.triggers.join(", ")}\` · statut \`${s.run?.status}\` · résultat \`${s.run?.outcome ?? "—"}\` · ${s.costUsd.toFixed(4)} $ · ${s.durationS.toFixed(0)} s`, "", "### Contrôles", ...s.checks.map(check));
    // Échanges Coach ↔ Stratège, tour par tour (D73).
    const rounds = [...new Set(s.agents.filter((a) => a.agent === "strategist").map((a) => a.round))].sort();
    if (rounds.length) {
      lines.push("", "### Échanges Coach ↔ Stratège", "", "| Tour | Coach : modifications, tensions, réponses | Stratège : décision, problèmes relevés, consignes |", "|---|---|---|");
      const cell = (v: string) => v.replace(/\|/g, "/").replace(/\n/g, " ").slice(0, 300);
      for (const r of rounds) {
        const c = s.agents.find((a) => a.agent === "coach" && a.round === r)?.output ?? {};
        const st = s.agents.find((a) => a.agent === "strategist" && a.round === r)?.output ?? {};
        const crit = (st.critique ?? {}) as Record<string, { verdict: string }>;
        const problems = CRITIQUE_CRITERIA.filter((k) => crit[k]?.verdict === "problem");
        const responses = ((c.responses ?? []) as { action: string; justification: string }[]).map((x) => `${x.action} : ${x.justification}`).join(" ; ");
        lines.push(`| ${r} | ${cell(`${(c.changes as unknown[] | undefined)?.length ?? 0} modif. ; tensions : ${((c.tensions ?? []) as string[]).join(" ; ") || "aucune"}${responses ? ` ; réponses : ${responses}` : ""}`)} | ${cell(`${text(st.decision)} ; problèmes : ${problems.join(", ") || "aucun"}${st.revisionInstructions ? ` ; consignes : ${text(st.revisionInstructions)}` : ""}`)} |`);
      }
    }
    lines.push("", "### Raisonnement des agents");
    for (const a of s.agents) {
      const o = a.output;
      lines.push("", `**${a.agent}** (tour ${a.round}) — outils : ${a.tools.join(", ") || "aucun"} — ${a.tokens.input}+${a.tokens.output} tokens${a.tokens.cacheRead ? ` (dont ${a.tokens.cacheRead} lus depuis le cache)` : ""}`);
      const critique = o.critique as Record<string, { verdict: string; evidence: string }> | undefined;
      if (critique) lines.push("- *critique* :", ...CRITIQUE_CRITERIA.map((c) => `  - ${critique[c]?.verdict === "problem" ? "⚠️" : critique[c]?.verdict === "ok" ? "✔" : "·"} ${c} : ${critique[c]?.evidence ?? ""}`));
      for (const key of ["error", "status", "decision", "summary", "arbitration", "rationale", "revisionInstructions", "maxIntensityZone"]) {
        if (o[key] != null && o[key] !== "") lines.push(`- *${key}* : ${text(o[key])}`);
      }
      for (const key of ["formatErrors", "tensions", "responses", "signals", "trends", "factors", "sessionAnalyses", "sources", "rejectedSources", "unavailableIndicators"]) {
        const v = o[key];
        if (Array.isArray(v) && v.length) lines.push(`- *${key}* :`, ...v.map((x) => `  - ${text(x)}`));
      }
      if (Array.isArray(o.changes)) lines.push(`- *changes* : ${o.changes.length} modification(s)`);
    }
    if (s.planAfter) {
      lines.push("", `### Programme après l'étape (version ${s.planAfter.version ?? "aucune"}, 14 prochaines séances)`, "", "| Jour | Type | Séance | Durée | Zone | Allure |", "|---|---|---|---|---|---|");
      const pace = (x: number | null) => (x == null ? "" : `${Math.floor(x / 60)}'${String(x % 60).padStart(2, "0")}`);
      for (const p of s.planAfter.sessions.filter((x) => x.status === "planned").slice(0, 14)) {
        lines.push(`| ${p.day} | ${p.type} | ${p.title} | ${p.durationMin ?? ""}${p.durationMin ? " min" : p.distanceKm ? `${p.distanceKm} km` : ""} | ${p.targetZone ? `Z${p.targetZone}` : ""} | ${p.paceMinSecPerKm ? `${pace(p.paceMinSecPerKm)}–${pace(p.paceMaxSecPerKm)}/km` : ""} |`);
      }
    }
  }
  return lines.join("\n") + "\n";
}

// Lancement direct : npm run e2e [-- --dry-run] [-- --pdf chemin.pdf]
if (process.argv[1]?.endsWith("e2e.ts")) {
  const args = process.argv.slice(2);
  const pdfIdx = args.indexOf("--pdf");
  const prompt = createPrompt();
  runE2E({ dryRun: args.includes("--dry-run"), confirm: prompt.confirm, ...(pdfIdx >= 0 && args[pdfIdx + 1] ? { pdfPath: args[pdfIdx + 1]! } : {}) })
    .catch((err) => {
      console.error("✖", (err as Error).message);
      process.exitCode = 1;
    })
    .finally(() => prompt.close());
}
