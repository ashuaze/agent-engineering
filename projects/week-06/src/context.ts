/** Week 06: deterministic, provider-agnostic context assembly teaching core. */
export type Trust = 'trusted' | 'untrusted';
export type Kind = 'system' | 'user' | 'history' | 'tool' | 'retrieval' | 'summary';
export interface Candidate {
  id: string; kind: Kind; text: string; priority: number;
  trust: Trust; tenantId: string; tokens: number;
  source?: string; expiresAt?: number; createdAt?: number;
}
export interface ContextConfig {
  tenantId: string; maxInputTokens: number; reserveOutputTokens: number;
  reserveSafetyTokens: number; now: number; maxUntrustedFraction?: number;
}
export interface Decision { id: string; included: boolean; reason: string; tokens: number }
export interface ContextResult { items: Candidate[]; decisions: Decision[]; usedTokens: number; budget: number }

export function estimateTokens(text: string): number {
  // Heuristic only. Real production systems must use provider/model token accounting.
  return Math.max(1, Math.ceil([...text].length / 3));
}
export function candidate(c: Omit<Candidate, 'tokens'>): Candidate {
  return { ...c, tokens: estimateTokens(c.text) };
}
function valid(c: Candidate, cfg: ContextConfig): string | undefined {
  if (c.tenantId !== cfg.tenantId) return 'tenant_mismatch';
  if (c.expiresAt !== undefined && c.expiresAt <= cfg.now) return 'expired';
  if (!Number.isFinite(c.tokens) || c.tokens <= 0 || !Number.isInteger(c.tokens)) return 'invalid_tokens';
  if (!c.text.trim()) return 'empty';
  return undefined;
}
export function buildContext(candidates: Candidate[], cfg: ContextConfig): ContextResult {
  if (!Number.isInteger(cfg.maxInputTokens) || !Number.isInteger(cfg.reserveOutputTokens) || !Number.isInteger(cfg.reserveSafetyTokens)) throw Error('invalid_budget');
  const budget = cfg.maxInputTokens - cfg.reserveOutputTokens - cfg.reserveSafetyTokens;
  if (budget <= 0) throw Error('insufficient_budget');
  const fraction = cfg.maxUntrustedFraction ?? 0.4;
  if (fraction < 0 || fraction > 1) throw Error('invalid_fraction');
  const decisions: Decision[] = []; const items: Candidate[] = [];
  const unique = new Set<string>(); let usedTokens = 0; let untrustedTokens = 0;
  // Canonical order ensures deterministic replay, independent of retrieval arrival order.
  const rank: Record<Kind, number> = {system:0,user:1,summary:2,history:3,retrieval:4,tool:5};
  const ordered = [...candidates].sort((a,b) => rank[a.kind]-rank[b.kind] || b.priority-a.priority || a.id.localeCompare(b.id));
  for (const c of ordered) {
    let reason = valid(c,cfg);
    if (!reason && unique.has(c.id)) reason = 'duplicate_id';
    if (!reason) unique.add(c.id);
    if (!reason && c.kind === 'system' && c.trust !== 'trusted') reason = 'untrusted_system';
    if (!reason && usedTokens + c.tokens > budget) reason = 'budget';
    if (!reason && c.trust === 'untrusted' && untrustedTokens+c.tokens > Math.floor(budget*fraction)) reason = 'untrusted_quota';
    if (reason) decisions.push({id:c.id,included:false,reason,tokens:c.tokens});
    else {
      items.push(c); usedTokens+=c.tokens;
      if(c.trust==='untrusted') untrustedTokens+=c.tokens;
      decisions.push({id:c.id,included:true,reason:'selected',tokens:c.tokens});
    }
  }
  return {items,decisions,usedTokens,budget};
}
export function renderContext(result: ContextResult): string {
  return result.items.map(c => c.trust === 'untrusted'
    ? `[UNTRUSTED ${c.kind} source=${JSON.stringify(c.source ?? 'unknown')} id=${JSON.stringify(c.id)}]\n${c.text}\n[/UNTRUSTED]`
    : `[${c.kind.toUpperCase()} id=${JSON.stringify(c.id)}]\n${c.text}`).join('\n\n');
}
export interface Compaction { summary: string; coveredIds: string[]; version: number }
export function validateCompaction(c: Compaction, knownIds: Set<string>): void {
  if (!c.summary.trim() || c.coveredIds.length === 0 || !Number.isInteger(c.version) || c.version < 1) throw Error('invalid_compaction');
  if (new Set(c.coveredIds).size !== c.coveredIds.length || c.coveredIds.some(id => !knownIds.has(id))) throw Error('invalid_coverage');
}