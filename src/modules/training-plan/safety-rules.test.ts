import { describe, expect, it } from "vitest";
import type { PlanSession, SessionType } from "./plan-changes.js";
import { addDays as addDaysUtc } from "../../shared/time/days.js";
import { checkSafety, checkStructure, describeRules, painTier, type SafetyContext } from "./safety-rules.js";

let n = 0;
const s = (day: string, type: SessionType, durationMin: number, targetZone: number | null = null): PlanSession => ({
  ref: `r${n++}`, day, type, title: type, durationMin, distanceKm: null, targetZone, paceMinSecPerKm: null, paceMaxSecPerKm: null, instructions: null, status: "planned",
});
const ctx = (over: Partial<SafetyContext> = {}): SafetyContext => ({ today: "2026-01-12", raceDay: null, recovery: null, pain: null, ...over });
const pain = (intensity: number, reportedDay = "2026-01-12") => ctx({ pain: { intensity, reportedDay, bodyArea: "genou" } });
const rules = (sessions: PlanSession[], c = ctx()) => checkSafety(sessions, c, "all").map((v) => v.rule);

describe("règles de prévention (D57)", () => {
  it("sans douleur, aucune règle chiffrée n'est imposée (les autres viendront du RAG, D59)", () => {
    const heavy = ["13", "14", "15", "16", "17", "18"].map((d) => s(`2026-01-${d}`, "intervals", 90, 5));
    expect(rules(heavy)).toEqual([]);
    // Seules restent la mention « aucune règle chiffrée » et la règle de structure sur les jours de repos.
    expect(describeRules(ctx())).toHaveLength(2);
  });
});

describe("douleur déclarée (D58)", () => {
  it("paliers", () => {
    expect([0, 1, 3, 4, 6, 7, 10].map(painTier)).toEqual(["none", "mild", "mild", "moderate", "moderate", "severe", "severe"]);
  });

  it("1-3 : pas d'intensité pendant 3 jours à partir de la déclaration, puis plus de contrainte", () => {
    expect(rules([s("2026-01-14", "intervals", 40)], pain(2))).toEqual(["pain"]);
    expect(rules([s("2026-01-15", "intervals", 40)], pain(2))).toEqual([]);
    expect(rules([s("2026-01-13", "easy", 50, 2)], pain(2))).toEqual([]);
    expect(rules([s("2026-01-13", "easy", 30, 4)], pain(2))).toEqual(["pain"]); // zone 4 = intense
  });

  it("4-6 : seulement easy/recovery, zone 2 au plus, 45 min au plus, sur 7 jours", () => {
    expect(rules([s("2026-01-13", "easy", 40, 2)], pain(5))).toEqual([]);
    expect(rules([s("2026-01-13", "easy", 50, 2)], pain(5))).toEqual(["pain"]);
    expect(rules([s("2026-01-13", "easy", 40, 3)], pain(5))).toEqual(["pain"]);
    expect(rules([s("2026-01-13", "long", 40)], pain(5))).toEqual(["pain"]);
    expect(rules([s("2026-01-20", "long", 60)], pain(5))).toEqual([]); // au-delà de 7 jours
  });

  it("7-10 : aucune séance de course sur 7 jours, et recommandation de consulter", () => {
    expect(rules([s("2026-01-13", "recovery", 20, 1)], pain(8))).toEqual(["pain"]);
    expect(describeRules(pain(8)).at(-1)).toMatch(/consulter un professionnel/);
  });

  it("les séances passées ne sont pas concernées ; intensité 0 = aucune contrainte", () => {
    expect(rules([s("2026-01-10", "intervals", 40)], pain(8))).toEqual([]);
    expect(rules([s("2026-01-13", "intervals", 40)], pain(0))).toEqual([]);
  });
});

