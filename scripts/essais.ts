// ════════════════════════════════════════════════════════════════════════════════════════
// 🛠  OUTIL DE DÉVELOPPEMENT — À SUPPRIMER AVANT LA LIVRAISON
//     Essais manuels du lot 1 (voir « Outils de développement » dans le README).
//     À retirer ensemble : scripts/essais.ts, scripts/lib/, scripts/agent-smoke.ts, scripts/agents-run.ts
//     et les commandes npm « essais », « agent:smoke », « agents:run » de package.json.
// ════════════════════════════════════════════════════════════════════════════════════════
/**
 * Menu des essais : `npm run essais`.
 * Prépare .env, puis propose des essais numérotés. Les choix 💰 appellent le vrai modèle (facturés) et demandent confirmation.
 * Travaille directement sur la base : l'API n'a pas besoin de tourner, et la planification automatique n'est jamais lancée.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { pino } from "pino";
import { IsNull } from "typeorm";
import { createContainer, type Container } from "../src/container.js";
import type { AgentName } from "../src/modules/agents/agents.js";
import { Activity } from "../src/modules/activities/activity.entity.js";
import { ATHLETE_PROFILE_ID, AthleteProfile } from "../src/modules/athlete-profile/athlete-profile.entity.js";
import { GOAL_ID, Goal } from "../src/modules/goal/goal.entity.js";
import type { FileImportResult } from "../src/modules/imports/import.service.js";
import { checkZip, DEFAULT_IMPORT_LIMITS, fitEntries } from "../src/modules/imports/upload.js";
import type { AgentTrigger } from "../src/modules/jobs/job.entity.js";
import { AgentContribution, AgentRun } from "../src/modules/orchestration/agent-run.entity.js";
import { BODY_AREAS, PainReport } from "../src/modules/pain/pain-report.entity.js";
import { applyChanges } from "../src/modules/training-plan/plan-changes.js";
import { painTier } from "../src/modules/training-plan/safety-rules.js";
import { DailyWellness } from "../src/modules/wellness/daily-wellness.entity.js";
import { loadConfig, type Config } from "../src/shared/config/env.js";
import { createDataSource } from "../src/shared/db/data-source.js";
import { toLocalDay } from "../src/shared/time/days.js";
import { runE2E } from "./e2e.js";
import { askAnthropicKey, ensureEnv } from "./lib/env-file.js";
import { createPrompt } from "./lib/prompt.js";
import { runGraphOnce, runSingleAgent } from "./lib/runs.js";

const prompt = createPrompt();

if (!(await ensureEnv(prompt))) {
  console.log("Préparation interrompue : rien d'autre n'a été modifié.");
  prompt.close();
  process.exit(1);
}

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  console.error((err as Error).message);
  prompt.close();
  process.exit(1);
}

const dataSource = createDataSource(config.DATABASE_PATH);
await dataSource.initialize();
const container: Container = createContainer({ config, logger: pino({ level: "warn" }), dataSource });
const today = () => toLocalDay(new Date(), config.ATHLETE_TZ);
const repo = <T extends object>(e: new () => T) => dataSource.getRepository(e);

// ─── État ────────────────────────────────────────────────────────────────────────────────────────────────

async function status(): Promise<void> {
  const profile = await repo(AthleteProfile).findOneBy({ id: ATHLETE_PROFILE_ID });
  const goal = await repo(Goal).findOneBy({ id: GOAL_ID });
  const plan = await container.plans.currentPlan();
  const pending = await repo(AgentRun).countBy({ status: "awaiting_approval" });
  const garmin = await container.garmin.status();
  const pain = (await repo(PainReport).find({ where: { resolvedDay: IsNull() }, order: { intensity: "DESC" } })).find((p) => p.intensity > 0);
  const ok = (b: boolean) => (b ? "✔" : "✖");
  console.log(`
┌─ État (${config.DATABASE_PATH}) ─────────────────────────────
│ Profil      ${ok(!!profile?.sex && !!profile.maxHr && !!profile.restingHr)} ${profile ? `sexe ${profile.sex ?? "?"}, FC max ${profile.maxHr ?? "?"}, FC repos ${profile.restingHr ?? "?"}` : "vide"}
│ Données     ${await repo(Activity).count()} activités · ${await repo(DailyWellness).count()} jours de santé · ${(await container.knowledge.list()).length} document(s) dans la base documentaire
│ Objectif    ${goal ? `${goal.name}, le ${goal.raceDay} (${goal.distanceM / 1000} km)` : "aucun"}
│ Programme   ${plan.version === null ? "aucun" : `version ${plan.version}, ${plan.sessions.filter((s) => s.day >= today()).length} séances à venir`}
│ Agents      ${pending} changement(s) en attente de validation
│ Douleur     ${pain ? `${pain.bodyArea}, ${pain.intensity}/10 depuis le ${pain.reportedDay} (palier ${TIER_LABELS[painTier(pain.intensity)]})` : "aucune active"}
│ Garmin      ${garmin.configured ? `clé enregistrée, dernier import : ${garmin.lastImportAt?.toISOString().slice(0, 16) ?? "jamais"}` : "pas de clé"}
│ Anthropic   ${config.ANTHROPIC_API_KEY ? `clé présente (${config.ANTHROPIC_MODEL})` : "pas de clé : essais 💰 indisponibles"}
└──────────────────────────────────────────────────────────`);
}

// ─── Actions gratuites ───────────────────────────────────────────────────────────────────────────────────

async function setProfile(): Promise<void> {
  const current = await repo(AthleteProfile).findOneBy({ id: ATHLETE_PROFILE_ID });
  const sex = await prompt.ask(`Sexe (male/female) [${current?.sex ?? ""}] : `, current?.sex ?? "");
  const maxHr = Number(await prompt.ask(`FC max [${current?.maxHr ?? ""}] : `, String(current?.maxHr ?? "")));
  const restingHr = Number(await prompt.ask(`FC au repos [${current?.restingHr ?? ""}] : `, String(current?.restingHr ?? "")));
  if (!["male", "female"].includes(sex) || !(maxHr >= 100 && maxHr <= 240) || !(restingHr >= 25 && restingHr <= 120) || maxHr <= restingHr) {
    return console.log("✖ Valeurs invalides : sexe male/female, FC max 100–240, FC repos 25–120, FC max > FC repos.");
  }
  await dataSource.transaction((m) => m.save(AthleteProfile, { id: ATHLETE_PROFILE_ID, sex: sex as "male" | "female", maxHr, restingHr, vo2Max: current?.vo2Max ?? null }));
  console.log("✔ Profil enregistré.");
}

/** Fichiers .fit et .zip d'un chemin (fichier ou dossier, sous-dossiers compris). */
function collectFiles(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true }).flatMap((e) => {
    const p = join(path, e.name);
    if (e.isDirectory()) return collectFiles(p);
    return [".fit", ".zip"].includes(extname(e.name).toLowerCase()) ? [p] : [];
  });
}

