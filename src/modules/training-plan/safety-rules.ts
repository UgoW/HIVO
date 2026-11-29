import { addDays, weekStart, type LocalDay } from "../../shared/time/days.js";
import { FALLBACK_MIN_PER_KM, type PlanSession, type SessionType } from "./plan-changes.js";

/**
 * Règles de prévention des blessures appliquées par le serveur (D57) : une proposition qui en enfreint une est refusée et
 * repart au Coach. Seules des règles appuyées sur une source, ou explicitement validées, sont actives.
 *
 * Aujourd'hui : uniquement les paliers de douleur déclarée (D58, gardés bloquants par prudence).
 * Les règles de progression, d'intensité, de sortie longue, de cycles et d'affûtage ont été retirées : elles reviendront
 * à partir des documents de recherche du RAG (lot 2, D59). Pour en ajouter une : une fonction de vérification ici, un
 * RuleId, une ligne dans describeRules, et des tests.
 */
export const SAFETY = {
  /** Douleur (D58) : fenêtre d'application des contraintes, durée du palier léger, durée maximale au palier modéré. */
  painWindowDays: 7,
  mildPainDays: 3,
  moderatePainMaxMinutes: 45,
} as const;

const HARD_TYPES: readonly SessionType[] = ["intervals", "tempo", "race"];
export const isHard = (s: PlanSession) => HARD_TYPES.includes(s.type) || (s.targetZone ?? 0) >= 4;
const minutesOf = (s: PlanSession) => s.durationMin ?? (s.distanceKm ?? 0) * FALLBACK_MIN_PER_KM;

export type RuleId = "pain" | "recovery" | "structure";

export interface Violation {
  rule: RuleId;
  message: string;
}

export interface SafetyContext {
  today: LocalDay;
  raceDay: LocalDay | null;
  /** Dernière évaluation de la Récupération dans l'exécution en cours : sa zone maximale est bloquante (D84). */
  recovery: { status: "green" | "orange" | "red"; forDays: number; maxIntensityZone: number } | null;
  /** Douleur active la plus forte (non déclarée résolue). */
  pain: { intensity: number; reportedDay: LocalDay; bodyArea: string } | null;
}

/** Palier de douleur (D58) : 1-3 vigilance, 4-6 récupération seulement, 7-10 suspension. */
export function painTier(intensity: number): "none" | "mild" | "moderate" | "severe" {
  if (intensity <= 0) return "none";
  if (intensity <= 3) return "mild";
  if (intensity <= 6) return "moderate";
  return "severe";
}

/** Description des règles actives, transmise aux agents (outil get_training_rules). */
export function describeRules(ctx: SafetyContext): string[] {
  const rules = [
    "Aucune règle chiffrée de progression, d'intensité ou de volume n'est imposée pour l'instant : applique les principes d'entraînement avec prudence et justifie chaque augmentation de charge par les données des outils.",
    ...STRUCTURE_RULES(ctx),
  ];
  const tier = ctx.pain ? painTier(ctx.pain.intensity) : "none";
  if (tier === "mild") rules.push(`Douleur légère (${ctx.pain!.bodyArea}, ${ctx.pain!.intensity}/10) : aucune séance intense (fractionné, tempo, course ou zone 4-5) pendant ${SAFETY.mildPainDays} jours à partir du ${ctx.pain!.reportedDay}.`);
  if (tier === "moderate") rules.push(`Douleur modérée (${ctx.pain!.bodyArea}, ${ctx.pain!.intensity}/10) : sur les ${SAFETY.painWindowDays} prochains jours, uniquement des séances easy ou recovery, en zone 2 au plus, de ${SAFETY.moderatePainMaxMinutes} min au plus.`);
  if (ctx.recovery && ctx.recovery.maxIntensityZone < 5) {
    rules.push(`Récupération (${ctx.recovery.status}) : aucune séance au-dessus de la zone ${ctx.recovery.maxIntensityZone} pendant ${ctx.recovery.forDays} jour(s) à partir du ${ctx.today} (une séance intense sans zone compte comme zone 4).`);
  }
  if (tier === "severe") rules.push(`Douleur forte (${ctx.pain!.bodyArea}, ${ctx.pain!.intensity}/10) : aucune séance de course sur les ${SAFETY.painWindowDays} prochains jours ; recommander de consulter un professionnel de santé.`);
  return rules;
}

/**
 * Vérifie un programme. `weeks` (semaines touchées par la proposition, ou toutes à la création) servira aux futures règles
 * hebdomadaires ; les règles de douleur portent toujours sur les jours à venir.
 */
