import { randomUUID } from "node:crypto";
import { z } from "zod";
import { weekStart, type LocalDay } from "../../shared/time/days.js";

export const SESSION_TYPES = ["easy", "long", "intervals", "tempo", "recovery", "race"] as const;
export type SessionType = (typeof SESSION_TYPES)[number];

/** Séances clés au sens de D38 : fractionné et sortie longue. */
export const KEY_SESSION_TYPES: readonly SessionType[] = ["intervals", "long"];

/** Seuils de la règle D38 (validés dans le plan). */
export const MAJOR_VOLUME_CHANGE = 0.15;
export const MAJOR_TOUCHED_SESSIONS = 2;
/** Pour une séance sans durée, durée estimée à partir de la distance (6 min/km). */
export const FALLBACK_MIN_PER_KM = 6;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "jour au format YYYY-MM-DD");

/** Une séance telle que le Coach la prescrit (D55 : zone de FC cible + allure indicative). */
export const sessionInput = z
  .object({
    day: day.describe("Jour de la séance, YYYY-MM-DD"),
    type: z.enum(SESSION_TYPES).describe("easy = footing, long = sortie longue, intervals = fractionné, tempo = allure soutenue, recovery = récupération, race = course"),
    title: z.string().min(1).max(120),
    durationMin: z.number().positive().max(600).nullable().describe("Durée prévue en minutes"),
    distanceKm: z.number().positive().max(100).nullable().describe("Distance prévue en km"),
    targetZone: z.number().int().min(1).max(5).nullable().describe("Zone de FC de Karvonen visée (1 à 5)"),
    paceMinSecPerKm: z.number().int().min(150).max(900).nullable().describe("Allure indicative la plus rapide, en secondes par km"),
    paceMaxSecPerKm: z.number().int().min(150).max(900).nullable().describe("Allure indicative la plus lente, en secondes par km"),
    instructions: z.string().max(2000).nullable().describe("Consignes : échauffement, répétitions, récupérations, retour au calme"),
  })
  .refine((s) => s.durationMin != null || s.distanceKm != null, "durée ou distance obligatoire")
  .refine((s) => s.paceMinSecPerKm == null || s.paceMaxSecPerKm == null || s.paceMinSecPerKm <= s.paceMaxSecPerKm, "fourchette d'allure inversée");

export type SessionInput = z.infer<typeof sessionInput>;

export const planChangeOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), session: sessionInput }),
  z.object({
    op: z.literal("update"),
    ref: z.string().describe("Référence de la séance existante (champ ref)"),
    fields: z
      .object({
        day: day.optional(),
        type: z.enum(SESSION_TYPES).optional(),
        title: z.string().min(1).max(120).optional(),
        durationMin: z.number().positive().max(600).nullable().optional(),
        distanceKm: z.number().positive().max(100).nullable().optional(),
        targetZone: z.number().int().min(1).max(5).nullable().optional(),
        paceMinSecPerKm: z.number().int().min(150).max(900).nullable().optional(),
        paceMaxSecPerKm: z.number().int().min(150).max(900).nullable().optional(),
        instructions: z.string().max(2000).nullable().optional(),
      })
      .describe("Seuls les champs à modifier"),
  }),
  z.object({ op: z.literal("remove"), ref: z.string() }),
]);

export type PlanChangeOp = z.infer<typeof planChangeOp>;

/** Séance d'un programme, sous la forme manipulée par les calculs (indépendante de la base). */
export interface PlanSession extends SessionInput {
  ref: string;
  status: "planned" | "done" | "skipped";
}

export class PlanChangeError extends Error {}

/**
 * Applique des modifications à une liste de séances, sans rien écrire.
 * Refuse de toucher une séance passée ou déjà réalisée, ou d'en créer une dans le passé.
 */
