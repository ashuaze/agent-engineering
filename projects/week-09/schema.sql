-- PostgreSQL 16+ design sketch; not executed. Auth/role grants, jobs and ACKs omitted.
CREATE TABLE documents (
 tenant_id text NOT NULL, source_id text NOT NULL, external_id text NOT NULL,
 source_seq bigint NOT NULL CHECK (source_seq >= 0), incarnation bigint NOT NULL DEFAULT 0,
 desired_version bigint NOT NULL DEFAULT 0, active_version bigint,
 deleted boolean NOT NULL DEFAULT false, acl_seq bigint NOT NULL DEFAULT 0,
 PRIMARY KEY (tenant_id, source_id, external_id),
 CHECK (NOT deleted OR active_version IS NULL)
);
CREATE TABLE doc_revisions (
 tenant_id text NOT NULL, source_id text NOT NULL, external_id text NOT NULL,
 version bigint NOT NULL, content_digest text NOT NULL, pipeline_fingerprint text NOT NULL,
 state text NOT NULL CHECK(state IN ('STAGING','READY','PUBLISHED','SUPERSEDED','FAILED')),
 expected_chunks integer NOT NULL CHECK(expected_chunks >= 0),
 PRIMARY KEY(tenant_id,source_id,external_id,version),
 FOREIGN KEY(tenant_id,source_id,external_id) REFERENCES documents
);
CREATE TABLE chunks (
 tenant_id text NOT NULL, source_id text NOT NULL, external_id text NOT NULL,
 version bigint NOT NULL, ordinal int NOT NULL CHECK(ordinal >= 0),
 section_path text NOT NULL, page_no int NOT NULL CHECK(page_no > 0), body text NOT NULL,
 PRIMARY KEY(tenant_id,source_id,external_id,version,ordinal),
 FOREIGN KEY(tenant_id,source_id,external_id,version) REFERENCES doc_revisions
);
CREATE TABLE doc_acl (
 tenant_id text NOT NULL, source_id text NOT NULL, external_id text NOT NULL, group_id text NOT NULL,
 PRIMARY KEY(tenant_id,source_id,external_id,group_id),
 FOREIGN KEY(tenant_id,source_id,external_id) REFERENCES documents
);
CREATE TABLE ingestion_outbox (
 event_id uuid PRIMARY KEY, tenant_id text NOT NULL, source_id text NOT NULL, external_id text NOT NULL,
 version bigint NOT NULL, operation text NOT NULL CHECK(operation IN ('index','gc')),
 created_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz,
 FOREIGN KEY(tenant_id,source_id,external_id) REFERENCES documents
);
CREATE INDEX ingestion_pending ON ingestion_outbox(created_at) WHERE delivered_at IS NULL;
-- Publish: within one transaction lock documents row, check NOT deleted AND desired_version = job_version,
-- verify revision READY and complete durable manifest/ACK (not simply a count), update old and new
-- revision states and active_version, enqueue cleanup; abort on mismatched desired version.
-- ACL: transactional replace doc_acl plus acl_seq after checking incarnation; enforce source ordering.
-- A tenant_id column is NOT an ACL. Use least-privileged app roles and tested authorization/RLS.
