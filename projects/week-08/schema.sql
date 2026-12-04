-- PostgreSQL 16+ teaching sketch; not executed in this release.
CREATE TABLE memory_current (
    tenant_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    memory_key TEXT NOT NULL,
    revision BIGINT NOT NULL CHECK (revision > 0),
    generation BIGINT NOT NULL DEFAULT 1 CHECK (generation > 0),
    content TEXT,
    source_ref TEXT,
    observed_at TIMESTAMPTZ NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'deleted')),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK ((status = 'active' AND content IS NOT NULL) OR
           (status = 'deleted' AND content IS NULL AND source_ref IS NULL)),
    PRIMARY KEY (tenant_id, owner_id, memory_key)
);
CREATE TABLE memory_outbox (
    event_id UUID PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    memory_key TEXT NOT NULL,
    revision BIGINT NOT NULL,
    generation BIGINT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('upsert', 'delete')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    delivered_at TIMESTAMPTZ,
    attempts INTEGER NOT NULL DEFAULT 0,
    UNIQUE (tenant_id, owner_id, memory_key, revision)
);
CREATE INDEX memory_outbox_pending ON memory_outbox (created_at) WHERE delivered_at IS NULL;
-- Candidate dedup must use immutable event identities and share the write transaction.
CREATE TABLE memory_processed (
    tenant_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    memory_key TEXT NOT NULL,
    source_event_id TEXT NOT NULL,
    PRIMARY KEY (tenant_id, owner_id, memory_key, source_event_id)
);
-- Implement conditional UPDATE ... WHERE revision = expected AND generation = expected;
-- check row count, append outbox in same transaction; creation races use unique PK.
-- No auth/RLS, worker lease, physical deletion, or backup policy is supplied here.