export function applyChanges(current: PlanSession[], changes: PlanChangeOp[], today: LocalDay): PlanSession[] {
  const byRef = new Map(current.map((s) => [s.ref, { ...s }]));
  for (const c of changes) {
    if (c.op === "add") {
      if (c.session.day < today) throw new PlanChangeError(`impossible d'ajouter une séance dans le passé (${c.session.day})`);
      const ref = randomUUID();
      byRef.set(ref, { ...c.session, ref, status: "planned" });
      continue;
    }
    const existing = byRef.get(c.ref);
    if (!existing) throw new PlanChangeError(`séance inconnue : ${c.ref}`);
    if (existing.day < today || existing.status !== "planned") {
      throw new PlanChangeError(`la séance ${c.ref} est passée ou déjà réalisée : elle ne peut plus être modifiée`);
    }
    if (c.op === "remove") {
      byRef.delete(c.ref);
    } else {
      const updated = { ...existing, ...c.fields };
      if (updated.day < today) throw new PlanChangeError(`impossible de déplacer une séance dans le passé (${updated.day})`);
      const check = sessionInput.safeParse(updated);
      if (!check.success) throw new PlanChangeError(`modification invalide pour ${c.ref} : ${check.error.issues[0]?.message}`);
      byRef.set(c.ref, updated);
    }
  }
  return [...byRef.values()].sort((a, b) => a.day.localeCompare(b.day));
}

export { weekStart };

const minutesOf = (s: SessionInput) => s.durationMin ?? (s.distanceKm ?? 0) * FALLBACK_MIN_PER_KM;

function weeklyVolume(sessions: SessionInput[]): Map<LocalDay, number> {
  const volumes = new Map<LocalDay, number>();
  for (const s of sessions) volumes.set(weekStart(s.day), (volumes.get(weekStart(s.day)) ?? 0) + minutesOf(s));
  return volumes;
}

export interface Classification {
  classification: "minor" | "major";
  reasons: string[];
  touchedSessions: number;
  removedKeySessions: string[];
  weeks: { week: LocalDay; beforeMin: number; afterMin: number; changePct: number | null }[];
}

/**
 * Règle D38 : un changement est « important » s'il modifie le volume d'une semaine de plus de 15 %, supprime une séance clé
 * (fractionné ou sortie longue) ou touche plus de 2 séances. La comparaison se fait avec la version déjà prévue de la même
 * semaine (point 6 de la revue). Sans version de référence (création du programme), le changement est toujours important.
 */
export function classifyChanges(current: PlanSession[] | null, proposed: PlanSession[], changes: PlanChangeOp[]): Classification {
  const reasons: string[] = [];
  const currentByRef = new Map((current ?? []).map((s) => [s.ref, s]));

  const removedKeySessions = changes.flatMap((c) => {
    const before = c.op === "add" ? undefined : currentByRef.get(c.ref);
    if (!before || !KEY_SESSION_TYPES.includes(before.type)) return [];
    if (c.op === "remove") return [before.ref];
    if (c.op === "update" && c.fields.type && !KEY_SESSION_TYPES.includes(c.fields.type)) return [before.ref];
    return [];
  });

  const touchedSessions = changes.length;
  const before = weeklyVolume(current ?? []);
  const after = weeklyVolume(proposed);
  const touchedWeeks = new Set<LocalDay>();
  for (const c of changes) {
    if (c.op === "add") touchedWeeks.add(weekStart(c.session.day));
    else {
      const b = currentByRef.get(c.ref);
      if (b) touchedWeeks.add(weekStart(b.day));
      if (c.op === "update" && c.fields.day) touchedWeeks.add(weekStart(c.fields.day));
    }
  }
  const weeks = [...touchedWeeks].sort().map((week) => {
    const beforeMin = before.get(week) ?? 0;
    const afterMin = after.get(week) ?? 0;
    return { week, beforeMin, afterMin, changePct: beforeMin === 0 ? null : ((afterMin - beforeMin) / beforeMin) * 100 };
  });

  if (current === null) reasons.push("création du programme : aucune version de référence");
  for (const w of weeks) {
    if (w.changePct === null ? w.afterMin > 0 : Math.abs(w.changePct) > MAJOR_VOLUME_CHANGE * 100) {
      reasons.push(`volume de la semaine du ${w.week} : ${Math.round(w.beforeMin)} → ${Math.round(w.afterMin)} min`);
    }
  }
  if (removedKeySessions.length > 0) reasons.push(`séance(s) clé(s) supprimée(s) : ${removedKeySessions.length}`);
  if (touchedSessions > MAJOR_TOUCHED_SESSIONS) reasons.push(`${touchedSessions} séances touchées (plus de ${MAJOR_TOUCHED_SESSIONS})`);

  return { classification: reasons.length > 0 ? "major" : "minor", reasons, touchedSessions, removedKeySessions, weeks };
}

