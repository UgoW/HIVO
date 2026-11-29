import { z } from "zod";
import { planChangeOp } from "../training-plan/plan-changes.js";

/**
 * Champs facultatifs à valeur naturelle par défaut : le modèle peut les omettre, le serveur les complète (`withDefaults`).
 * Raison (test E2E n°4) : avec un champ obligatoire, l'omission de `sources` ou `revisionInstructions` après une longue
 * grille de critique faisait refuser 10 réponses de suite au Stratège, jusqu'au plafond d'appels.
 * `.optional()` et non `.default()` : toolStrategy garde obligatoire un champ avec valeur par défaut.
 */
export const OUTPUT_DEFAULTS = { sources: [], unavailableIndicators: [], tensions: [], responses: [], revisionInstructions: null } as const;

/**
 * Réponses structurées des agents (D32). Le `title` donne son nom à l'outil interne de réponse de LangChain (toolStrategy) :
 * il doit rester stable, les tests le scriptent.
 */

/** Citation d'un extrait renvoyé par search_knowledge (D65). Le serveur retire toute source dont le chunkId n'a pas été renvoyé. */
const sources = z
  .array(
    z.object({
      chunkId: z.string().describe("chunkId exact renvoyé par search_knowledge"),
      documentId: z.string(),
      title: z.string(),
      page: z.number().int(),
      quote: z.string().max(400).describe("Courte phrase de l'extrait qui justifie le choix"),
    }),
  )
  .describe("Sources de la base documentaire qui appuient la réponse ; liste vide (ou champ omis) si aucune n'est pertinente")
  .optional();

const unavailable = z
  .array(z.string())
  .describe("Indicateurs indisponibles (historique ou profil insuffisant), signalés et non utilisés pour conclure")
  .optional();

export const analysisReport = z
  .object({
    summary: z.string().describe("Synthèse de l'analyse, 3 à 6 phrases"),
    sessionAnalyses: z
      .array(z.object({ activityId: z.string(), assessment: z.string().describe("Lecture de la séance : intensité réelle, respect de la prescription, points notables") }))
      .describe("Une entrée par nouvelle activité analysée"),
    trends: z.array(z.string()).describe("Tendances de charge et de progression, chiffrées avec les valeurs des outils"),
    signals: z.array(z.object({ level: z.enum(["info", "warning"]), message: z.string() })).describe("Signaux à transmettre au Coach et au Stratège"),
    profileUpdates: z.array(z.string()).describe("Mises à jour du profil appliquées ou refusées, avec leur raison"),
    unavailableIndicators: unavailable,
  })
  .meta({ title: "AnalysisReport", description: "Rapport final de l'Analyste" });

export const recoveryAssessment = z
  .object({
    status: z.enum(["green", "orange", "red"]).describe("green : prêt ; orange : vigilance, intensité réduite ; red : récupération prioritaire"),
    factors: z
      .array(z.object({ indicator: z.string(), observation: z.string(), impact: z.enum(["favorable", "neutral", "unfavorable"]) }))
      .describe("Indicateurs examinés et leur lecture"),
    maxIntensityZone: z.number().int().min(1).max(5).describe("Zone de FC maximale conseillée pour les prochains jours"),
    forDays: z.number().int().min(1).max(7).describe("Nombre de jours concernés par cette limite"),
    rationale: z.string().describe("Justification, 2 à 4 phrases"),
    unavailableIndicators: unavailable,
  })
  .meta({ title: "RecoveryAssessment", description: "Évaluation finale de l'agent Récupération" });

export const planProposal = z
  .object({
    baseVersion: z.number().int().nullable().describe("Version du programme sur laquelle s'appuie la proposition (lue avec get_current_plan)"),
    summary: z.string().describe("Ce qui change et pourquoi, en 2 à 4 phrases"),
    changes: z
      .array(planChangeOp)
      .describe("Modifications proposées ; liste vide si aucune modification n'est nécessaire. En révision : seulement tes corrections (nouvelles modifications)"),
    // Pas dans OUTPUT_DEFAULTS : omis, il signifie « proposition complète qui remplace la précédente » (mergeRevision).
    dropPrevious: z
      .array(z.number().int().min(0))
      .optional()
      .describe("En révision uniquement : numéros des modifications de ta proposition précédente à retirer ; les autres sont conservées et tes changes s'y ajoutent"),
    rationale: z.string().describe("Lien explicite avec l'analyse, la récupération et l'objectif"),
    tensions: z
      .array(z.string())
      .describe("Désaccords ou signaux contradictoires entre l'Analyste et la Récupération, et comment tu les tranches ; liste vide s'il n'y en a pas")
      .optional(),
    responses: z
      .array(
        z.object({
          instruction: z.string().describe("Consigne du Stratège, reprise brièvement"),
          action: z.enum(["applied", "disputed"]).describe("applied : appliquée ; disputed : contestée, preuves à l'appui"),
          justification: z.string().describe("Ce que tu as changé, ou pourquoi tu contestes, avec les valeurs des outils"),
        }),
      )
      .describe("En révision : une réponse par consigne du Stratège. Liste vide au premier tour")
      .optional(),
    sources,
  })
  .meta({ title: "PlanProposal", description: "Proposition finale du Coach" });

