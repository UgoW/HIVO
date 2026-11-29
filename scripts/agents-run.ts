// ════════════════════════════════════════════════════════════════════════════════════════
// 🛠  OUTIL DE DÉVELOPPEMENT — À SUPPRIMER AVANT LA LIVRAISON
//     Essais manuels du lot 1 (voir « Outils de développement » dans le README).
//     À retirer ensemble : scripts/essais.ts, scripts/lib/, scripts/agent-smoke.ts, scripts/agents-run.ts
//     et les commandes npm « essais », « agent:smoke », « agents:run » de package.json.
// ════════════════════════════════════════════════════════════════════════════════════════
/**
 * UNE exécution complète des agents (graphe LangGraph) avec le vrai modèle, sur ta base de données.
 * ⚠️ Appelle réellement l'API Anthropic : à lancer toi-même. Le menu `npm run essais` propose la même chose.
 *
 *   npm run agents:run                        # raison : bilan du matin
 *   npm run agents:run -- weekly_planning     # ou new_activity, daily_recovery, goal_changed (plusieurs possibles)
 */
import { pino } from "pino";
import { createContainer } from "../src/container.js";
import { AGENT_TRIGGERS, type AgentTrigger } from "../src/modules/jobs/job.entity.js";
import { loadConfig } from "../src/shared/config/env.js";
import { createDataSource } from "../src/shared/db/data-source.js";
import { runGraphOnce } from "./lib/runs.js";

const TRIGGERS: readonly AgentTrigger[] = AGENT_TRIGGERS;
const triggers = (process.argv.slice(2).length ? process.argv.slice(2) : ["daily_recovery"]) as AgentTrigger[];
const invalid = triggers.filter((t) => !TRIGGERS.includes(t));
if (invalid.length) {
  console.error(`Raison inconnue : ${invalid.join(", ")}. Choix : ${TRIGGERS.join(", ")}.`);
  process.exit(1);
}
const config = loadConfig();
if (!config.ANTHROPIC_API_KEY) {
  console.error("ANTHROPIC_API_KEY manquante dans .env.");
  process.exit(1);
}
const dataSource = createDataSource(config.DATABASE_PATH);
await dataSource.initialize();
try {
  const run = await runGraphOnce(triggers, { config, dataSource, container: createContainer({ config, logger: pino({ level: "warn" }), dataSource }) });
  if (run.status === "awaiting_approval") console.log(`\nPour valider : npm run essais (choix « valider »), ou POST /api/v1/agent-runs/${run.id}/approve.`);
} finally {
  await dataSource.destroy();
}