/** Intensité croissante des types de séance, pour reconnaître un allègement (D74). */
const INTENSITY_RANK: Record<SessionType, number> = { recovery: 0, easy: 1, long: 2, tempo: 3, intervals: 4, race: 5 };

/**
 * D74 : le changement ne fait qu'alléger le programme. Aucune séance ajoutée ni déplacée ; aucune séance ne gagne en durée,
 * en distance, en zone ou en intensité de type ; aucune semaine ne voit son volume augmenter. Les suppressions sont permises.
 */
export function isReductionOnly(current: PlanSession[], proposed: PlanSession[], changes: PlanChangeOp[], classification: Classification): boolean {
  const before = new Map(current.map((s) => [s.ref, s]));
  const after = new Map(proposed.map((s) => [s.ref, s]));
  const grows = (a: number | null, b: number | null) => b != null && (a == null || b > a);
  for (const c of changes) {
    if (c.op === "add") return false;
    if (c.op === "remove") continue;
    const b = before.get(c.ref);
    const a = after.get(c.ref);
    if (!b || !a || a.day !== b.day) return false;
    if (grows(b.durationMin, a.durationMin) || grows(b.distanceKm, a.distanceKm) || grows(b.targetZone, a.targetZone)) return false;
    if (INTENSITY_RANK[a.type] > INTENSITY_RANK[b.type]) return false;
  }
  return classification.weeks.every((w) => w.afterMin <= w.beforeMin);
}

/** Les deux programmes ont exactement les mêmes séances (même référence, mêmes champs). */
export function sameSessions(a: PlanSession[], b: PlanSession[]): boolean {
  const key = (l: PlanSession[]) => JSON.stringify([...l].sort((x, y) => x.ref.localeCompare(y.ref)).map((s) => Object.entries(s).sort()));
  return key(a) === key(b);
}

/** Résumé d'un programme (D88) : partagé par le brouillon du Coach et les vérifications du serveur du Stratège. */
export function programSummary(sessions: PlanSession[], today: LocalDay) {
  const upcoming = sessions.filter((s) => s.status === "planned" && s.day >= today);
  const perWeek = new Map<LocalDay, number>();
  for (const s of upcoming) perWeek.set(weekStart(s.day), (perWeek.get(weekStart(s.day)) ?? 0) + minutesOf(s));
  return {
    sessions: upcoming.length,
    firstDay: upcoming[0]?.day ?? null,
    lastDay: upcoming.at(-1)?.day ?? null,
    raceSessions: upcoming.filter((s) => s.type === "race").map((s) => s.day),
    plannedMinutesPerWeek: Object.fromEntries([...perWeek].map(([w, m]) => [w, Math.round(m)])),
  };
}

/**
 * Révision par corrections (D87) : les modifications précédentes, moins celles dont le numéro est dans `drop`, puis les
 * nouvelles. Sans `drop` (champ omis), la proposition est une version complète qui remplace la précédente.
 */
export function mergeRevision(previous: PlanChangeOp[], drop: number[] | undefined, changes: PlanChangeOp[]): PlanChangeOp[] {
  if (drop === undefined) return changes;
  const dropped = new Set(drop);
  return [...previous.filter((_, i) => !dropped.has(i)), ...changes];
}
