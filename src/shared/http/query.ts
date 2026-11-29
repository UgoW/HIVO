import { z } from "zod";

/** Jour "YYYY-MM-DD" en paramètre de requête. */
export const dayParam = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "jour au format YYYY-MM-DD");