async function importFit(): Promise<void> {
  const path = resolve(await prompt.ask("Chemin d'un fichier .fit/.zip ou d'un dossier : "));
  if (!existsSync(path)) return console.log("✖ Chemin introuvable.");
  const files = collectFiles(path);
  if (files.length === 0) return console.log("✖ Aucun fichier .fit ou .zip trouvé.");
  const results: FileImportResult[] = [];
  for (const file of files) {
    try {
      if (extname(file).toLowerCase() === ".zip") {
        await checkZip(file, file, DEFAULT_IMPORT_LIMITS);
        for await (const entry of fitEntries(file, file)) if (!("ignored" in entry)) results.push(await container.importService.importFit(entry.bytes, entry.name));
      } else {
        if (statSync(file).size > DEFAULT_IMPORT_LIMITS.maxFitBytes) {
          results.push({ file, status: "failed", error: "fichier trop gros (> 10 Mo)" });
          continue;
        }
        results.push(await container.importService.importFit(readFileSync(file), file));
      }
    } catch (err) {
      results.push({ file, status: "failed", error: (err as Error).message });
    }
    process.stdout.write(`\r${results.length} fichier(s) traité(s)…`);
  }
  const count = (s: string) => results.filter((r) => r.status === s).length;
  console.log(`\n✔ ${count("processed")} importé(s), ${count("duplicate")} doublon(s), ${count("failed")} en échec.`);
  for (const r of results.filter((x) => x.status === "failed").slice(0, 5)) console.log(`  ✖ ${r.file} : ${r.error}`);
}

async function garminKey(): Promise<void> {
  const key = await prompt.askHidden("Clé d'API personnelle Garmin (non affichée) : ");
  if (!key) return;
  await container.garmin.setApiKey(key); // vérifiée auprès de Garmin, puis stockée chiffrée
  console.log("✔ Clé vérifiée par Garmin et enregistrée (chiffrée).");
}