/** Critères de la grille de critique du Stratège (D72). */
export const CRITIQUE_CRITERIA = ["coverage", "paces", "volume", "recovery", "key_sessions", "pain_rules", "sources"] as const;
const critiqueItem = z.object({
  verdict: z.enum(["ok", "problem", "not_applicable"]),
  evidence: z.string().describe("Valeur(s) renvoyée(s) par un outil ou un rapport qui justifient le verdict"),
});

export const strategistDecision = z
  .object({
    critique: z
      .object({
        coverage: critiqueItem.describe(
          "Période couverte : à la construction, toutes les semaines jusqu'à la course (séance race le jour J) ; à la planification, la semaine visée contient bien des séances",
        ),
        paces: critiqueItem.describe("Allures prescrites cohérentes avec les allures mesurées par zone (paceZones) et l'allure de course visée"),
        volume: critiqueItem.describe(
          "Volume des semaines touchées comparé au volume réellement couru (weeklyVolumeRun) : ni hausse brutale, ni chute injustifiée. Une semaine presque vide est un problème, sauf raison explicite (douleur, récupération, affûtage)",
        ),
        recovery: critiqueItem.describe("Zone maximale et statut de la Récupération respectés"),
        key_sessions: critiqueItem.describe("Séances clés (fractionné, sortie longue) adaptées à l'objectif, ni supprimées ni empilées sans raison"),
        pain_rules: critiqueItem.describe("Règles de douleur respectées (rules et violations du brouillon, dans les vérifications du serveur)"),
        sources: critiqueItem.describe("Choix importants appuyés sur la base documentaire, ou absence de source signalée"),
      })
      .describe("Grille de critique : chaque critère est examiné avant de décider. Un seul « problem » interdit « accepted »"),
    decision: z
      .enum(["accepted", "rejected", "revise"])
      .describe("accepted : la proposition est enregistrée telle quelle ; revise : renvoyée au Coach avec des consignes ; rejected : aucun changement"),
    arbitration: z.string().describe("Comment les avis de l'Analyste, de la Récupération et du Coach ont été confrontés"),
    rationale: z.string().describe("Justification de la décision, destinée au coureur"),
    revisionInstructions: z.string().nullable().optional().describe("Consignes au Coach si decision = revise, sinon null ou omis"),
    sources,
  })
  .meta({ title: "StrategistDecision", description: "Décision finale du Stratège" });

/** Réponse complétée par le serveur : les champs facultatifs de OUTPUT_DEFAULTS sont toujours présents. */
type Filled<T> = T & { [K in keyof T & keyof typeof OUTPUT_DEFAULTS]-?: Exclude<T[K], undefined> };

export type AnalysisReport = Filled<z.infer<typeof analysisReport>>;
export type RecoveryAssessment = Filled<z.infer<typeof recoveryAssessment>>;
export type PlanProposal = Filled<z.infer<typeof planProposal>>;
export type StrategistDecision = Filled<z.infer<typeof strategistDecision>>;

/** Types tels que validés par le schéma (champs facultatifs possibles) : ceux de l'état du graphe. */
export type RawOutput = { analyst: z.infer<typeof analysisReport>; recovery: z.infer<typeof recoveryAssessment>; coach: z.infer<typeof planProposal>; strategist: z.infer<typeof strategistDecision> };

/** Complète les champs facultatifs omis par le modèle (uniquement ceux que le schéma déclare). */
export function withDefaults<T extends object>(schema: z.ZodObject, output: T): T {
  const filled: Record<string, unknown> = { ...(output as Record<string, unknown>) };
  for (const [key, value] of Object.entries(OUTPUT_DEFAULTS)) if (key in schema.shape && filled[key] === undefined) filled[key] = value;
  return filled as T;
}
