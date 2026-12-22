import test from "node:test";
import assert from "node:assert/strict";
import { BudgetLedger, cacheKey, eligibleModels, selectModel, type Candidate } from "../src/gateway.js";

const models: Candidate[] = [
  { id: "fast", revision: "r1", capabilities: ["text"], contextWindow: 4_000, dataClasses: ["public"], healthy: true, qualityScore: 0.7, estimatedCostMicros: 100, estimatedLatencyMs: 200 },
  { id: "tool", revision: "r2", capabilities: ["text", "tools"], contextWindow: 16_000, dataClasses: ["public", "internal"], healthy: true, qualityScore: 0.9, estimatedCostMicros: 500, estimatedLatencyMs: 800 },
  { id: "down", revision: "r3", capabilities: ["text", "tools"], contextWindow: 64_000, dataClasses: ["internal"], healthy: false, qualityScore: 0.99, estimatedCostMicros: 50, estimatedLatencyMs: 50 },
];

test("filters capability, policy and health before ranking", () => {
  const eligible = eligibleModels({ requiredCapabilities: ["tools"], inputTokens: 100, maxOutputTokens: 100, dataClass: "internal", budgetMicros: 1_000, deadlineMs: 1_000, minQuality: 0.8 }, models);
  assert.deepEqual(eligible.map(m => m.id), ["tool"]);
});

test("rejects when no model satisfies hard constraints", () => {
  assert.throws(() => selectModel({ requiredCapabilities: ["vision"], inputTokens: 100, maxOutputTokens: 100, dataClass: "internal", budgetMicros: 1_000, deadlineMs: 1_000, minQuality: 0.5 }, models), /NO_ELIGIBLE_MODEL/);
});

test("cache key separates tenant, subject and policy revision", () => {
  const base = { tenantId: "t1", subjectId: "u1", authorizationScopeHash: "a1", modelRevision: "r1", promptRevision: "p1", toolSchemaHash: "s1", policyRevision: "v1", normalizedRequestHash: "q1" };
  assert.notEqual(cacheKey(base), cacheKey({ ...base, tenantId: "t2" }));
  assert.notEqual(cacheKey(base), cacheKey({ ...base, policyRevision: "v2" }));
});

test("budget reservation prevents oversubscription", () => {
  const ledger = new BudgetLedger(new Map([["t1", 500]]));
  assert.equal(ledger.reserve("t1", 400), true);
  assert.equal(ledger.reserve("t1", 200), false);
  assert.equal(ledger.remaining("t1"), 100);
  ledger.settle("t1", 400, 250);
  assert.equal(ledger.remaining("t1"), 250);
});
