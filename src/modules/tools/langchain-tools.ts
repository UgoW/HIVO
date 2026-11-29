import type { StructuredToolInterface } from "@langchain/core/tools";
import { tool } from "langchain";
import type { ToolContext, ToolDef } from "./tool-registry.js";

/**
 * Transforme une définition d'outil métier en outil LangChain.
 * Le résultat est sérialisé en JSON : c'est ce que le modèle lit. Une erreur est renvoyée au modèle sous forme de texte,
 * pour qu'il puisse corriger son appel, au lieu d'interrompre l'agent.
 */
export function toLangChainTool(def: ToolDef, ctx: ToolContext): StructuredToolInterface {
  return tool(
    async (input: unknown) => {
      try {
        return JSON.stringify(await def.run(def.schema.parse(input), ctx));
      } catch (err) {
        return JSON.stringify({ error: (err as Error).message });
      }
    },
    { name: def.name, description: def.description, schema: def.schema },
  ) as StructuredToolInterface;
}
