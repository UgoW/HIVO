import { IsNull, MoreThanOrEqual, type DataSource } from "typeorm";
import { addDays } from "../../shared/time/days.js";
import { PainReport } from "./pain-report.entity.js";

export function createPainService(deps: { dataSource: DataSource }) {
  const { dataSource } = deps;
  const repo = () => dataSource.getRepository(PainReport);
  return {
    active: () => repo().find({ where: { resolvedDay: IsNull() }, order: { intensity: "DESC", reportedDay: "DESC" } }),
    /** Douleur active la plus forte, utilisée par les règles de sécurité (D58). */
    async strongestActive(): Promise<PainReport | null> {
      return (await this.active()).find((p) => p.intensity > 0) ?? null;
    },
    recent: (today: string, days = 30) => repo().find({ where: { reportedDay: MoreThanOrEqual(addDays(today, -days)) }, order: { reportedDay: "DESC" } }),
  };
}

export type PainService = ReturnType<typeof createPainService>;