async function garminSync(): Promise<void> {
  const days = Number(await prompt.ask("Nombre de jours à importer [60] : ", "60"));
  if (!(days >= 1 && days <= 3650)) return console.log("✖ Entre 1 et 3650 jours.");
  console.log("Synchronisation en cours (appels à l'API Garmin)…");
  const r = await container.garmin.sync({ days });
  console.log(`✔ ${r.range.startDate} → ${r.range.endDate} : activités ${JSON.stringify(r.activities)}, ${r.wellnessDays} jour(s) de santé.`);
}

const TIER_LABELS = { none: "aucun", mild: "légère, 1-3", moderate: "modérée, 4-6", severe: "forte, 7-10" } as const;

const DISTANCES: Record<string, { km: number; label: string }> = {
  "1": { km: 5, label: "5 km" },
  "2": { km: 10, label: "10 km" },
  "3": { km: 21.0975, label: "Semi-marathon" },
  "4": { km: 42.195, label: "Marathon" },
};

async function setGoal(): Promise<void> {
  console.log("Distance : 1. 5 km   2. 10 km   3. Semi-marathon   4. Marathon   5. Autre");
  const choice = await prompt.ask("Choix de la distance : ");
  let distanceKm = DISTANCES[choice]?.km ?? NaN;
  if (choice === "5") distanceKm = Number((await prompt.ask("Distance en km (ex. 15) : ")).replace(",", "."));
  if (!(distanceKm > 0 && distanceKm <= 250)) return console.log("✖ Distance invalide.");

  const raceDay = await prompt.ask("Date de la course (YYYY-MM-DD) : ");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raceDay) || raceDay <= today()) return console.log("✖ Date invalide : format YYYY-MM-DD, dans le futur.");
  const target = await prompt.ask("Temps visé (h:mm:ss ou mm:ss, Entrée si aucun) : ");
  const targetTimeSec = target ? target.split(":").map(Number).reduce((a, b) => a * 60 + b, 0) : null;
  if (targetTimeSec !== null && !(targetTimeSec > 0)) return console.log("✖ Temps invalide.");
  const defaultName = `${DISTANCES[choice]?.label ?? `${distanceKm} km`} du ${raceDay}`;
  const name = await prompt.ask(`Nom de la course [${defaultName}] : `, defaultName);

  const time = targetTimeSec === null ? "aucun" : `${Math.floor(targetTimeSec / 3600)}:${String(Math.floor((targetTimeSec % 3600) / 60)).padStart(2, "0")}:${String(targetTimeSec % 60).padStart(2, "0")}`;
  console.log(`\nRécapitulatif : « ${name} », ${distanceKm} km, le ${raceDay}, temps visé ${time}.`);
  if (!(await prompt.confirm("Enregistrer cet objectif ?"))) return console.log("Rien n'a été enregistré.");
  await dataSource.transaction((m) => m.save(Goal, { id: GOAL_ID, name, raceDay, distanceM: distanceKm * 1000, targetTimeSec }));
  console.log("✔ Objectif enregistré. Pour construire le programme, choisis l'essai 💰 « construction du programme ».");
}

async function showMetrics(): Promise<void> {
  const load = await container.metrics.loadStatus(today());
  if (!load.available) console.log(`Charge : indisponible (${load.reason}${"missingProfileFields" in load ? ` : ${load.missingProfileFields?.join(", ")}` : ""})`);
  else {
    const v = (i: { value: unknown }) => (i.value === null ? "indisponible" : typeof i.value === "number" ? i.value.toFixed(1) : JSON.stringify(i.value));
    console.log(`Charge : ATL ${v(load.status.atl)} · CTL ${v(load.status.ctl)} · TSB ${v(load.status.tsb)} · ACWR ${v(load.status.acwr)}`);
  }
  const w = await container.metrics.wellnessTrends(today());
  for (const [label, ind] of [["VFC", w.hrv], ["FC repos", w.restingHr], ["Sommeil", w.sleep]] as const) {
    console.log(`${label.padEnd(9)} : ${ind.value ? `z = ${ind.value.z.toFixed(2)} (${ind.value.status})` : `indisponible (${ind.reason})`}`);
  }
}

type Sessions = Awaited<ReturnType<Container["plans"]["currentPlan"]>>["sessions"];

