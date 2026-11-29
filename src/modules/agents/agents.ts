import { ChatAnthropic } from "@langchain/anthropic";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { AIMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import { anthropicPromptCachingMiddleware, createAgent, createMiddleware, modelRefusalMiddleware, toolStrategy } from "langchain";
import type { z } from "zod";
import { toLangChainTool } from "../tools/langchain-tools.js";
import type { ToolContext, ToolName, ToolRegistry } from "../tools/tool-registry.js";
import { PROMPTS } from "./prompts.js";
import { analysisReport, planProposal, recoveryAssessment, strategistDecision, withDefaults, type AnalysisReport, type PlanProposal, type RecoveryAssessment, type StrategistDecision } from "./schemas.js";

/**
 * Outils de chaque agent (D32). Aucun agent n'écrit le programme : le Stratège décide, et c'est l'orchestrateur qui enregistre
 * exactement la proposition du Coach acceptée (D33 révisée, D71). draft_plan_changes ne fait que simuler.
 */
export const AGENT_TOOLS = {
  // D85 : l'Analyste voit les douleurs, la Récupération voit les prochaines séances (ils restent en parallèle).
  analyst: ["get_activities", "get_activity_detail", "get_load_metrics", "get_progression", "get_pain_reports", "update_athlete_profile"],
  recovery: ["get_wellness_trends", "get_load_metrics", "get_recent_activities", "get_pain_reports", "get_upcoming_sessions"],
  coach: ["get_goal", "get_current_plan", "get_upcoming_sessions", "get_training_rules", "get_load_metrics", "get_pace_zones", "draft_plan_changes", "search_knowledge"],
  // Le Stratège reçoit déjà, dans sa demande, le brouillon, les règles, les allures et le volume (D81) : il ne garde que
  // l'objectif, le programme détaillé et la base documentaire, que les vérifications du serveur ne contiennent pas.
  strategist: ["get_goal", "get_current_plan", "search_knowledge"],
} as const satisfies Record<string, readonly ToolName[]>;

const SCHEMAS = { analyst: analysisReport, recovery: recoveryAssessment, coach: planProposal, strategist: strategistDecision };

export type AgentName = keyof typeof AGENT_TOOLS;
export type AgentOutput<A extends AgentName> = { analyst: AnalysisReport; recovery: RecoveryAssessment; coach: PlanProposal; strategist: StrategistDecision }[A];

/** Plafond d'appels au modèle par agent et par exécution : borne le coût d'une boucle d'outils qui s'emballe. */
export const MODEL_CALLS_PER_AGENT = 12;

/** Consigne ajoutée aux derniers appels autorisés, quand seuls les outils de réponse finale restent. */
export const FINAL_ANSWER_NOW =
  "Plafond d'appels presque atteint : tes outils ne sont plus disponibles. Donne maintenant ta réponse finale structurée, à partir des résultats d'outils déjà obtenus.";

/** Trace d'un agent en cours : conservée même s'il échoue, pour comprendre l'échec (appels d'outils, tokens). */
export interface AgentTrace {
  /** `result` : début du résultat de l'outil, pour comprendre une boucle (ex. brouillons valides répétés). */
  toolCalls: { name: string; args: unknown; result?: string }[];
  /** Réponses finales refusées car hors schéma, avec le message d'erreur renvoyé au modèle. */
  formatErrors: string[];
  usage: { inputTokens: number; outputTokens: number; modelCalls: number; cacheReadTokens: number };
}

/** Une erreur levée par runAgent porte la trace de l'agent jusqu'à l'échec (`agentTrace`), sans changer son type. */
export const traceOf = (err: unknown): AgentTrace | undefined => (err as { agentTrace?: AgentTrace } | null)?.agentTrace;

/**
 * Garde-fous de chaque appel au modèle :
 * - plafond de MODEL_CALLS_PER_AGENT appels pour une exécution de l'agent ;
 * - tout appel d'outil resté sans résultat reçoit un résultat « non exécuté ». Cas réel : le modèle appelle un outil et donne
 *   en même temps une réponse finale hors schéma ; createAgent renvoie l'erreur de format sans exécuter l'outil, et l'API
 *   Anthropic refuserait la suite (tool_use sans tool_result) ;
 * - trace des appels d'outils et des tokens, conservée en cas d'échec.
 */
function modelCallGuard(trace: AgentTrace) {
  const seenFormatErrors = new Set<string>();
  return createMiddleware({
    name: "ModelCallGuard",
    wrapModelCall: async (request, handler) => {
      // Erreurs de format renvoyées au modèle par createAgent (réponse finale hors schéma), une seule fois chacune.
      for (const m of request.messages.filter(ToolMessage.isInstance)) {
        const text = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
        if (/structured output|response schema/i.test(text) && !seenFormatErrors.has(m.tool_call_id)) {
          seenFormatErrors.add(m.tool_call_id);
          trace.formatErrors.push(text.slice(0, 600));
        }
      }
      if (trace.usage.modelCalls >= MODEL_CALLS_PER_AGENT) throw new Error(`plafond de ${MODEL_CALLS_PER_AGENT} appels au modèle atteint pour cet agent`);
      trace.usage.modelCalls++;
      const answered = new Set(request.messages.filter(ToolMessage.isInstance).map((m) => m.tool_call_id));
      const messages = request.messages.flatMap((m) =>
        AIMessage.isInstance(m)
          ? [
              m,
              ...(m.tool_calls ?? [])
                .filter((c) => c.id && !answered.has(c.id))
                .map((c) => new ToolMessage({ tool_call_id: c.id!, name: c.name, content: "Non exécuté : ta réponse finale était invalide. Rappelle cet outil si tu en as besoin." })),
            ]
          : [m],
      );
      // Les 2 derniers appels n'ont plus que l'outil de réponse finale (toolStrategy l'ajoute toujours, choix forcé) : un agent qui
      // tourne en boucle sur ses outils (cas réel : Coach, 6 brouillons identiques) répond au lieu de faire échouer l'exécution.
      // Deux appels et non un : une réponse finale hors schéma garde une chance d'être corrigée.
      const lastCalls = trace.usage.modelCalls > MODEL_CALLS_PER_AGENT - 2;
      const response = await handler(lastCalls ? { ...request, messages, tools: [], systemPrompt: `${request.systemPrompt}\n\n${FINAL_ANSWER_NOW}` } : { ...request, messages });
      if (AIMessage.isInstance(response)) {
        const u = response.usage_metadata as { input_tokens?: number; output_tokens?: number; input_token_details?: { cache_read?: number } } | undefined;
        trace.usage.inputTokens += u?.input_tokens ?? 0;
        trace.usage.outputTokens += u?.output_tokens ?? 0;
        trace.usage.cacheReadTokens += u?.input_token_details?.cache_read ?? 0;
      }
      return response;
    },
    wrapToolCall: async (request, handler) => {
      const entry: AgentTrace["toolCalls"][number] = { name: request.toolCall.name, args: request.toolCall.args };
      trace.toolCalls.push(entry);
      const result = await handler(request);
      if (ToolMessage.isInstance(result)) entry.result = (typeof result.content === "string" ? result.content : JSON.stringify(result.content)).slice(0, 400);
      return result;
    },
  });
}

/** Modèle réel (D2). Jamais appelé dans les tests automatiques : ils utilisent fakeModel. */
export function createChatModel(config: { ANTHROPIC_API_KEY?: string | undefined; ANTHROPIC_MODEL: string }): BaseChatModel {
  if (!config.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY manquante : les agents ne peuvent pas être exécutés.");
  // Pas de temperature : les modèles Claude récents la refusent (documentation de @langchain/anthropic).
  return new ChatAnthropic({ model: config.ANTHROPIC_MODEL, apiKey: config.ANTHROPIC_API_KEY, maxTokens: 16_000 });
}

export interface AgentResult<A extends AgentName> {
  output: AgentOutput<A>;
  /** Appels d'outils effectués, avec le début de leur résultat, pour la traçabilité (AgentContribution, étape 6). */
  toolCalls: { name: string; args: unknown; result?: string }[];
  /** Résultats réels des outils, dans l'ordre : le graphe s'y fie plutôt qu'à ce que l'agent en dit. */
  toolResults: { name: string; content: string }[];
  /** Sources citées mais jamais renvoyées par search_knowledge : retirées de la réponse (D65). */
  rejectedSources: unknown[];
  /** Tokens consommés par cet agent, tous appels au modèle confondus ; `cacheReadTokens` : part des entrées lue depuis le cache. */
  usage: { inputTokens: number; outputTokens: number; modelCalls: number; cacheReadTokens: number };
}

/**
 * Exécute un agent sur une demande et renvoie sa réponse structurée.
 * Un refus du modèle lève ModelRefusalError (D48) ; dépasser le plafond d'appels lève une erreur.
 */
export async function runAgent<A extends AgentName>(
  name: A,
  deps: { model: BaseChatModel; tools: ToolRegistry; ctx: ToolContext },
  request: string,
  opts: { signal?: AbortSignal | undefined } = {},
): Promise<AgentResult<A>> {
  const trace: AgentTrace = { toolCalls: [], formatErrors: [], usage: { inputTokens: 0, outputTokens: 0, modelCalls: 0, cacheReadTokens: 0 } };
  const agent = createAgent({
    model: deps.model,
    tools: AGENT_TOOLS[name].map((t) => toLangChainTool(deps.tools[t], deps.ctx)),
    systemPrompt: PROMPTS[name],
    responseFormat: toolStrategy(SCHEMAS[name]),
    // Plafond compté dans wrapModelCall (modelCallGuard), et non par modelCallLimitMiddleware : son hook afterModel active, dans createAgent
    // (langchain 1.6.8), une route qui relance le modèle en double après une réponse hors schéma ; l'API Anthropic refuse alors
    // la conversation (« does not support assistant message prefill »). Test : agents.test.ts, « réponse structurée hors schéma ».
    // Cache de prompt Anthropic (D76) : chaque appel renvoie toute la conversation de l'agent, dont le début ne change pas.
    // Ignoré sans erreur pour un autre modèle (modèles factices des tests). Hook wrapModelCall seulement (pas d'afterModel).
    middleware: [modelRefusalMiddleware(), modelCallGuard(trace), anthropicPromptCachingMiddleware({ ttl: "5m", unsupportedModelBehavior: "ignore" })],
    // Sans état : lancé dans un nœud LangGraph, l'agent hériterait sinon de la sauvegarde du graphe parent et, à une reprise,
    // « reprendrait » son exécution précédente au lieu de s'exécuter (documentation « Subgraph persistence »).
    checkpointer: false,
  });

  // Le type de retour dépend du schéma ; avec l'union des quatre schémas, TypeScript ne le résout pas.
  // recursionLimit : environ 2 étapes LangGraph par appel au modèle (modèle, puis outils) ; c'est modelCallGuard qui borne le coût.
  let result: { structuredResponse?: unknown; messages: BaseMessage[] };
  try {
    result = (await agent.invoke(
      { messages: [{ role: "user", content: request }] },
      { recursionLimit: 4 * MODEL_CALLS_PER_AGENT, ...(opts.signal && { signal: opts.signal }) },
    )) as typeof result;
  } catch (err) {
    if (err && typeof err === "object") Object.assign(err, { agentTrace: trace });
    throw err;
  }
  // Annulé par le graphe (une branche parallèle a échoué) : on remonte l'annulation, pas une fausse erreur de format.
  opts.signal?.throwIfAborted();
  if (result.structuredResponse == null) throw new Error(`l'agent ${name} n'a pas produit de réponse structurée`);

  const toolNames = new Set<string>(AGENT_TOOLS[name]);
  // Appels réellement exécutés (trace de modelCallGuard), sans leur résultat.
  const toolCalls = trace.toolCalls.filter((c) => toolNames.has(c.name)).map(({ name: n, args }) => ({ name: n, args }));
  const usage = { inputTokens: 0, outputTokens: 0, modelCalls: 0, cacheReadTokens: 0 };
  for (const m of result.messages) {
    if (m.getType() !== "ai") continue;
    usage.modelCalls++;
    const u = (m as { usage_metadata?: { input_tokens?: number; output_tokens?: number; input_token_details?: { cache_read?: number } } }).usage_metadata;
    usage.inputTokens += u?.input_tokens ?? 0;
    usage.outputTokens += u?.output_tokens ?? 0;
    usage.cacheReadTokens += u?.input_token_details?.cache_read ?? 0;
  }
  const toolResults = result.messages
    .filter((m) => m.getType() === "tool" && toolNames.has(String(m.name)))
    .map((m) => ({ name: String(m.name), content: typeof m.content === "string" ? m.content : JSON.stringify(m.content) }));
  const { output, rejectedSources } = checkSources(withDefaults(SCHEMAS[name], result.structuredResponse as AgentOutput<A>), toolResults);
  return { output, toolCalls, toolResults, usage, rejectedSources };
}

/**
 * D65 et D89 : ne garde que les sources dont le chunkId a réellement été renvoyé par search_knowledge pendant cet appel, et dont
 * la citation figure mot pour mot dans le texte de cet extrait (espaces et casse ignorés). Les autres (références inventées,
 * citations reformulées ou complétées) sont retirées et renvoyées à part, avec leur raison, pour être tracées.
 */
function checkSources<T>(output: T, toolResults: { name: string; content: string }[]): { output: T; rejectedSources: unknown[] } {
  const cited = (output as { sources?: { chunkId: string; quote: string }[] }).sources;
  if (!Array.isArray(cited)) return { output, rejectedSources: [] };
  const norm = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();
  const returned = new Map<string, string>();
  for (const r of toolResults.filter((t) => t.name === "search_knowledge")) {
    try {
      for (const hit of (JSON.parse(r.content) as { results?: { chunkId: string; text?: string }[] }).results ?? []) returned.set(hit.chunkId, norm(hit.text ?? ""));
    } catch {
      // résultat d'outil en erreur : rien à retenir
    }
  }
  const kept: typeof cited = [];
  const rejectedSources: unknown[] = [];
  for (const source of cited) {
    const text = returned.get(source.chunkId);
    if (text === undefined) rejectedSources.push({ ...source, reason: "extrait non renvoyé par search_knowledge" });
    else if (!norm(source.quote) || !text.includes(norm(source.quote))) rejectedSources.push({ ...source, reason: "citation non mot pour mot" });
    else kept.push(source);
  }
  return { output: { ...output, sources: kept }, rejectedSources };
}
