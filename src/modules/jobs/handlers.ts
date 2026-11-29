import { HttpError } from "../../shared/http/errors.js";
import type { GarminService } from "../garmin/garmin-sync.service.js";
import type { JobQueue } from "./job-queue.js";
import type { JobHandlers } from "./job-runner.js";

/** Marge ajoutée à la période de synchro : rattrape les activités envoyées tardivement par la montre. */
export const SYNC_OVERLAP_DAYS = 2;

/**
 * Traitements des tâches planifiées. Le traitement de `agent_run` sera ajouté à l'étape 6 (orchestration) :
 * d'ici là, les demandes d'exécution s'accumulent (regroupées en une seule) dans la file.
 */
export function createScheduledHandlers(deps: { garmin: GarminService; queue: JobQueue; now?: () => Date }): JobHandlers {
  const { garmin, queue } = deps;
  const now = deps.now ?? (() => new Date());

  return {
    async garmin_sync() {
      const status = await garmin.status();
      // Pas de clé, ou import initial jamais fait : la synchro planifiée attend que le coureur lance l'import initial (POST /garmin/sync).
      if (!status.configured) return { skipped: "clé Garmin non configurée" };
      if (!status.lastImportAt) return { skipped: "import initial pas encore lancé" };

      const sinceDays = Math.ceil((now().getTime() - status.lastImportAt.getTime()) / 86_400_000);
      const days = Math.min(365, Math.max(1, sinceDays) + SYNC_OVERLAP_DAYS);
      let result;
      try {
        result = await garmin.sync({ days });
      } catch (err) {
        // Une synchro manuelle en cours : on ne la double pas, et ce n'est pas un échec.
        if (err instanceof HttpError && err.status === 409) return { skipped: err.message };
        throw err;
      }

      if (result.createdActivityIds.length > 0) await queue.requestAgentRun(["new_activity"], result.createdActivityIds);
      return result;
    },

    async daily_recovery() {
      await queue.requestAgentRun(["daily_recovery"]);
      return { requested: "daily_recovery" };
    },

    async weekly_planning() {
      await queue.requestAgentRun(["weekly_planning"]);
      return { requested: "weekly_planning" };
    },
  };
}