/** Calendrier lisible, à partir des séances structurées (même format que GET /plan). */
function printSessions(sessions: Sessions, limit = 21): void {
  for (const s of sessions.filter((x) => x.day >= today()).slice(0, limit)) {
    const pace = s.paceMinSecPerKm ? ` · ${Math.floor(s.paceMinSecPerKm / 60)}'${String(s.paceMinSecPerKm % 60).padStart(2, "0")}–${Math.floor(s.paceMaxSecPerKm! / 60)}'${String(s.paceMaxSecPerKm! % 60).padStart(2, "0")}/km` : "";
    console.log(`  ${s.day}  ${s.type.padEnd(9)} ${s.title}${s.durationMin ? ` · ${s.durationMin} min` : ""}${s.distanceKm ? ` · ${s.distanceKm} km` : ""}${s.targetZone ? ` · Z${s.targetZone}` : ""}${pace}`);
  }
}

async function showPlan(): Promise<void> {
  const { version, sessions } = await container.plans.currentPlan();
  if (version === null) return console.log("Aucun programme.");
  console.log(`Programme version ${version} :`);
  printSessions(sessions);
}

/** Calendrier qui résulterait d'un changement en attente (aperçu structuré). */
async function showProposed(run: AgentRun): Promise<void> {
  if (!run.pending) return;
  const { sessions } = await container.plans.currentPlan();
  try {
    console.log("\nProgramme proposé :");
    printSessions(applyChanges(sessions, run.pending.changes, today()), 60);
  } catch (err) {
    console.log(`(aperçu impossible : ${(err as Error).message})`);
  }
}

async function showRuns(): Promise<void> {
  const runs = await repo(AgentRun).find({ order: { createdAt: "DESC" }, take: 5 });
  if (runs.length === 0) return console.log("Aucune exécution.");
  for (const r of runs) console.log(`  ${r.createdAt.toISOString().slice(0, 16)}  ${r.status.padEnd(17)} ${(r.outcome ?? "").padEnd(14)} ${r.triggers.join(", ")}  (${r.id})`);
  const last = runs[0]!;
  console.log(`\nDétail de la dernière exécution :`);
  for (const c of await repo(AgentContribution).find({ where: { runId: last.id }, order: { round: "ASC" } })) {
    const out = c.output as Record<string, unknown>;
    const gist = out.summary ?? out.rationale ?? out.status ?? "";
    console.log(`  • ${c.agent} (tour ${c.round}) — ${c.toolCalls.length} outil(s), ${c.usage.inputTokens}+${c.usage.outputTokens} tokens : ${String(gist).slice(0, 160)}`);
  }
  if (last.error) console.log(`  ✖ ${last.error}`);
}

async function resolvePending(approved: boolean): Promise<void> {
  const pending = await repo(AgentRun).find({ where: { status: "awaiting_approval" }, order: { createdAt: "ASC" } });
  if (pending.length === 0) return console.log("Aucun changement en attente.");
  pending.forEach((r, i) => {
    const reasons = (r.pending?.classification as { reasons?: string[] } | undefined)?.reasons ?? [];
    console.log(`  ${i + 1}. ${r.createdAt.toISOString().slice(0, 16)} — ${r.pending?.changes.length ?? 0} modification(s) : ${reasons.join(" ; ")}`);
  });
  const n = Number(await prompt.ask("Numéro : "));
  const run = pending[n - 1];
  if (!run) return console.log("✖ Numéro invalide.");
  await showProposed(run);
  if (!(await prompt.confirm(approved ? "Valider ce programme ?" : "Refuser ce changement ?"))) return;
  try {
    const r = await container.orchestrator.resolve(run.id, approved);
    console.log(`✔ ${r.status} (${r.outcome})${r.resultVersion ? ` : programme version ${r.resultVersion}` : ""}.`);
  } catch (err) {
    console.log(`✖ ${(err as Error).message}`);
  }
}

async function declarePain(): Promise<void> {
  console.log(`Zones : ${BODY_AREAS.join(", ")}`);
  const bodyArea = await prompt.ask("Zone : ");
  const intensity = Number(await prompt.ask("Intensité de 0 à 10 (1-3 légère, 4-6 modérée, 7-10 forte) : "));
  if (!(BODY_AREAS as readonly string[]).includes(bodyArea) || !Number.isInteger(intensity) || intensity < 0 || intensity > 10) {
    return console.log("✖ Zone inconnue ou intensité hors de 0 à 10.");
  }
  const note = await prompt.ask("Note (facultatif) : ");
  await dataSource.transaction((m) => m.save(PainReport, { bodyArea: bodyArea as PainReport["bodyArea"], intensity, note: note || null, reportedDay: today(), resolvedDay: null }));
  console.log(`✔ Douleur enregistrée (palier ${TIER_LABELS[painTier(intensity)]}). Les règles des 7 prochains jours en tiennent compte.`);
  console.log("  Pour que les agents adaptent le programme : essai 💰 « adaptation après douleur ».");
}

