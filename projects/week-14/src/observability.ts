// Synthetic release pipeline: trusted evidence journal, independent lossy spans.
// Not an OTel SDK, database, auth service, or external publication adapter.
export const checks = ["typecheck", "test", "demo"] as const;
export const destinations = ["library", "github", "space"] as const;
export type Check = typeof checks[number];
export type Destination = typeof destinations[number];
export type Manifest = Readonly<{ issue: string; revision: string; md: string; zip: string }>;
type Base = { id: string; issue: string; revision: string; attempt: string };
export type Fact = Base & (
  | { kind: "check"; check: Check; ok: boolean }
  | { kind: "readback"; destination: Destination; md: string; zip: string; ok: boolean }
  | { kind: "sent"; receipt: string; basis: number }
);
export type Result = { state: "incomplete" | "ready-to-send" | "delivered"; missing: string[]; basis: number };
export class Journal {
  readonly manifest: Manifest;
  private facts: Fact[] = [];
  constructor(manifest: Manifest) { this.manifest = Object.freeze({ ...manifest }); }

  // Single-writer append model. Persist transactionally with unique ID and sequence in production.
  append(f: Fact): number {
    if (f.issue !== this.manifest.issue || f.revision !== this.manifest.revision)
      throw new Error("wrong issue/revision");
    const old = this.facts.findIndex(x => x.id === f.id);
    if (old !== -1) {
      if (JSON.stringify(this.facts[old]) !== JSON.stringify(f)) throw new Error("conflicting event");
      return old + 1;
    }
    if (f.kind === "sent") {
      const s = this.status();
      if (s.state !== "ready-to-send" || f.basis !== s.basis || !f.receipt)
        throw new Error("no matching ready evidence");
    }
    this.facts.push(structuredClone(f));
    return this.facts.length;
  }
  snapshot(): Fact[] { return structuredClone(this.facts); }
  status(): Result {
    const missing: string[] = [];
    let basis = 0;
    for (const key of checks) {
      const index = this.facts.findLastIndex(f => f.kind === "check" && f.check === key);
      const f = this.facts[index];
      if (f?.kind !== "check" || !f.ok) missing.push("check:" + key);
      basis = Math.max(basis, index + 1);
    }
    for (const key of destinations) {
      const index = this.facts.findLastIndex(f => f.kind === "readback" && f.destination === key);
      const f = this.facts[index];
      if (f?.kind !== "readback" || !f.ok ||
          f.md !== this.manifest.md || f.zip !== this.manifest.zip)
        missing.push("readback:" + key);
      basis = Math.max(basis, index + 1);
    }
    if (missing.length) return { state: "incomplete", missing, basis };
    const sent = this.facts.some(f => f.kind === "sent" && f.basis === basis);
    return { state: sent ? "delivered" : "ready-to-send", missing, basis };
  }
  // Pure verification replay. No tool or model callbacks and no external sends.
  static replay(m: Manifest, facts: readonly Fact[]): Journal {
    const j = new Journal(m);
    for (const f of facts) j.append(f);
    return j;
  }
}
export type Phase = "routing" | "plan" | "retrieval" | "model" | "tool" | "verify" | "send";
export type Span = { traceId: string; spanId: string; parent?: string;
  links: { traceId: string; spanId: string }[];
  issue: string; attempt: string; phase: Phase; startMs: number; endMs: number;
  outcome: "ok" | "error" | "unknown" };
export class LossyTelemetry {
  private spans: Span[] = [];
  record(s: Span, drop = false): void {
    if (s.endMs < s.startMs) throw new Error("negative duration");
    if (drop) return;
    // Explicit field selection: arbitrary extra attributes, payloads, prompt, and secrets are omitted.
    this.spans.push({traceId:s.traceId,spanId:s.spanId,parent:s.parent,
      links:s.links.map(l=>({traceId:l.traceId,spanId:l.spanId})),
      issue:s.issue,attempt:s.attempt,phase:s.phase,startMs:s.startMs,endMs:s.endMs,outcome:s.outcome});
  }
  snapshot(): Span[] { return structuredClone(this.spans); }
}
// Fixed synthetic manifest, opaque identifiers supplied by trusted adapters; no real hashes/remote sends.
export const manifest: Manifest = { issue:"14", revision:"r1",md:"md-A",zip:"zip-A" };
export function checkFacts(attempt = "a1"): Fact[] {
  return checks.map(check => ({id:attempt+":"+check,issue:manifest.issue,revision:manifest.revision,
    attempt,kind:"check",check,ok:true}));
}
export function readback(destination: Destination, attempt = "a1", zip = manifest.zip): Extract<Fact, {kind:"readback"}> {
  return {id:attempt+":"+destination,issue:manifest.issue,revision:manifest.revision,attempt,
    kind:"readback",destination,md:manifest.md,zip,ok:true};
}
export function sent(j: Journal, attempt = "a1"): Extract<Fact, {kind:"sent"}> {
  return {id:attempt+":sent",issue:manifest.issue,revision:manifest.revision,attempt,
    kind:"sent",receipt:"mock-send-"+attempt,basis:j.status().basis};
}
export const sampleSpan: Span = {traceId:"trace-a",spanId:"span-a",links:[],issue:"14",attempt:"a1",
  phase:"verify",startMs:10,endMs:20,outcome:"ok"};
