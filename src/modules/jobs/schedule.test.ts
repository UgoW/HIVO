import { describe, expect, it } from "vitest";
import { cronExpression, lastOccurrence, SCHEDULES } from "./schedule.js";

const [sync, recovery, weekly] = SCHEDULES as [(typeof SCHEDULES)[0], (typeof SCHEDULES)[0], (typeof SCHEDULES)[0]];
const tz = "Europe/Paris";
const last = (s: typeof sync, iso: string) => lastOccurrence(s, new Date(iso), tz)?.toISOString();

describe("planifications (D42)", () => {
  it("expressions cron", () => {
    expect(cronExpression(sync)).toBe("0 7,13,20 * * *");
    expect(cronExpression(recovery)).toBe("0 7 * * *");
    expect(cronExpression(weekly)).toBe("0 20 * * 0");
  });

  it("synchro : dernière occurrence à 7 h, 13 h ou 20 h heure de Paris", () => {
    expect(last(sync, "2026-01-19T09:00:00Z")).toBe("2026-01-19T06:00:00.000Z"); // 10 h → 7 h du jour
    expect(last(sync, "2026-01-19T05:59:00Z")).toBe("2026-01-18T19:00:00.000Z"); // 6 h 59 → 20 h la veille
    expect(last(sync, "2026-01-19T06:00:00Z")).toBe("2026-01-19T06:00:00.000Z"); // pile 7 h
  });

  it("bilan : 7 h heure de Paris, été comme hiver", () => {
    expect(last(recovery, "2026-07-15T12:00:00Z")).toBe("2026-07-15T05:00:00.000Z");
  });

  it("planification hebdomadaire : dimanche 20 h, y compris le jour du changement d'heure", () => {
    expect(last(weekly, "2026-01-21T12:00:00Z")).toBe("2026-01-18T19:00:00.000Z"); // mercredi → dimanche précédent
    expect(last(weekly, "2026-03-29T18:30:00Z")).toBe("2026-03-29T18:00:00.000Z"); // 29 mars : UTC+2 à 20 h
    expect(last(weekly, "2026-03-29T17:59:00Z")).toBe("2026-03-22T19:00:00.000Z");
  });
});