async function resolvePain(): Promise<void> {
  const active = await repo(PainReport).find({ where: { resolvedDay: IsNull() }, order: { reportedDay: "DESC" } });
  if (active.length === 0) return console.log("Aucune douleur active.");
  active.forEach((p, i) => console.log(`  ${i + 1}. ${p.reportedDay} — ${p.bodyArea}, ${p.intensity}/10${p.note ? ` (${p.note})` : ""}`));
  const p = active[Number(await prompt.ask("Numéro : ")) - 1];
  if (!p) return console.log("✖ Numéro invalide.");
  await dataSource.transaction((m) => m.update(PainReport, { id: p.id }, { resolvedDay: today() }));
  console.log("✔ Douleur déclarée résolue : les contraintes sont levées.");
}

async function addDocument(): Promise<void> {
  const path = resolve(await prompt.ask("Chemin du PDF : "));
  if (!existsSync(path) || extname(path).toLowerCase() !== ".pdf") return console.log("✖ Fichier PDF introuvable.");
  const title = await prompt.ask("Titre (Entrée : celui du PDF) : ");
  const authors = await prompt.ask("Auteurs (facultatif) : ");
  const year = Number(await prompt.ask("Année (facultatif) : ")) || null;
  const reference = await prompt.ask("DOI ou URL (facultatif) : ");
  console.log("Indexation (au premier usage, téléchargement du modèle d'embeddings, environ 130 Mo, gratuit)…");
  const doc = await container.knowledge.ingestPdf(readFileSync(path), path.split("/").pop()!, { title, authors, year, reference });
  console.log(`✔ « ${doc.title} » : ${doc.pageCount} page(s), ${doc.chunkCount} extrait(s) indexé(s).`);
}

async function listDocuments(): Promise<void> {
  const docs = await container.knowledge.list();
  if (docs.length === 0) return console.log("Base documentaire vide.");
  for (const d of docs) console.log(`  • ${d.title}${d.authors ? ` — ${d.authors}` : ""}${d.year ? ` (${d.year})` : ""} · ${d.pageCount} p. · ${d.chunkCount} extraits${d.reference ? ` · ${d.reference}` : ""}`);
  const query = await prompt.ask("\nTester une recherche (Entrée pour passer) : ");
  if (!query) return;
  for (const r of (await container.knowledge.search(query, 3)).results) console.log(`  [${r.score}] ${r.title}, p. ${r.page} : ${r.text.slice(0, 160)}…`);
}

// ─── Essais payants ──────────────────────────────────────────────────────────────────────────────────────

async function paid(label: string, estimate: string, action: () => Promise<void>): Promise<void> {
  if (!config.ANTHROPIC_API_KEY) {
    console.log("Pas de clé Anthropic dans .env.");
    // Les services ont été créés sans clé : il faut relancer le menu pour qu'ils la prennent en compte.
    if (await askAnthropicKey(prompt)) console.log("Quitte (0) puis relance « npm run essais » pour utiliser la clé.");
    return;
  }
  if (!(await prompt.confirm(`💰 ${label} : appels réels à ${config.ANTHROPIC_MODEL}, coût estimé ${estimate}. Lancer ?`))) return;
  try {
    await action();
  } catch (err) {
    console.log(`✖ Échec : ${(err as Error).message}`);
  }
}

const single = (name: AgentName) => () => runSingleAgent(name, { config, container });
const graph = (triggers: AgentTrigger[], userMessages: () => Promise<string[]> = async () => []) => async () => {
  const run = await runGraphOnce(triggers, { config, container, dataSource }, [], await userMessages());
  if (run.status === "awaiting_approval") {
    await showProposed(run);
    const answer = await prompt.ask("Valider ce changement maintenant ? (v = valider, r = refuser, Entrée = plus tard) : ");
    if (answer === "v" || answer === "r") {
      const r = await container.orchestrator.resolve(run.id, answer === "v");
      console.log(`✔ ${r.status} (${r.outcome})${r.resultVersion ? ` : programme version ${r.resultVersion}` : ""}.`);
    }
  }
};

// ─── Menu ────────────────────────────────────────────────────────────────────────────────────────────────

