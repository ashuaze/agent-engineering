import type { MemoryRecord, MemoryQuery, MemoryKey, MemoryService, Principal } from "./types.js";
const kinds = new Set(["working", "session", "semantic", "episodic", "procedural"]);

/** Owner-private, single-process teaching store; no durability or shared ACL. */
export class InMemoryStore implements MemoryService {
  private records = new Map<string, MemoryRecord>();
  constructor(private readonly clock: () => number = Date.now) {}

  private logicalKey(p: Principal, m: MemoryKey): string {
    return JSON.stringify([p.tenantId, p.userId, m.kind, m.scopeId, m.key]);
  }

  write(principal: Principal, candidate: MemoryRecord, expectedVersion: number): MemoryRecord {
    if (candidate.tenantId !== principal.tenantId || candidate.ownerId !== principal.userId) {
      throw new Error("ACCESS_DENIED");
    }
    if (!kinds.has(candidate.kind) || !candidate.scopeId || !candidate.key || !candidate.sourceRef) {
      throw new Error("INVALID_MEMORY");
    }
    const key = this.logicalKey(principal, candidate);
    const previous = this.records.get(key);
    if ((previous?.version ?? 0) !== expectedVersion) throw new Error("VERSION_CONFLICT");
    // A tombstone cannot be silently resurrected by a late write.
    if (previous?.status === "deleted") throw new Error("DELETED_MEMORY");
    const now = this.clock();
    if (candidate.expiresAt !== undefined && (!Number.isFinite(candidate.expiresAt) || candidate.expiresAt <= now)) {
      throw new Error("ALREADY_EXPIRED");
    }
    if (!Number.isFinite(candidate.confidence) || candidate.confidence < 0 || candidate.confidence > 1) {
      throw new Error("INVALID_CONFIDENCE");
    }
    const next: MemoryRecord = {
      ...candidate,
      id: previous?.id ?? candidate.id,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
      version: expectedVersion + 1,
      status: "active"
    };
    this.records.set(key, next);
    return { ...next };
  }

  retrieve(principal: Principal, query: MemoryQuery): MemoryRecord[] {
    if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100) throw new Error("INVALID_LIMIT");
    const now = this.clock();
    return [...this.records.values()]
      .filter(m => m.tenantId === principal.tenantId && m.ownerId === principal.userId && m.status === "active"
        && (m.expiresAt === undefined || m.expiresAt > now)
        && (!query.kinds || query.kinds.includes(m.kind))
        && (query.scopeId === undefined || query.scopeId === m.scopeId))
      .sort((a, b) => b.updatedAt - a.updatedAt || a.key.localeCompare(b.key))
      .slice(0, query.limit).map(m => ({ ...m }));
  }

  invalidate(principal: Principal, key: MemoryKey, expectedVersion: number): void {
    const logical = this.logicalKey(principal, key);
    const previous = this.records.get(logical);
    if (!previous || previous.status !== "active") throw new Error("NOT_FOUND");
    if (previous.version !== expectedVersion) throw new Error("VERSION_CONFLICT");
    this.records.set(logical, { ...previous, content: "", status: "deleted", version: previous.version + 1, updatedAt: this.clock() });
  }
}
