// ════════════════════════════════════════════════════════════════════════════════════════
// 🛠  OUTIL DE DÉVELOPPEMENT — À SUPPRIMER AVANT LA LIVRAISON
//     Essais manuels du lot 1 (voir « Outils de développement » dans le README).
//     À retirer ensemble : scripts/essais.ts, scripts/lib/, scripts/agent-smoke.ts, scripts/agents-run.ts
//     et les commandes npm « essais », « agent:smoke », « agents:run » de package.json.
// ════════════════════════════════════════════════════════════════════════════════════════
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";

/**
 * Questions dans le terminal. La saisie masquée (mots de passe, clés) coupe l'écho : la sortie de readline passe
 * par un flux qu'on rend muet pendant la frappe.
 */
export function createPrompt() {
  let muted = false;
  const output = new Writable({
    write(chunk, _enc, cb) {
      if (!muted) process.stdout.write(chunk);
      cb();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });

  return {
    ask: async (question: string, fallback = "") => (await rl.question(question)).trim() || fallback,
    async askHidden(question: string): Promise<string> {
      process.stdout.write(question);
      muted = true;
      try {
        return (await rl.question("")).trim();
      } finally {
        muted = false;
        process.stdout.write("\n");
      }
    },
    async confirm(question: string): Promise<boolean> {
      return /^(o|oui|y|yes)$/i.test((await rl.question(`${question} (o/N) `)).trim());
    },
    close: () => rl.close(),
  };
}

export type Prompt = ReturnType<typeof createPrompt>;
