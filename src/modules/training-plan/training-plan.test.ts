import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp } from "../../test-utils.js";
import { PainReport } from "../pain/pain-report.entity.js";
import { applyChanges, classifyChanges, isReductionOnly, PlanChangeError, weekStart, type PlanChangeOp, type PlanSession, type SessionInput } from "./plan-changes.js";
import { PlanChange, TrainingPlan } from "./training-plan.entity.js";
import { PlanConflictError } from "./training-plan.service.js";

const TODAY = "2026-01-12"; // lundi

const session = (day: string, type: SessionInput["type"], durationMin: number, title = type): SessionInput => ({
  day,
  type,
  title,
  durationMin,
  distanceKm: null,
  targetZone: type === "intervals" ? 4 : 2,
  paceMinSecPerKm: null,
  paceMaxSecPerKm: null,
  instructions: null,
});
const planned = (ref: string, s: SessionInput): PlanSession => ({ ...s, ref, status: "planned" });

/** Semaine du 19 janvier : 45 + 60 + 50 + 45 = 200 min. */
const week = [
  planned("lun", session("2026-01-19", "easy", 45)),
  planned("mer", session("2026-01-21", "intervals", 60)),
  planned("ven", session("2026-01-23", "easy", 50)),
  planned("dim", session("2026-01-25", "long", 45)),
];

describe("modifications du programme", () => {
  it("weekStart : semaines du lundi au dimanche", () => {
    expect(weekStart("2026-01-19")).toBe("2026-01-19");
    expect(weekStart("2026-01-25")).toBe("2026-01-19");
    expect(weekStart("2026-01-26")).toBe("2026-01-26");
  });

  it("applique ajout, modification et suppression", () => {
    const after = applyChanges(
      week,
      [
        { op: "update", ref: "lun", fields: { durationMin: 40 } },
        { op: "remove", ref: "ven" },
        { op: "add", session: session("2026-01-24", "recovery", 30) },
      ],
      TODAY,
    );
    expect(after.map((s) => [s.day, s.type, s.durationMin])).toEqual([
      ["2026-01-19", "easy", 40],
      ["2026-01-21", "intervals", 60],
      ["2026-01-24", "recovery", 30],
      ["2026-01-25", "long", 45],
    ]);
  });

  it.each<[string, PlanChangeOp[]]>([
    ["séance inconnue", [{ op: "remove", ref: "inexistante" }]],
    ["ajout dans le passé", [{ op: "add", session: session("2026-01-05", "easy", 30) }]],
    ["déplacement dans le passé", [{ op: "update", ref: "lun", fields: { day: "2026-01-02" } }]],
    ["modification invalide", [{ op: "update", ref: "lun", fields: { durationMin: null } }]],
  ])("refuse : %s", (_l, changes) => {
    expect(() => applyChanges(week, changes, TODAY)).toThrow(PlanChangeError);
  });

  it("refuse de modifier une séance passée ou déjà réalisée", () => {
    const done = [planned("x", session("2026-01-13", "easy", 30))].map((s) => ({ ...s, status: "done" as const }));
    expect(() => applyChanges(done, [{ op: "remove", ref: "x" }], TODAY)).toThrow(/passée ou déjà réalisée/);
  });
});

