import { Router } from "express";
import type { DataSource } from "typeorm";
import { z } from "zod";
import { ATHLETE_PROFILE_ID, AthleteProfile } from "./athlete-profile.entity.js";

/** Saisie manuelle du profil (D54, D56). Les bornes sont celles de assertHrProfile (heart-rate.ts). */
const patchBody = z
  .object({
    sex: z.enum(["male", "female"]),
    maxHr: z.number().int().min(100).max(240),
    restingHr: z.number().int().min(25).max(120),
    vo2Max: z.number().min(10).max(95).nullable(),
  })
  .partial()
  .strict();

const EMPTY = { id: ATHLETE_PROFILE_ID, sex: null, maxHr: null, restingHr: null, vo2Max: null };

export function athleteProfileRoutes(dataSource: DataSource): Router {
  const router = Router();
  const repo = () => dataSource.getRepository(AthleteProfile);

  router.get("/", async (_req, res) => {
    res.json((await repo().findOneBy({ id: ATHLETE_PROFILE_ID })) ?? EMPTY);
  });

  router.patch("/", async (req, res) => {
    const patch = patchBody.parse(req.body);
    const saved = await dataSource.transaction(async (m) => {
      const current = (await m.findOneBy(AthleteProfile, { id: ATHLETE_PROFILE_ID })) ?? EMPTY;
      const next = { ...current, ...patch };
      if (next.maxHr != null && next.restingHr != null && next.maxHr <= next.restingHr) {
        throw new z.ZodError([{ code: "custom", path: ["maxHr"], message: "la FC max doit être supérieure à la FC au repos", input: next.maxHr }]);
      }
      return m.save(AthleteProfile, next);
    });
    res.json(saved);
  });

  return router;
}
