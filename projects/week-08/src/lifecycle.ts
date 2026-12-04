import { belongsTo, recordId, type Candidate, type Decision, type IndexEvent, type Principal, type RecordState } from "./types.js";

// Single-process, owner-private teaching kernel. Not an auth service.
export class MemoryLifecycle {
  private records = new Map<string, RecordState>();
  private processed = new Set<string>();
  private events: IndexEvent[] = [];

  constructor(private readonly allowedKeys: ReadonlySet<string> = new Set(["preferences.language", "preferences.technical_language"])) {}

  read(p: Principal, key: string): RecordState | undefined {
    const r = this.records.get(recordId(p, key));
    return r ? { ...r } : undefined;
  }

  write(p: Principal, c: Candidate, expectedRevision: number): Decision {
    if (!this.allowedKeys.has(c.key) || !c.eventId.trim() || !c.value.trim() || c.value.length > 256 ||
        !Number.isFinite(c.observedAt) || c.observedAt < 0 || !Number.isSafeInteger(c.generation) || c.generation < 1 ||
        (c.source !== "explicit" && c.source !== "inferred")) return "REJECT";
    const id = recordId(p, c.key);
    const eventKey = JSON.stringify([id, c.eventId]);
    // Assumption: trusted event IDs are immutable; no caller can reuse an ID for different payloads.
    if (this.processed.has(eventKey)) return "NOOP";
    const old = this.records.get(id);
    if ((old?.revision ?? 0) !== expectedRevision) throw new Error("VERSION_CONFLICT");
    if (c.generation !== (old?.generation ?? 1)) return "REJECT";
    if (old?.deleted && c.source !== "explicit") return "REJECT";
    if (old && c.observedAt <= old.observedAt) return "REJECT";
    // Preference-specific policy: inference cannot replace or refresh explicit evidence.
    if (old && !old.deleted && old.source === "explicit" && c.source === "inferred") {
      return old.value === c.value ? "NOOP" : "REVIEW";
    }
    // Even a new confirmation of the same value advances the observation watermark.
    // Otherwise a delayed conflicting event could replace a newer confirmation.
    const next: RecordState = {
      key: c.key, value: c.value, source: c.source, observedAt: c.observedAt,
      revision: expectedRevision + 1, generation: c.generation, deleted: false
    };
    this.records.set(id, next);
    this.processed.add(eventKey);
    this.events.push({ id, revision: next.revision, generation: next.generation, operation: "upsert" });
    return old && !old.deleted ? "UPDATE" : "INSERT";
  }

  forget(p: Principal, key: string, expectedRevision: number, now: number): void {
    if (!this.allowedKeys.has(key) || !Number.isFinite(now) || now < 0) throw new Error("INVALID_FORGET");
    const id = recordId(p, key);
    const old = this.records.get(id);
    if ((old?.revision ?? 0) !== expectedRevision) throw new Error("VERSION_CONFLICT");
    const next: RecordState = {
      key, observedAt: Math.max(now, old?.observedAt ?? now), revision: expectedRevision + 1,
      generation: (old?.generation ?? 1) + 1, deleted: true
    };
    this.records.set(id, next);
    this.events.push({ id, revision: next.revision, generation: next.generation, operation: "delete" });
  }

  outbox(): IndexEvent[] { return this.events.map(e => ({ ...e })); }

  resolveEvent(event: IndexEvent): RecordState | undefined {
    const current = this.records.get(event.id);
    if (!current || current.revision !== event.revision || current.generation !== event.generation ||
        event.operation !== (current.deleted ? "delete" : "upsert")) return undefined;
    return { ...current };
  }

  // Candidate IDs alone are not trusted evidence. Require current revision and authorization.
  revalidate(p: Principal, hit: Pick<IndexEvent, "id" | "revision" | "generation">): RecordState | undefined {
    if (!belongsTo(p, hit.id)) return undefined;
    const current = this.records.get(hit.id);
    if (!current || current.deleted || current.revision !== hit.revision || current.generation !== hit.generation) return undefined;
    return { ...current };
  }
}
