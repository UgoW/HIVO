import { EventEmitter } from "node:events";

/** Événements d'une exécution, diffusés en direct par SSE (D45). */
export type RunEvent =
  | { type: "node_started"; node: string; at: string }
  | { type: "node_finished"; node: string; at: string; summary?: string }
  | { type: "awaiting_approval"; at: string; reasons: string[] }
  | { type: "run_finished"; at: string; status: string; outcome: string | null };

/** Bus d'événements en mémoire (un seul processus, D10). Les événements passés se relisent dans la base. */
export function createRunEvents() {
  const bus = new EventEmitter();
  bus.setMaxListeners(100);
  return {
    emit(runId: string, event: RunEvent): void {
      bus.emit(runId, event);
    },
    subscribe(runId: string, listener: (event: RunEvent) => void): () => void {
      bus.on(runId, listener);
      return () => bus.off(runId, listener);
    },
  };
}

export type RunEvents = ReturnType<typeof createRunEvents>;
