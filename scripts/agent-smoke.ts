// ════════════════════════════════════════════════════════════════════════════════════════
// 🛠  OUTIL DE DÉVELOPPEMENT — À SUPPRIMER AVANT LA LIVRAISON
//     Essais manuels du lot 1 (voir « Outils de développement » dans le README).
//     À retirer ensemble : scripts/essais.ts, scripts/lib/, scripts/agent-smoke.ts, scripts/agents-run.ts
//     et les commandes npm « essais », « agent:smoke », « agents:run » de package.json.
// ════════════════════════════════════════════════════════════════════════════════════════
/**
 * Essai d'UN agent avec le vrai modèle (claude-haiku-5-5), sur ta base de données.
 * ⚠️ Appelle réellement l'API Anthropic : à lancer toi-même (`npm run agent:smoke -- recovery`).
 * Agents autorisés : recovery, analyst, coach. Le menu `npm run essais` propose la même chose.
 */
import { pino } from "pino";
import { createContainer } from "../src/container.js";
import type { AgentName } from "../src/modules/agents/agents.js";
import { loadConfig } from "../src/shared/config/env.js";
import { createDataSource } from "../src/shared/db/data-source.js";
import { runSingleAgent, SINGLE_AGENTS } from "./lib/runs.js";

const name = (process.argv[2] ?? "recovery") as AgentName;
if (!SINGLE_AGENTS.includes(name)) {
  console.error(`Agent « ${name} » non autorisé ici. Choix : ${SINGLE_AGENTS.join(", ")}.`);
  process.exit(1);
}
const config = loadConfig();
const dataSource = createDataSource(config.DATABASE_PATH);
await dataSource.initialize();
try {
  await runSingleAgent(name, { config, container: createContainer({ config, logger: pino({ level: "warn" }), dataSource }) });
} catch (err) {
  console.error("\n✖ Échec :", (err as Error).name, "-", (err as Error).message);
  process.exitCode = 1;
} finally {
  await dataSource.destroy();
}
