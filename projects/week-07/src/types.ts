export type MemoryKind = "working" | "session" | "semantic" | "episodic" | "procedural";
export interface Principal { tenantId: string; userId: string }
export interface MemoryRecord {
  id: string; tenantId: string; ownerId: string;
  kind: MemoryKind; scopeId: string; key: string;
  content: string; sourceRef: string;
  confidence: number; version: number;
  createdAt: number; updatedAt: number; expiresAt?: number;
  status: "active" | "superseded" | "deleted";
}
export interface MemoryQuery { kinds?: MemoryKind[]; scopeId?: string; limit: number }
export type MemoryKey = Pick<MemoryRecord, "kind" | "scopeId" | "key">;
export interface MemoryService {
  retrieve(principal: Principal, query: MemoryQuery): MemoryRecord[];
  write(principal: Principal, candidate: MemoryRecord, expectedVersion: number): MemoryRecord;
  invalidate(principal: Principal, key: MemoryKey, expectedVersion: number): void;
}
