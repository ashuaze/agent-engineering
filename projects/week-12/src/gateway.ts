export type Capability = "text" | "tools" | "json" | "vision";

export interface Candidate {
  id: string;
  revision: string;
  capabilities: Capability[];
  contextWindow: number;
  dataClasses: string[];
  healthy: boolean;
  qualityScore: number;
  estimatedCostMicros: number;
  estimatedLatencyMs: number;
}

export interface RoutingRequest {
  requiredCapabilities: Capability[];
  inputTokens: number;
  maxOutputTokens: number;
  dataClass: string;
  budgetMicros: number;
  deadlineMs: number;
  minQuality: number;
}

export function eligibleModels(request: RoutingRequest, candidates: Candidate[]): Candidate[] {
  return candidates.filter(model =>
    model.healthy &&
    request.requiredCapabilities.every(capability => model.capabilities.includes(capability)) &&
    model.dataClasses.includes(request.dataClass) &&
    model.contextWindow >= request.inputTokens + request.maxOutputTokens &&
    model.estimatedCostMicros <= request.budgetMicros &&
    model.estimatedLatencyMs <= request.deadlineMs &&
    model.qualityScore >= request.minQuality,
  );
}

export function selectModel(request: RoutingRequest, candidates: Candidate[]): Candidate {
  const eligible = eligibleModels(request, candidates);
  if (eligible.length === 0) throw new Error("NO_ELIGIBLE_MODEL");
  return [...eligible].sort((a, b) => {
    const score = (m: Candidate) => m.qualityScore * 100 - m.estimatedCostMicros / 1000 - m.estimatedLatencyMs / 100;
    return score(b) - score(a);
  })[0]!;
}

export function cacheKey(input: {
  tenantId: string;
  subjectId: string;
  authorizationScopeHash: string;
  modelRevision: string;
  promptRevision: string;
  toolSchemaHash: string;
  policyRevision: string;
  knowledgeVersion?: string;
  normalizedRequestHash: string;
}): string {
  return [input.tenantId, input.subjectId, input.authorizationScopeHash, input.modelRevision,
    input.promptRevision, input.toolSchemaHash, input.policyRevision,
    input.knowledgeVersion ?? "none", input.normalizedRequestHash].join("|");
}

export class BudgetLedger {
  private readonly reserved = new Map<string, number>();
  constructor(private readonly limits: Map<string, number>) {}

  reserve(accountId: string, amountMicros: number): boolean {
    const limit = this.limits.get(accountId) ?? 0;
    const current = this.reserved.get(accountId) ?? 0;
    if (current + amountMicros > limit) return false;
    this.reserved.set(accountId, current + amountMicros);
    return true;
  }

  settle(accountId: string, reservedMicros: number, actualMicros: number): void {
    const current = this.reserved.get(accountId) ?? 0;
    this.reserved.set(accountId, Math.max(0, current - reservedMicros + actualMicros));
  }

  remaining(accountId: string): number {
    const limit = this.limits.get(accountId) ?? 0;
    return limit - (this.reserved.get(accountId) ?? 0);
  }
}
