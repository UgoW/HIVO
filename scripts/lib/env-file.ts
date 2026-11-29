// ════════════════════════════════════════════════════════════════════════════════════════
// 🛠  OUTIL DE DÉVELOPPEMENT — À SUPPRIMER AVANT LA LIVRAISON
//     Essais manuels du lot 1 (voir « Outils de développement » dans le README).
//     À retirer ensemble : scripts/essais.ts, scripts/lib/, scripts/agent-smoke.ts, scripts/agents-run.ts
//     et les commandes npm « essais », « agent:smoke », « agents:run » de package.json.
// ════════════════════════════════════════════════════════════════════════════════════════
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Prompt } from "./prompt.js";

/** Fichier .env utilisé (ESSAIS_ENV_FILE permet de pointer ailleurs, pour tester le menu sans toucher au vrai .env). */
export const ENV_FILE = process.env.ESSAIS_ENV_FILE ?? ".env";

/** Remplace la ligne `KEY=…` (ou l'ajoute à la fin) et met à jour process.env pour la suite du programme. */
export function setEnvValue(key: string, value: string): void {
  const lines = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8").split("\n") : [];
  const i = lines.findIndex((l) => new RegExp(`^\\s*#?\\s*${key}=`).test(l));
  if (i >= 0) lines[i] = `${key}=${value}`;
  else lines.push(`${key}=${value}`);
  writeFileSync(ENV_FILE, lines.join("\n"));
  process.env[key] = value;
}

/** Lit les valeurs de .env sans écraser celles déjà présentes dans l'environnement. */
function loadEnvFile(): void {
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
}

/**
 * Vérifie .env et propose de réparer ce qui manque. Chaque modification est demandée avant d'être faite.
 * Renvoie false si l'utilisateur refuse une étape indispensable.
 */
export async function ensureEnv(prompt: Prompt): Promise<boolean> {
  // La clé Anthropic n'est pas demandée ici : seulement au premier essai payant (voir askAnthropicKey).
  if (!existsSync(ENV_FILE)) {
    if (!(await prompt.confirm(`Le fichier ${ENV_FILE} n'existe pas. Le créer à partir de .env.example ?`))) return false;
    copyFileSync(".env.example", ENV_FILE);
    console.log(`✔ ${ENV_FILE} créé.`);
  }
  loadEnvFile();
  const empty = (k: string) => !process.env[k]?.trim();

  if (empty("ENCRYPTION_KEY")) {
    if (!(await prompt.confirm("ENCRYPTION_KEY est vide. La générer aléatoirement ?"))) return false;
    setEnvValue("ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    console.log("✔ Clé générée.");
  }

  if (process.env.SCHEDULER_ENABLED !== "false") {
    console.log("ℹ SCHEDULER_ENABLED n'est pas à false : si tu lances l'API (npm run dev), des exécutions des agents démarreront toutes seules (facturées).");
    if (await prompt.confirm("Mettre SCHEDULER_ENABLED=false pendant les essais ?")) setEnvValue("SCHEDULER_ENABLED", "false");
  }
  return true;
}

/** Demande la clé Anthropic (masquée) et l'enregistre. Renvoie false si rien d'exploitable n'a été saisi. */
export async function askAnthropicKey(prompt: Prompt): Promise<boolean> {
  const key = await prompt.askHidden("Clé Anthropic (commence par sk-ant-, non affichée ; Entrée pour annuler) : ");
  if (!key) return false;
  if (!key.startsWith("sk-ant-")) {
    console.log("✖ Ce n'est pas une clé Anthropic (elle commence par sk-ant-). Rien n'a été enregistré.");
    return false;
  }
  setEnvValue("ANTHROPIC_API_KEY", key);
  console.log(`✔ Clé enregistrée dans ${ENV_FILE}.`);
  return true;
}