describe("limite de la Récupération (D84)", () => {
  const orange = (forDays = 2) => ctx({ recovery: { status: "orange", forDays, maxIntensityZone: 2 } });
  const recoveryRules = (sessions: PlanSession[], c: SafetyContext) => checkSafety(sessions, c, "all").filter((v) => v.rule === "recovery");

  it("orange limité à Z2 pendant 2 jours : Z4 demain refusée, Z4 dans 2 jours acceptée", () => {
    expect(recoveryRules([s("2026-01-13", "intervals", 40, 4)], orange())).toHaveLength(1);
    expect(recoveryRules([s("2026-01-14", "intervals", 40, 4)], orange())).toEqual([]);
  });

  it("une séance intense sans zone compte comme Z4 ; un footing Z2 passe ; une séance réalisée ne compte pas", () => {
    expect(recoveryRules([s("2026-01-12", "tempo", 30)], orange())).toHaveLength(1);
    expect(recoveryRules([s("2026-01-12", "easy", 30, 2)], orange())).toEqual([]);
    expect(recoveryRules([{ ...s("2026-01-12", "intervals", 40, 4), status: "done" }], orange())).toEqual([]);
  });

  it("zone maximale 5 : aucune contrainte ; la règle est annoncée aux agents sinon", () => {
    expect(recoveryRules([s("2026-01-12", "intervals", 40, 5)], ctx({ recovery: { status: "green", forDays: 3, maxIntensityZone: 5 } }))).toEqual([]);
    expect(describeRules(orange()).join(" ")).toMatch(/aucune séance au-dessus de la zone 2 pendant 2 jour/);
  });
});

describe("invariants de structure (test E2E n°2)", () => {
  const race = (day: string) => ({ ...s(day, "race", 50, 4), title: "10 km" });
  const c = ctx({ raceDay: "2026-03-01" });
  const msgs = (sessions: PlanSession[], creation = true) => checkStructure(sessions, c, creation).map((v) => v.message);

  /** Une séance par semaine, du 13 janvier à la semaine de la course (2026-03-01, un dimanche). */
  const weekly = (from = 0) => Array.from({ length: 7 - from }, (_, i) => s(addDaysUtc("2026-01-13", 7 * (i + from)), "easy", 40));

  it("création : exactement une séance race, le jour de la course, et rien après", () => {
    expect(msgs([...weekly(), race("2026-03-01")])).toEqual([]);
    expect(msgs([...weekly()])[0]).toMatch(/exactement une séance race.*trouvé : aucune/);
    expect(msgs([...weekly(), race("2026-02-28")])[0]).toMatch(/trouvé : 2026-02-28/);
    expect(msgs([...weekly(), race("2026-03-01"), s("2026-03-03", "easy", 30)])[0]).toMatch(/aucune séance après la course/);
  });

  it("création : chaque semaine jusqu'à la course a au moins une séance (test E2E n°4)", () => {
    // Deux semaines, puis directement la course : les semaines du 26 janvier au 16 février sont vides.
    const gap = msgs([s("2026-01-13", "easy", 40), s("2026-01-20", "easy", 40), race("2026-03-01")]);
    expect(gap).toEqual([expect.stringMatching(/semaine\(s\) sans séance : 2026-01-26, 2026-02-02, 2026-02-09, 2026-02-16$/)]);
  });

  it("hors création, l'absence de course n'est pas vérifiée", () => {
    expect(msgs([s("2026-01-13", "easy", 40)], false)).toEqual([]);
  });

  it("un « Repos » n'est pas une séance ; « Marche active » ou « Récupération » restent permises", () => {
    const rest = { ...s("2026-01-14", "recovery", 30), title: "Repos" };
    expect(msgs([rest, ...weekly(), race("2026-03-01")])).toEqual([expect.stringMatching(/jour de repos, pas une séance/)]);
    expect(msgs([{ ...rest, title: "Jour de repos" }], false)).toHaveLength(1);
    expect(msgs([{ ...rest, title: "Marche active" }, { ...rest, title: "Récupération" }], false)).toEqual([]);
  });
});