describe("règle D38 (comparaison avec la semaine déjà prévue)", () => {
  const classify = (changes: PlanChangeOp[]) => classifyChanges(week, applyChanges(week, changes, TODAY), changes);

  it("volume en hausse de 10 %, sans séance clé supprimée : petit ajustement", () => {
    const c = classify([{ op: "update", ref: "ven", fields: { durationMin: 70 } }]); // 200 → 220 min
    expect(c.classification).toBe("minor");
    expect(c.weeks).toEqual([{ week: "2026-01-19", beforeMin: 200, afterMin: 220, changePct: 10 }]);
  });

  it("volume en hausse de 20 % : changement important", () => {
    const c = classify([{ op: "update", ref: "ven", fields: { durationMin: 90 } }]); // 200 → 240
    expect(c.classification).toBe("major");
    expect(c.reasons[0]).toMatch(/volume de la semaine du 2026-01-19/);
  });

  it("suppression de la sortie longue : changement important, même si le volume varie peu", () => {
    const c = classifyChanges(
      [...week, planned("bonus", session("2026-01-24", "easy", 5))],
      applyChanges([...week, planned("bonus", session("2026-01-24", "easy", 5))], [{ op: "remove", ref: "bonus" }], TODAY),
      [{ op: "remove", ref: "bonus" }],
    );
    expect(c.classification).toBe("minor"); // une séance non clé : petit ajustement
    const long = classify([{ op: "update", ref: "dim", fields: { type: "easy" } }]);
    expect(long.classification).toBe("major");
    expect(long.removedKeySessions).toEqual(["dim"]);
  });

  it("plus de 2 séances touchées : changement important", () => {
    const c = classify([
      { op: "update", ref: "lun", fields: { title: "Footing A" } },
      { op: "update", ref: "ven", fields: { title: "Footing B" } },
      { op: "update", ref: "mer", fields: { title: "VMA" } },
    ]);
    expect(c.classification).toBe("major");
    expect(c.touchedSessions).toBe(3);
  });

  it("création du programme (aucune version de référence) : toujours important", () => {
    const changes: PlanChangeOp[] = [{ op: "add", session: session("2026-01-19", "easy", 30) }];
    expect(classifyChanges(null, applyChanges([], changes, TODAY), changes).classification).toBe("major");
  });
});

describe("allègement (D74)", () => {
  const check = (changes: PlanChangeOp[]) => {
    const proposed = applyChanges(week, changes, TODAY);
    return isReductionOnly(week, proposed, changes, classifyChanges(week, proposed, changes));
  };

  it("fractionné transformé en footing plus court, sortie longue supprimée : allègement", () => {
    expect(check([{ op: "update", ref: "mer", fields: { type: "easy", targetZone: 2, durationMin: 30 } }, { op: "remove", ref: "dim" }])).toBe(true);
  });

  it("séance ajoutée, allongée, montée en zone ou déplacée : pas un allègement", () => {
    expect(check([{ op: "add", session: session("2026-01-20", "recovery", 20) }])).toBe(false);
    expect(check([{ op: "update", ref: "lun", fields: { durationMin: 60 } }])).toBe(false);
    expect(check([{ op: "update", ref: "lun", fields: { targetZone: 3 } }])).toBe(false);
    expect(check([{ op: "update", ref: "lun", fields: { day: "2026-01-20" } }])).toBe(false);
    expect(check([{ op: "update", ref: "lun", fields: { type: "tempo" } }])).toBe(false);
  });
});