const MENU: { key: string; label: string; run: () => Promise<void> }[] = [
  { key: "1", label: "Renseigner le profil (sexe, FC max, FC repos)", run: setProfile },
  { key: "2", label: "Importer des fichiers FIT (fichier, zip ou dossier)", run: importFit },
  { key: "3", label: "Garmin : enregistrer la clé d'API personnelle", run: garminKey },
  { key: "4", label: "Garmin : synchroniser", run: garminSync },
  { key: "5", label: "Définir l'objectif de course", run: setGoal },
  { key: "6", label: "Voir les métriques (charge, récupération)", run: showMetrics },
  { key: "7", label: "Voir le programme", run: showPlan },
  { key: "8", label: "Voir les exécutions des agents", run: showRuns },
  { key: "9", label: "Valider un changement en attente", run: () => resolvePending(true) },
  { key: "10", label: "Refuser un changement en attente", run: () => resolvePending(false) },
  { key: "11", label: "Déclarer une douleur", run: declarePain },
  { key: "12", label: "Déclarer une douleur résolue", run: resolvePain },
  { key: "20", label: "Base documentaire : ajouter un PDF", run: addDocument },
  { key: "21", label: "Base documentaire : lister et tester une recherche", run: listDocuments },
  {
    key: "22",
    label: "💰 Scénario E2E complet v2 (base séparée)  (≤ 0,40 $)",
    run: async () => {
      const pdfPath = await prompt.ask("PDF réel pour l'étape RAG (Entrée : document synthétique de test) : ");
      await runE2E({ dryRun: false, confirm: prompt.confirm, ...(pdfPath && { pdfPath: resolve(pdfPath) }) });
    },
  },
  { key: "13", label: "💰 Agent seul : Récupération            (≈ 0,001–0,005 $)", run: () => paid("Agent Récupération", "≈ 0,001–0,005 $", single("recovery")) },
  { key: "14", label: "💰 Agent seul : Analyste                (≈ 0,002–0,005 $)", run: () => paid("Agent Analyste", "≈ 0,002–0,005 $", single("analyst")) },
  { key: "15", label: "💰 Agent seul : Coach                   (≈ 0,005–0,02 $)", run: () => paid("Agent Coach", "≈ 0,005–0,02 $", single("coach")) },
  { key: "16", label: "💰 Graphe : construction du programme   (≈ 0,02–0,08 $)", run: () => paid("Construction du programme", "≈ 0,02–0,08 $", graph(["goal_changed"])) },
  { key: "17", label: "💰 Graphe : bilan du matin              (≈ 0,01–0,04 $)", run: () => paid("Bilan du matin", "≈ 0,01–0,04 $", graph(["daily_recovery"])) },
  { key: "18", label: "💰 Graphe : planification hebdomadaire  (≈ 0,01–0,04 $)", run: () => paid("Planification hebdomadaire", "≈ 0,01–0,04 $", graph(["weekly_planning"])) },
  { key: "19", label: "💰 Graphe : adaptation après douleur    (≈ 0,01–0,04 $)", run: () => paid("Adaptation après douleur", "≈ 0,01–0,04 $", graph(["pain_reported"])) },
  {
    key: "23",
    label: "💰 Graphe : demande libre du coureur     (≈ 0,01–0,05 $)",
    run: () =>
      paid(
        "Demande libre",
        "≈ 0,01–0,05 $",
        graph(["user_request"], async () => [(await prompt.ask("Ta demande (ex. « je pars en vacances du 10 au 17 ») : ")).trim()].filter(Boolean)),
      ),
  },
];

try {
  while (true) {
    await status();
    console.log("Gratuit (aucun appel au LLM) :");
    for (const m of MENU.filter((x) => !x.label.startsWith("💰"))) console.log(`  ${m.key.padStart(2)}. ${m.label}`);
    console.log("Payant (appels réels au modèle, confirmation demandée) :");
    for (const m of MENU.filter((x) => x.label.startsWith("💰"))) console.log(`  ${m.key.padStart(2)}. ${m.label}`);
    console.log("   0. Quitter");
    const choice = await prompt.ask("\nChoix : ");
    if (choice === "0" || choice === "q") break;
    const item = MENU.find((m) => m.key === choice);
    if (!item) {
      console.log("✖ Choix inconnu.");
      continue;
    }
    console.log("");
    try {
      await item.run();
    } catch (err) {
      console.log(`✖ ${(err as Error).message}`);
    }
    await prompt.ask("\n(Entrée pour revenir au menu) ");
  }
} finally {
  prompt.close();
  await dataSource.destroy();
}
