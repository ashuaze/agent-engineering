export type Source = "explicit" | "inferred";
export interface Principal { tenantId: string; userId: string }
// Only a trusted ingress may bind source, observedAt and generation.
export interface Candidate {
  eventId: string; key: string; value: string; source: Source;
  observedAt: number; generation: number;
}
export interface RecordState {
  key: string; value?: string; source?: Source; observedAt: number;
  revision: number; generation: number; deleted: boolean;
}
export interface IndexEvent {
  id: string; revision: number; generation: number;
  operation: "upsert" | "delete";
}
export type Decision = "INSERT" | "UPDATE" | "NOOP" | "REJECT" | "REVIEW";
export function recordId(p: Principal, key: string): string {
  return JSON.stringify([p.tenantId, p.userId, key]);
}
export function belongsTo(p: Principal, id: string): boolean {
  const parts: unknown = JSON.parse(id);
  return Array.isArray(parts) && parts.length === 3 && parts[0] === p.tenantId && parts[1] === p.userId && typeof parts[2] === "string";
}
