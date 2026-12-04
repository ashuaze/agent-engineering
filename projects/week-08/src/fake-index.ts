import { MemoryLifecycle } from "./lifecycle.js";
import { belongsTo, type IndexEvent, type Principal, type RecordState } from "./types.js";
interface Projection { revision: number; generation: number; value?: string; deleted: boolean }
export type Hit = Pick<IndexEvent, "id" | "revision" | "generation">;
export class FakeVectorIndex {
  private rows = new Map<string, Projection>();
  apply(event: IndexEvent, state: RecordState): void {
    if (state.revision !== event.revision || state.generation !== event.generation ||
        event.operation !== (state.deleted ? "delete" : "upsert")) throw new Error("EVENT_STATE_MISMATCH");
    const old = this.rows.get(event.id);
    if (old && old.revision >= event.revision) return;
    this.rows.set(event.id, {
      revision: event.revision, generation: event.generation,
      value: state.deleted ? undefined : state.value, deleted: state.deleted
    });
  }
  search(p: Principal, query: string): Hit[] {
    return [...this.rows.entries()]
      .filter(([id, r]) => belongsTo(p, id) && !r.deleted && r.value?.includes(query))
      .map(([id, r]) => ({ id, revision: r.revision, generation: r.generation }));
  }
}
export function project(store: MemoryLifecycle, index: FakeVectorIndex, event: IndexEvent): void {
  const state = store.resolveEvent(event);
  if (state) index.apply(event, state);
}
export function retrieve(store: MemoryLifecycle, index: FakeVectorIndex, p: Principal, query: string): RecordState[] {
  return index.search(p, query).flatMap(hit => {
    const r = store.revalidate(p, hit);
    return r ? [r] : [];
  });
}
