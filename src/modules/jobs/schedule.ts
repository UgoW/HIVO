import { addDays, toLocalDay } from "../../shared/time/days.js";
import { localDateTimeToUtc } from "../../shared/time/local-time.js";
import type { JobType } from "./job.entity.js";

/** Planification dans le fuseau du coureur : heures du jour, minute, et éventuellement un jour de la semaine (0 = dimanche). */
export interface Schedule {
  jobType: Exclude<JobType, "agent_run">;
  hours: number[];
  minute: number;
  weekday?: number;
}

/**
 * Horaires validés (D42). L'ordre compte : à 7 h, la synchro est mise en file avant le bilan,
 * qui s'exécute donc avec les données du matin (la file traite les tâches dans l'ordre).
 */
export const SCHEDULES: Schedule[] = [
  { jobType: "garmin_sync", hours: [7, 13, 20], minute: 0 },
  { jobType: "daily_recovery", hours: [7], minute: 0 },
  { jobType: "weekly_planning", hours: [20], minute: 0, weekday: 0 },
];

export function cronExpression(s: Schedule): string {
  return `${s.minute} ${s.hours.join(",")} * * ${s.weekday ?? "*"}`;
}

const pad = (n: number) => String(n).padStart(2, "0");
const weekdayOf = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

/** Dernière occurrence de la planification à `now` ou avant, ou null s'il n'y en a pas dans les 8 derniers jours. */
export function lastOccurrence(s: Schedule, now: Date, timeZone: string): Date | null {
  const today = toLocalDay(now, timeZone);
  const hours = [...s.hours].sort((a, b) => b - a);
  for (let back = 0; back <= 8; back++) {
    const day = addDays(today, -back);
    if (s.weekday != null && weekdayOf(day) !== s.weekday) continue;
    for (const h of hours) {
      const at = localDateTimeToUtc(`${day} ${pad(h)}:${pad(s.minute)}:00`, timeZone);
      if (at.getTime() <= now.getTime()) return at;
    }
  }
  return null;
}