describe("enregistrement des versions (D27, D33, correction 1)", () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  beforeAll(async () => (t = await createTestApp()));
  afterAll(() => t.close());
  beforeEach(async () => {
    await t.dataSource.query("DELETE FROM plan_changes");
    await t.dataSource.query("DELETE FROM training_plans");
  });

  const create = (approved: boolean) =>
    t.container.plans.commit({
      baseVersion: null,
      changes: [
        { op: "add", session: session("2026-01-19", "easy", 45) },
        { op: "add", session: session("2026-01-21", "intervals", 60) },
      ],
      reason: "création",
      today: TODAY,
      approved,
    });

  it("création sans validation : en attente, rien n'est écrit", async () => {
    const r = await create(false);
    expect(r.status).toBe("requires_approval");
    expect(await t.dataSource.getRepository(TrainingPlan).count()).toBe(0);
  });

  it("création validée : version 1, séances et journal PlanChange", async () => {
    const r = await create(true);
    expect(r).toMatchObject({ status: "committed", version: 1 });
    const { version, sessions } = await t.container.plans.currentPlan();
    expect(version).toBe(1);
    expect(sessions).toHaveLength(2);
    const [change] = await t.dataSource.getRepository(PlanChange).find();
    expect(change).toMatchObject({ fromVersion: null, toVersion: 1, classification: "major", approvedByUser: true });
  });

  it("petit ajustement : nouvelle version sans validation ; les références des séances sont conservées", async () => {
    await create(true);
    const { sessions } = await t.container.plans.currentPlan();
    const easy = sessions.find((s) => s.type === "easy")!;
    const r = await t.container.plans.commit({
      baseVersion: 1,
      changes: [{ op: "update", ref: easy.ref, fields: { durationMin: 50 } }],
      reason: "léger ajout",
      today: TODAY,
      approved: false,
    });
    expect(r).toMatchObject({ status: "committed", version: 2 });
    const v2 = await t.container.plans.currentPlan();
    expect(v2.sessions.find((s) => s.ref === easy.ref)?.durationMin).toBe(50);
  });

  it("proposition périmée : conflit 409 si le programme a changé depuis la version lue (correction 1)", async () => {
    await create(true);
    await expect(
      t.container.plans.commit({ baseVersion: null, changes: [{ op: "add", session: session("2026-01-23", "easy", 30) }], reason: "x", today: TODAY, approved: true }),
    ).rejects.toBeInstanceOf(PlanConflictError);
  });

  it("modifications sans effet : unchanged, aucune version créée (D76)", async () => {
    await create(true);
    const easy = (await t.container.plans.currentPlan()).sessions.find((s) => s.type === "easy")!;
    const r = await t.container.plans.commit({ baseVersion: 1, changes: [{ op: "update", ref: easy.ref, fields: { targetZone: 2 } }], reason: "déjà en Z2", today: TODAY, approved: false });
    expect(r).toEqual({ status: "unchanged", version: 1 });
    expect(await t.dataSource.getRepository(TrainingPlan).count()).toBe(1);
  });

  it("allègement important avec une douleur active : enregistré sans validation ; une hausse attend la validation (D74)", async () => {
    await create(true);
    const { sessions } = await t.container.plans.currentPlan();
    const intervals = sessions.find((s) => s.type === "intervals")!;
    const easy = sessions.find((s) => s.type === "easy")!;
    await t.dataSource.transaction((m) => m.save(PainReport, { bodyArea: "genou", intensity: 2, note: null, reportedDay: TODAY, resolvedDay: null }));
    try {
      const up = await t.container.plans.commit({ baseVersion: 1, changes: [{ op: "update", ref: easy.ref, fields: { durationMin: 90 } }], reason: "hausse", today: TODAY, approved: false });
      expect(up.status).toBe("requires_approval");

      const down = await t.container.plans.commit({ baseVersion: 1, changes: [{ op: "remove", ref: intervals.ref }], reason: "genou", today: TODAY, approved: false });
      expect(down).toMatchObject({ status: "committed", version: 2, safetyReduction: true, classification: { classification: "major" } });
      const change = await t.dataSource.getRepository(PlanChange).findOneByOrFail({ toVersion: 2 });
      expect(change).toMatchObject({ approvedByUser: false, reason: expect.stringContaining("Allègement de sécurité") });
    } finally {
      await t.dataSource.query("DELETE FROM pain_reports");
    }
  });

  it("le même allègement sans douleur ni statut rouge attend la validation", async () => {
    await create(true);
    const intervals = (await t.container.plans.currentPlan()).sessions.find((s) => s.type === "intervals")!;
    const r = await t.container.plans.commit({ baseVersion: 1, changes: [{ op: "remove", ref: intervals.ref }], reason: "x", today: TODAY, approved: false });
    expect(r.status).toBe("requires_approval");
  });

  it("aucune modification : rien n'est écrit", async () => {
    await create(true);
    expect(await t.container.plans.commit({ baseVersion: 1, changes: [], reason: "rien", today: TODAY, approved: false })).toEqual({ status: "unchanged", version: 1 });
    expect(await t.dataSource.getRepository(TrainingPlan).count()).toBe(1);
  });
});
