import { BudgetLedger, cacheKey, selectModel, type Candidate } from "./gateway.js";

const models: Candidate[] = [
  { id: "fast", revision: "2026-12", capabilities: ["text", "json"], contextWindow: 16_000, dataClasses: ["public"], healthy: true, qualityScore: 0.74, estimatedCostMicros: 120, estimatedLatencyMs: 350 },
  { id: "reasoning", revision: "2026-12", capabilities: ["text", "json", "tools"], contextWindow: 64_000, dataClasses: ["public", "internal"], healthy: true, qualityScore: 0.92, estimatedCostMicros: 900, estimatedLatencyMs: 1_400 },
];

const selected = selectModel({ requiredCapabilities: ["tools"], inputTokens: 4_000, maxOutputTokens: 2_000, dataClass: "internal", budgetMicros: 1_000, deadlineMs: 2_000, minQuality: 0.8 }, models);
const ledger = new BudgetLedger(new Map([["tenant-a", 1_000]]));
const reserved = ledger.reserve("tenant-a", selected.estimatedCostMicros);
console.log({ selected: selected.id, reserved, remaining: ledger.remaining("tenant-a") });
console.log(cacheKey({ tenantId: "tenant-a", subjectId: "u-1", authorizationScopeHash: "scope-1", modelRevision: selected.revision, promptRevision: "p-3", toolSchemaHash: "tools-7", policyRevision: "policy-2", normalizedRequestHash: "req-9" }));
