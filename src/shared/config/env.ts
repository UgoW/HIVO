import { z } from "zod";

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
    DATABASE_PATH: z.string().min(1).default("./data/evo.db"),
    RAW_STORAGE_DIR: z.string().min(1).default("./data/raw"),
    /** Sauvegarde de l'état des graphes LangGraph (reprise après arrêt, pause en attente de validation). */
    CHECKPOINT_DB_PATH: z.string().min(1).default("./data/checkpoints.db"),
    ATHLETE_TZ: z.string().refine(isValidTimeZone, "fuseau horaire IANA invalide (ex. Europe/Paris)"),
    CORS_ORIGIN: z.url().optional().or(z.literal("").transform(() => undefined)),
    /** Clé de chiffrement des secrets au repos (clé Garmin), 32 octets en base64. */
    ENCRYPTION_KEY: z
      .string()
      .refine((v) => Buffer.from(v, "base64").length === 32, "doit faire 32 octets encodés en base64 (openssl rand -base64 32)"),
    /** Clé Anthropic (D2). Facultative au démarrage : sans elle, l'API tourne mais les agents ne peuvent pas s'exécuter. */
    ANTHROPIC_API_KEY: z.string().min(1).optional().or(z.literal("").transform(() => undefined)),
    ANTHROPIC_MODEL: z.string().min(1).default("claude-haiku-5-5"),
    /** Embeddings locaux du RAG (D61, D67) : modèle et dossier où il est téléchargé une fois. */
    EMBEDDINGS_MODEL: z.string().min(1).default("Xenova/multilingual-e5-small"),
    EMBEDDINGS_CACHE_DIR: z.string().min(1).default("./data/models"),
    /** false : pas de planification automatique ni de rattrapage (utile pour maîtriser les appels au LLM pendant des essais). */
    SCHEDULER_ENABLED: z.stringbool().default(true),
    GARMIN_API_BASE: z
      .url()
      .default("https://personal.connectapi.garmin.com")
      .transform((v) => v.replace(/\/+$/, "")),
  });

export type Config = z.output<typeof envSchema>;

/** Lit et valide les variables d'environnement. Lève une erreur lisible si une valeur manque ou est invalide. */
export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`Configuration invalide :\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
