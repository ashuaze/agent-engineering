-- Teaching sketch only; not executed against a PostgreSQL server.
CREATE TABLE agent_memory (
    id UUID PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('working','session','semantic','episodic','procedural')),
    scope_id TEXT NOT NULL,
    memory_key TEXT NOT NULL,
    content TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    confidence REAL NOT NULL CHECK (confidence BETWEEN 0 AND 1),
    version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded','deleted')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX memory_active_key ON agent_memory (tenant_id,owner_id,kind,scope_id,memory_key) WHERE status = 'active';
CREATE INDEX memory_scope_lookup ON agent_memory (tenant_id,owner_id,kind,scope_id);
-- For tombstone semantics matching the demo, enforce a stable logical identity
-- across all statuses (or use a separate identity table plus revision history).
-- A partial active-key index alone cannot prevent resurrection.
-- Production: enforce tenant/owner predicates, CAS and optionally RLS using a
-- non-owner, non-BYPASSRLS service role and transaction-scoped trusted identity.