export function checkSafety(sessions: PlanSession[], ctx: SafetyContext, _weeks: Set<LocalDay> | "all"): Violation[] {
  const violations: Violation[] = checkRecoveryLimit(sessions, ctx);
  if (!ctx.pain) return violations;

  const tier = painTier(ctx.pain.intensity);
  const end = tier === "mild" ? addDays(ctx.pain.reportedDay, SAFETY.mildPainDays - 1) : addDays(ctx.today, SAFETY.painWindowDays - 1);
  for (const s of sessions.filter((x) => x.day >= ctx.today && x.day <= end)) {
    if (tier === "mild" && isHard(s)) violations.push({ rule: "pain", message: `${s.day} : séance intense malgré une douleur déclarée (${ctx.pain.intensity}/10)` });
    if (tier === "moderate" && (!["easy", "recovery"].includes(s.type) || (s.targetZone ?? 1) > 2 || minutesOf(s) > SAFETY.moderatePainMaxMinutes)) {
      violations.push({ rule: "pain", message: `${s.day} : seules des séances easy/recovery en zone 2 au plus et de ${SAFETY.moderatePainMaxMinutes} min au plus sont permises (douleur ${ctx.pain.intensity}/10)` });
    }
    if (tier === "severe") violations.push({ rule: "pain", message: `${s.day} : aucune séance de course tant que la douleur forte (${ctx.pain.intensity}/10) n'est pas résolue` });
  }
  return violations;
}

/** Intitulés qui désignent un jour de repos : un repos n'est pas une séance (il gonflerait le volume). */
const REST_TITLE = /^\s*(jour de\s+)?(repos|rest)\b/i;

const STRUCTURE_RULES = (ctx: SafetyContext) => [
  "Un jour de repos est un jour sans séance : ne crée jamais de séance « Repos ».",
  ...(ctx.raceDay
    ? [`Construction du programme : il couvre chaque semaine jusqu'à la course (aucune semaine sans séance), avec exactement une séance race le ${ctx.raceDay}, et aucune séance après.`]
    : []),
];

/**
 * Invariants de structure du programme, vérifiés par le code et non par le jugement des agents (test E2E n°2) :
 * à la création, une seule séance race, le jour de la course, et rien après ; jamais de séance « Repos ».
 */
export function checkStructure(sessions: PlanSession[], ctx: SafetyContext, isCreation: boolean): Violation[] {
  const violations: Violation[] = [];
  for (const s of sessions.filter((x) => x.status === "planned" && x.day >= ctx.today && REST_TITLE.test(x.title))) {
    violations.push({ rule: "structure", message: `${s.day} : « ${s.title} » est un jour de repos, pas une séance ; supprime-la (un jour sans séance est un jour de repos)` });
  }
  if (isCreation && ctx.raceDay) {
    const races = sessions.filter((x) => x.type === "race");
    if (races.length !== 1 || races[0]!.day !== ctx.raceDay) {
      violations.push({ rule: "structure", message: `le programme doit contenir exactement une séance race, le jour de la course (${ctx.raceDay}) ; trouvé : ${races.length ? races.map((x) => x.day).join(", ") : "aucune"}` });
    }
    const after = sessions.filter((x) => x.day > ctx.raceDay!);
    if (after.length) violations.push({ rule: "structure", message: `aucune séance après la course (${ctx.raceDay}) ; trouvé : ${after.map((x) => x.day).join(", ")}` });
    // Couverture (test E2E n°4 : une création s'arrêtait au 08/12, puis sautait à la course) : chaque semaine jusqu'à la course a des séances.
    const covered = new Set(sessions.map((x) => weekStart(x.day)));
    const empty: LocalDay[] = [];
    for (let w = weekStart(addDays(ctx.today, 1)); w <= weekStart(ctx.raceDay); w = addDays(w, 7)) if (!covered.has(w)) empty.push(w);
    if (empty.length) violations.push({ rule: "structure", message: `le programme doit couvrir chaque semaine jusqu'à la course ; semaine(s) sans séance : ${empty.join(", ")}` });
  }
  return violations;
}

/** Zone d'une séance pour la règle de récupération : sa zone cible, ou la zone 4 pour une séance intense sans zone. */
const zoneOfSession = (s: PlanSession) => s.targetZone ?? (isHard(s) ? 4 : 1);

/**
 * D84 : la zone maximale conseillée par la Récupération est bloquante pendant `forDays` jours, à partir du jour même. Raison
 * (docs/agents.md, incohérence 1) : elle n'était qu'un avis, alors que la douleur est bloquante. Seules les séances prévues comptent.
 */
function checkRecoveryLimit(sessions: PlanSession[], ctx: SafetyContext): Violation[] {
  const r = ctx.recovery;
  if (!r || r.maxIntensityZone >= 5) return [];
  const end = addDays(ctx.today, r.forDays - 1);
  return sessions
    .filter((s) => s.status === "planned" && s.day >= ctx.today && s.day <= end && zoneOfSession(s) > r.maxIntensityZone)
    .map((s) => ({
      rule: "recovery" as const,
      message: `${s.day} : « ${s.title} » en zone ${zoneOfSession(s)}, au-dessus de la zone ${r.maxIntensityZone} conseillée par la Récupération (${r.status}) jusqu'au ${end}`,
    }));
}
