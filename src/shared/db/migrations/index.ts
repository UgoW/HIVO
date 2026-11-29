import { InitActivitiesImports1795905772463 } from "./1795905772463-InitActivitiesImports.js";
import { GarminWellness1795906868866 } from "./1795906868866-GarminWellness.js";
import { Knowledge1795949859996 } from "./1795949859996-Knowledge.js";
import { PainReports1795912713082 } from "./1795912713082-PainReports.js";
import { AgentRuns1795908785650 } from "./1795908785650-AgentRuns.js";
import { ProfileGoalPlan1795908222305 } from "./1795908222305-ProfileGoalPlan.js";
import { Jobs1795907476675 } from "./1795907476675-Jobs.js";
import { UserMessages1795958332815 } from "./1795958332815-UserMessages.js";

/**
 * Liste ordonnée des migrations, exécutées automatiquement au démarrage (migrationsRun).
 * Après `npm run migration:generate -- src/shared/db/migrations/<Nom>`, importer la classe générée ici.
 */
export const migrations: Function[] = [InitActivitiesImports1795905772463, GarminWellness1795906868866, Jobs1795907476675, ProfileGoalPlan1795908222305, AgentRuns1795908785650, PainReports1795912713082, Knowledge1795949859996, UserMessages1795958332815];
