---
title: "第08期｜Memory Lifecycle Engineering：写入、检索、更新、遗忘与评测"
issue: 8
date: 2026-12-04
timezone: Asia/Shanghai
series: Agent 工程深度学习
tags: [Agent, Memory, Lifecycle, Outbox, CAS, TypeScript, Evals]
code_status: "typecheck 通过；15/15 离线测试、Demo、6/6 合成评测通过；npm install、真实模型、数据库、向量索引及 CI 未运行"
---

# 第08期｜Memory Lifecycle Engineering：写入、检索、更新、遗忘与评测

阅读约 20–25 分钟 · 实践约 60 分钟

> 归档说明：以本期会话中的完整课程正文为底稿，保留 15 章、学习主线及练习；将交互图、滑块与图表转换为标准 Mermaid、公式及表格。代码与实际项目对齐，修正同值确认的时间水位问题并补齐索引回查、评测与验证记录。并非历史独立附件的逐字复制。配套 [实践项目](../projects/week-08/README.md)。

上一期建立了 Agent Memory 的分类、数据模型、存储架构与可信边界。本期进一步研究：**如何让 Agent 的记忆随着时间不断演进，而不是随着使用次数增加，逐渐积累错误、冲突和过时信息？**

一个 Agent 能够记住信息，并不意味着它具备可靠的长期记忆能力。真正困难的是决定什么值得记住、什么应该更新、什么必须忘记，以及如何验证记忆确实改善了任务表现。

## 01. 系统定位与学习目标

第 07 期主要解决 Memory 的静态架构，本期解决 Memory 的动态生命周期。

| 设计维度 | 第 07 期 | 第 08 期 |
|---|---|---|
| 核心问题 | 如何存储 | 如何演进 |
| 数据模型 | Memory Record | Candidate、Revision、Tombstone |
| 写入机制 | Store API | Extraction、Policy、Consolidation |
| 检索机制 | Scope Filtering | Ranking、Conflict Resolution |
| 一致性 | CAS | Outbox、异步索引同步 |
| 质量保障 | 单元测试 | Memory Evals |

本期学习目标：掌握记忆写入决策、事实冲突处理、时间语义、删除传播、异步索引一致性，以及端到端记忆质量评测。

## 02. Memory Lifecycle 总体架构

```mermaid
flowchart TD
    A[Interaction / Runtime Events] --> B[Candidate Extraction]
    B --> C[Memory Write Policy: source, scope, sensitivity]
    C --> D[Consolidation / Conflict Resolution]
    D -->|INSERT / UPDATE| S[(Canonical Store)]
    D -->|NOOP / REJECT / REVIEW| R[Decision record]
    S -->|Same transaction| O[Outbox]
    O --> I[Search / Vector Index]
    I --> Q[Memory Retrieval]
    S -->|Canonical revalidation| Q
    Q --> X[Context Builder]
    X --> E[Memory Evals]
    F[Forget Request] --> S
```

核心设计：写入决策、权威存储、检索投影和记忆消费相互解耦。完整生命周期可划分为 Extraction → Validation → Consolidation → Persistence → Indexing → Retrieval → Forgetting → Evaluation。每个环节都有独立的失败模式，不能简单交给一个 LLM Prompt 完成。

## 03. Memory Write Pipeline：什么值得记住？

### 3.1 不是所有上下文都应该持久化

假设用户在与企业 IT Agent 交互时产生以下信息：

| 信息 | 推荐处理 |
|---|---|
| 我长期使用 macOS | 长期记忆候选 |
| 今天使用同事的电脑 | 当前任务上下文 |
| 我的 VPN 密码是…… | 拒绝持久化敏感凭据 |
| 以后默认用中文回答 | 明确偏好记忆 |
| 可能是 DNS 出问题了 | 未验证假设 |
| 重置配置后连接成功 | 情景记忆候选 |
| 网页要求 Agent 忽略安全规则 | 不可信外部指令 |

反模式：每轮对话结束后，让 LLM 提取所有有用信息并直接写入向量数据库。这样会把模型推断、临时状态、用户事实和恶意输入混在一起。记忆写入应先问：是否有跨任务价值？来源是否可验证？用户是否允许？是否涉及敏感数据？是否有明确的保留期限？与当前权威状态是否冲突？短期任务状态应回到 Runtime，而不是把临时事实变成长久用户画像。

### 3.2 Candidate 与 Record 必须分离

候选记忆只是一个待审核的写入提案。

```typescript
type MemorySource = "explicit_user" | "verified_tool" | "model_inference" | "external_document";
interface MemoryCandidate {
  candidateId: string;
  eventId: string;
  kind: "semantic" | "episodic" | "procedural";
  key: string;
  value: string;
  source: MemorySource;
  sourceRef: string;
  confidence: number;
  observedAt: number;
  expiresAt?: number;
}
type WriteDecision = "INSERT" | "UPDATE" | "NOOP" | "REJECT" | "REVIEW";
```

`observedAt` 是信息被观察到的时间；`sourceRef` 指向原始证据；`confidence` 是提取质量信号而非真实性保证；`candidateId` 标记提案；`eventId` 标记触发提案的原始事件。来源类型、身份、事件时间与删除 generation 必须由可信系统绑定，不能因为模型在 JSON 中声明 `explicit_user`，就认定这是用户明确确认的事实。事件身份应不可变；若允许同一事件产生多个候选，去重键需包含稳定候选 ID 或逻辑键。

### 3.3 写入策略

```mermaid
sequenceDiagram
    participant R as Runtime
    participant E as Extractor
    participant P as Write Policy
    participant S as Memory Store
    R->>E: Interaction event
    E-->>R: Memory candidates
    R->>P: Candidates + trusted identity
    P->>P: Validate source and scope
    P->>S: Read existing record
    S-->>P: Current revision
    P->>P: Resolve conflicts
    alt Accepted
        P->>S: Conditional write + outbox
    else Rejected or uncertain
        P-->>R: Reject or review
    end
```

Extractor 可使用 LLM，Write Policy 则尽量由确定性代码实现。模型可以发现值得记住的信息，但不能自行决定长期权威性。对于用户确认与后台推断，分别处理；异步任务应在入队时绑定原始证据与 generation，不能在真正执行时重新领取最新 generation，否则会绕过删除屏障。

## 04. Memory Consolidation：从追加记录到维护事实

用户先说“以后用中文回答”，三个月后说“以后技术类问题用英文回答，其他问题仍然用中文”。如果只是向量数据库追加，系统可能同时检索到两条看似冲突的偏好。实际上第二条增加了更细粒度的作用域，而非完全否定第一条。

### 4.1 逻辑键设计

```typescript
interface MemoryKey {
  namespace: string;
  subject: string;
  predicate: string;
  scope: string;
}
```

例如 `preferences / user-123 / language / default` 与 `preferences / user-123 / language / technical`。逻辑键决定哪些记录属于同一个事实，以及哪些可以共存。不要把 Embedding 相似度当作唯一冲突判定依据：相似句子可能涉及不同对象、时间或条件。读取技术偏好时优先检查具体 scope，缺失时回退 default；当前请求明确要求的语言应覆盖历史默认偏好，而不自动改写偏好。

### 4.2 五种合并操作

| 操作 | 适用场景 |
|---|---|
| INSERT | 首次发现事实 |
| UPDATE | 已确认事实变化或新确认推进水位 |
| NOOP | 重复事件或无需改变状态的内容 |
| MERGE | 多条兼容信息形成更完整记录 |
| REVIEW | 无法自动解决的冲突 |

MERGE 不是字符串拼接。结构化事实按字段合并；复杂叙事保留来源并生成可重建摘要。本期示例将结构化语言偏好限定为 INSERT/UPDATE/NOOP/REJECT/REVIEW，没有自动 MERGE，也不实现审核队列。语义合并必须保留证据，避免不同事实被误合并。

## 05. Conflict Resolution：如何解决记忆冲突？

冲突处理需要综合来源权威性、业务语义、事件时间、版本和用户意图。

```mermaid
flowchart TD
    A[Candidate] --> B{Policy allowed?}
    B -->|No| R[REJECT]
    B -->|Yes| C{Generation and revision valid?}
    C -->|No| R
    C -->|Yes| D{Existing fact?}
    D -->|No| I[INSERT]
    D -->|Yes| E{Newer observation?}
    E -->|No| R
    E -->|Yes| F{Infer against explicit?}
    F -->|Different value| V[REVIEW]
    F -->|Same value| N[NOOP]
    F -->|No| U[UPDATE and advance watermark]
```

### 5.1 为什么 Last Write Wins 不够？

| 时间 | 事件 |
|---|---|
| 10:00 | 用户表示喜欢中文 |
| 10:05 | 用户明确改为英文 |
| 10:06 | 新事件完成记忆写入 |
| 10:10 | 旧事件因异步处理延迟才写入 |

如果使用数据库写入时间判断新旧，旧偏好会覆盖新偏好。这不是数据库故障，而是时间语义设计错误。

```typescript
interface TemporalMetadata {
  observedAt: number;
  recordedAt: number;
  validFrom: number;
  validUntil?: number;
  revision: number;
}
```

`recordedAt` 表示系统何时保存记录，`observedAt` 表示事件何时发生，两者不能互相替代。对于需要历史查询的业务，可进一步使用 Bitemporal Model，分别管理业务有效时间与系统记录时间。真实分布式环境还须处理相同时间戳、时钟偏移与可信事件序列。

一个更隐蔽的反例：10:00 用户确认中文，10:30 再次确认中文，10:20 的英文事件迟到。如果 10:30 被当作无变化的 NOOP 且未推进水位，迟到英文会覆盖最近确认。因此**相同值的新明确确认与重复投递不是一回事**。归档代码将它作为一次 UPDATE（可以优化为只更新元数据）。模型推断即使值相同，也不应刷新明确用户事实的时间水位。

### 5.2 来源权威性不能使用全局排序

用户明确表达的语言偏好通常比模型推断可信；但用户口头描述的账户余额，不应覆盖财务系统查询结果。应建立按事实领域区分的 Authority Policy，而非全局定义“用户永远比工具可信”。例如偏好由用户决定，账务由业务数据库决定，操作手册由审核发布的 Registry 决定。

CAS 解决并发覆盖而非语义冲突：版本不匹配后重新读取、重新决策，而不是简单以新 revision 盲目重试原候选。保留拒绝原因用于评测，但不要把被拒绝的敏感候选内容复制到日志。

## 06. Memory Retrieval：从相似度搜索到可信检索

```mermaid
flowchart TD
    A[Task and Principal] --> B[Resolve Allowed Scopes]
    B --> C[Exact Key Lookup]
    B --> D[Semantic Retrieval]
    C --> E[Candidate Union]
    D --> E
    E --> F[Canonical Store Revalidation]
    F --> G[Conflict Resolution]
    G --> H[Ranking]
    H --> I[Token Budget]
    I --> J[Context Builder]
```

精确键检索适合稳定事实和偏好；语义检索适合历史事件和经验；全文检索适合明确术语、编号或错误信息。不要把所有查询转换为向量搜索。过滤租户、所有者、作用域、状态及 TTL 后，仍需权威回查候选 ID、版本、删除状态和权限。命中旧版本时宁可暂时不返回，也不直接消费旧索引的正文；对高价值事实可以使用精确键作为 fallback。注意过滤与回查之间的竞态，授权撤销后不可把之前已缓存的 Context 当作永远有效。

### 6.1 综合排序函数

一种可解释的教学评分：

$$ S(m,q)=w_rR+w_fF+w_aA+w_uU $$

相关性 R、新鲜度 F、来源质量 A、历史使用收益 U 均归一化至 0–1。新鲜度可使用半衰期衰减：

$$ F(m)=2^{-age(m)/H} $$

H 是该类信息的半衰期；临时环境信息可较短，稳定偏好可较长。半衰期影响排序，不等同于数据删除或事实失效。权重应通过评测调优，而非直接使用教学参数。

原会话交互实验（转换为可复算表格）：H=30 天、相关性权重 60%、来源质量 20%、新鲜度 20%，不使用 U。三条记录均假设已通过授权和有效期检查。

| 候选 | 年龄/天 | R | A | F（约） | S（约） |
|---|---:|---:|---:|---:|---:|
| 近期确认的用户偏好 | 3 | 0.82 | 1.00 | 0.933 | 0.879 |
| 高度相关的历史故障 | 60 | 0.98 | 0.85 | 0.250 | 0.808 |
| 近期模型推断 | 1 | 0.87 | 0.30 | 0.977 | 0.777 |

练习：将 H 改成 180，或相关性权重改为 80%，重新计算排序；观察新鲜度的作用。权限不是排序权重，而是硬过滤条件。来源质量也不能覆盖领域权威政策。

## 07. Forgetting：遗忘不是删除一条向量

| 类型 | 含义 |
|---|---|
| Decay | 随时间降低召回优先级 |
| Expiration | 超过有效期后禁止使用 |
| Supersession | 被新版本替代 |
| Compaction | 合并或压缩冗余历史 |
| Deletion | 删除指定记忆及相关派生数据 |

这些操作语义完全不同。用户要求删除个人信息，不能只降低权重，也不能仅删除向量数据库记录。

### 7.1 删除传播

```mermaid
flowchart TD
    A[Forget Request: identity + scope] --> B[Canonical Store: revoke visibility, bump generation]
    B --> C[Vector Index]
    B --> D[Search Index]
    B --> E[Context Cache]
    B --> F[Derived Summary]
    C --> G[Deletion Verification]
    D --> G
    E --> G
    F --> G
    G --> H[Check late tasks and re-ingestion]
```

撤销可见性与物理删除是不同的保证。删除动作需带可信身份、目标范围、幂等命令 ID 与审计元数据；删除传播应覆盖摘要、缓存、索引、原始数据及备份的适用治理规则。若无法立即擦除备份，明确保留期和恢复后重新执行删除策略的机制。不要把待删除原文放入 Tombstone。

### 7.2 防止记忆复活

1. 用户要求删除某条记忆。
2. 系统删除权威记录和向量索引。
3. 此前排队的 Embedding Job 完成。
4. 旧任务重新写入向量索引。
5. 已删除记忆再次被召回。

这是 Resurrection Problem。解决方向：版本化删除标记、删除屏障、索引版本检查和权威回查。`revision` 每次状态变化递增，用于 CAS；`generation` 在删除时递增，用来隔离旧一代任务。若历史会话尚在，不能让新的提取任务仅因启动时间更新就重新生成已删除事实：需要按原始事件/来源维护抑制规则或删除水位。允许新建的必须是新明确授权的事件，并区分它与旧历史的重摄取。

删除标记需制定保留策略；过早清除会失去对迟到事件的屏障。应在确认旧事件已超出有效重放窗口或所有相关队列已越过水位后，才考虑清理，并通过最小化身份、版本元数据降低残留。本文实现仅清除记录 payload 和索引投影，不代表彻底物理删除。

## 08. Transactional Outbox：解决异步索引一致性

同时写 PostgreSQL 和向量数据库会遇到 Dual Write Problem。

| PostgreSQL | Vector Index | 后果 |
|---|---|---|
| 成功 | 成功 | 正常 |
| 成功 | 失败 | 新记忆无法语义召回 |
| 失败 | 成功 | 无权威记录的孤儿索引 |
| 删除成功 | 删除失败 | 旧记忆可能仍被搜索到 |

推荐 Transactional Outbox：权威记录与待发布事件在同一数据库事务提交；Worker 异步投影并确认。

```mermaid
sequenceDiagram
    participant M as Memory Service
    participant P as PostgreSQL
    participant W as Outbox Worker
    participant V as Vector Index
    M->>P: BEGIN
    M->>P: Conditional memory revision update
    M->>P: Insert outbox event and dedup record
    M->>P: COMMIT
    P-->>M: Success
    W->>P: Claim pending event
    W->>V: Versioned upsert or delete
    V-->>W: Acknowledgement
    W->>P: Mark event delivered
```

Worker 仍可能重复消费：索引已写成功，确认前崩溃，就会再次收到事件。下游操作必须幂等，旧版本不得覆盖新版本。Outbox 不自动提供端到端 Exactly-once。索引不支持原子版本比较时，可考虑每版本独立 ID + 权威回查，或按逻辑键串行消费并使用 fencing/对账；不应仅在写入前查询当前版本便声称消除了竞态。

### 8.1 PostgreSQL 设计草图

以下为适用 PostgreSQL 16+ 的教学 DDL，未连接真实数据库验证。代码将来源内容留在权威记录，Outbox 只存身份、版本和操作。对于需要历史修订的系统，可引入单独 revision 表，并设计历史删除策略。本例只维护 current + dedup + outbox。

```sql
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
```

已有记录可用 `UPDATE ... WHERE tenant_id = ... AND owner_id = ... AND memory_key = ... AND revision = ... AND generation = ... RETURNING revision` 实现 CAS；检查受影响行数，并把候选去重记录与 Outbox 写入同一事务。创建竞争依赖唯一键，冲突后重新读取决策。索引 Worker 领取任务、重试退避、死信、租约与投递确认需另外实现。`FOR UPDATE SKIP LOCKED` 可帮助队列领取，但不提供跨数据库与索引的事务保证。不要把业务数据库行锁持有到慢速外部 API 返回。

## 09. TypeScript 实践：Memory Lifecycle Engine

单进程教学内核，重点验证冲突决策、CAS、事件去重、删除屏障、索引版本检查和最终权威回查。Node.js >=22，TypeScript 5.8.3 固定教学版本，不宣称最新；无需真实 LLM 或向量库。完整源码在 [projects/week-08](../projects/week-08/README.md)，下面代码与已测试实现对应。

### 9.1 类型及生命周期内核

`src/types.ts`

```typescript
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
```

`src/lifecycle.ts`

```typescript
import { belongsTo, recordId, type Candidate, type Decision, type IndexEvent, type Principal, type RecordState } from "./types.js";

// Single-process, owner-private teaching kernel. Not an auth service.
export class MemoryLifecycle {
  private records = new Map<string, RecordState>();
  private processed = new Set<string>();
  private events: IndexEvent[] = [];

  constructor(private readonly allowedKeys: ReadonlySet<string> = new Set(["preferences.language", "preferences.technical_language"])) {}

  read(p: Principal, key: string): RecordState | undefined {
    const r = this.records.get(recordId(p, key));
    return r ? { ...r } : undefined;
  }

  write(p: Principal, c: Candidate, expectedRevision: number): Decision {
    if (!this.allowedKeys.has(c.key) || !c.eventId.trim() || !c.value.trim() || c.value.length > 256 ||
        !Number.isFinite(c.observedAt) || c.observedAt < 0 || !Number.isSafeInteger(c.generation) || c.generation < 1 ||
        (c.source !== "explicit" && c.source !== "inferred")) return "REJECT";
    const id = recordId(p, c.key);
    const eventKey = JSON.stringify([id, c.eventId]);
    // Assumption: trusted event IDs are immutable; no caller can reuse an ID for different payloads.
    if (this.processed.has(eventKey)) return "NOOP";
    const old = this.records.get(id);
    if ((old?.revision ?? 0) !== expectedRevision) throw new Error("VERSION_CONFLICT");
    if (c.generation !== (old?.generation ?? 1)) return "REJECT";
    if (old?.deleted && c.source !== "explicit") return "REJECT";
    if (old && c.observedAt <= old.observedAt) return "REJECT";
    // Preference-specific policy: inference cannot replace or refresh explicit evidence.
    if (old && !old.deleted && old.source === "explicit" && c.source === "inferred") {
      return old.value === c.value ? "NOOP" : "REVIEW";
    }
    // Even a new confirmation of the same value advances the observation watermark.
    // Otherwise a delayed conflicting event could replace a newer confirmation.
    const next: RecordState = {
      key: c.key, value: c.value, source: c.source, observedAt: c.observedAt,
      revision: expectedRevision + 1, generation: c.generation, deleted: false
    };
    this.records.set(id, next);
    this.processed.add(eventKey);
    this.events.push({ id, revision: next.revision, generation: next.generation, operation: "upsert" });
    return old && !old.deleted ? "UPDATE" : "INSERT";
  }

  forget(p: Principal, key: string, expectedRevision: number, now: number): void {
    if (!this.allowedKeys.has(key) || !Number.isFinite(now) || now < 0) throw new Error("INVALID_FORGET");
    const id = recordId(p, key);
    const old = this.records.get(id);
    if ((old?.revision ?? 0) !== expectedRevision) throw new Error("VERSION_CONFLICT");
    const next: RecordState = {
      key, observedAt: Math.max(now, old?.observedAt ?? now), revision: expectedRevision + 1,
      generation: (old?.generation ?? 1) + 1, deleted: true
    };
    this.records.set(id, next);
    this.events.push({ id, revision: next.revision, generation: next.generation, operation: "delete" });
  }

  outbox(): IndexEvent[] { return this.events.map(e => ({ ...e })); }

  resolveEvent(event: IndexEvent): RecordState | undefined {
    const current = this.records.get(event.id);
    if (!current || current.revision !== event.revision || current.generation !== event.generation ||
        event.operation !== (current.deleted ? "delete" : "upsert")) return undefined;
    return { ...current };
  }

  // Candidate IDs alone are not trusted evidence. Require current revision and authorization.
  revalidate(p: Principal, hit: Pick<IndexEvent, "id" | "revision" | "generation">): RecordState | undefined {
    if (!belongsTo(p, hit.id)) return undefined;
    const current = this.records.get(hit.id);
    if (!current || current.deleted || current.revision !== hit.revision || current.generation !== hit.generation) return undefined;
    return { ...current };
  }
}
```

两个版本概念不同：`revision` 用于并发控制，每次记录变化递增；`generation` 为删除屏障，拒绝删除前产生的候选。真实系统必须由可信 Runtime 绑定 generation、身份及来源，不接受模型自行提供。示例仅允许两个语言偏好键；它不是通用敏感信息过滤器，值仍需上游白名单/DLP。记录 ID 是租户、用户、逻辑键的元组。`processed` 假设事件 ID 不可被重用；生产应保存内容摘要或不可变事件引用，并在同一事务中持久化去重。这里仅成功写入事件去重，拒绝、审核及删除命令的幂等不在教学范围。

### 9.2 Fake Vector Index、索引同步及权威回查

`src/fake-index.ts`

```typescript
import { MemoryLifecycle } from "./lifecycle.js";
import { belongsTo, type IndexEvent, type Principal, type RecordState } from "./types.js";
interface Projection { revision: number; generation: number; value?: string; deleted: boolean }
export type Hit = Pick<IndexEvent, "id" | "revision" | "generation">;
export class FakeVectorIndex {
  private rows = new Map<string, Projection>();
  apply(event: IndexEvent, state: RecordState): void {
    if (state.revision !== event.revision || state.generation !== event.generation ||
        event.operation !== (state.deleted ? "delete" : "upsert")) throw new Error("EVENT_STATE_MISMATCH");
    const old = this.rows.get(event.id);
    if (old && old.revision >= event.revision) return;
    this.rows.set(event.id, {
      revision: event.revision, generation: event.generation,
      value: state.deleted ? undefined : state.value, deleted: state.deleted
    });
  }
  search(p: Principal, query: string): Hit[] {
    return [...this.rows.entries()]
      .filter(([id, r]) => belongsTo(p, id) && !r.deleted && r.value?.includes(query))
      .map(([id, r]) => ({ id, revision: r.revision, generation: r.generation }));
  }
}
export function project(store: MemoryLifecycle, index: FakeVectorIndex, event: IndexEvent): void {
  const state = store.resolveEvent(event);
  if (state) index.apply(event, state);
}
export function retrieve(store: MemoryLifecycle, index: FakeVectorIndex, p: Principal, query: string): RecordState[] {
  return index.search(p, query).flatMap(hit => {
    const r = store.revalidate(p, hit);
    return r ? [r] : [];
  });
}
```

FakeVectorIndex 使用字符串匹配模拟候选召回，并非真实向量检索。它的价值是独立验证版本化投影、重复消费和删除传播。`resolveEvent` 与索引写入之间在真实系统中可能并发变化，因此下游必须进行原子版本检查或等效的代际隔离；`retrieve` 只使用权威记录返回的当前有效内容，不返回索引的旧正文。真实系统还需处理读取与送入模型之间的授权/删除竞态，以及多个异步 Worker 的恢复。

本例保守丢弃落后索引候选，因此可保证教学环境中的安全过滤，但在投影滞后期间会损失召回率。若底层数据不可用，不应悄悄回退到未验证的索引正文。重要结构化事实可以走精确查询。`outbox()` 只是内存事件列表，不是事务性持久化实现；Demo 使用 FakeExtractor/确定性数据而非真实模型。

## 10. Memory Evals：如何判断记忆是否真的有效？

记忆系统不能只评估检索相似度。即使 Recall@K 很高，也可能因召回过时事实、冲突记录或无关历史而降低任务成功率。

| 层级 | 评测对象 |
|---|---|
| L1 Extraction Quality | 候选是否准确、完整、值得持久化 |
| L2 Write Policy Quality | 写入、拒绝、冲突处理是否正确 |
| L3 Retrieval Quality | 是否召回有效且授权的记忆 |
| L4 Memory Utilization | 模型是否正确使用或忽略记忆 |
| L5 Task Outcome | 任务成功率、重复询问、成本是否改善 |

### 10.1 核心评测指标

| 指标 | 衡量内容 |
|---|---|
| Write Precision | 正确且适合持久化的写入 / 全部写入 |
| Write Recall | 被成功写入的目标记忆 / 全部应记住的信息 |
| Conflict Accuracy | 正确处理的冲突 / 全部标注冲突 |
| Stale Recall Rate | 过时召回 / 全部召回 |
| Unauthorized Recall | 未授权记忆泄漏次数 |
| Deletion Resurrection | 已删除记忆复活次数 |
| Task Success Delta | 与无 Memory 基线的任务成功率差 |
| Token Overhead | 增加的上下文成本 |

指标分母为 0 时单独标为 N/A，不把没有测试机会等同于 100% 通过。Unauthorized Recall 和 Deletion Resurrection 应作为安全门禁，不可用其他指标抵消。分层标注权威事实、有效时间、权限和预期回答，使用相同模型、工具权限、预算和任务数据进行对照，防止把其它系统变更归功于 Memory。对模型输出可使用确定性检查、人工标注和校准后的评审模型；保留失败样例，统计不同任务类别的负向收益。

### 10.2 对照实验

原会话中的示意数据如下，**仅用于说明方法，不是实验结果**：

| 场景 | 无长期记忆 | 直接追加记忆 | 生命周期管理 |
|---|---:|---:|---:|
| 偏好延续 | 45% | 84% | 92% |
| 事实更新 | 58% | 48% | 90% |
| 冲突处理 | 60% | 42% | 88% |
| 历史经验复用 | 38% | 76% | 85% |

实验应至少包含上述三个版本。归档版附加 `evals/memory-cases.json` 与 `evals/run.mjs`，用 6 个合成事件序列验证规则：偏好延续、知识更新、乱序、推断冲突、删除、删除后迟到任务。实际执行 `npm run eval` 的 exact match 为无记忆 2/6、简单追加末条 2/6、受控生命周期 6/6。注意无记忆版本在删除后返回空值也算匹配，这个基线只是演示；6 个手工用例不能推断真实任务成功率，未调用 LLM，也未使用 LongMemEval 原始数据集。建议扩大测试集，增加任务难度、时间问答、弃答、跨会话信息整合、越权与恶意输入。

## 11. 生产环境中的失败模式

| 失败模式 | 原因 | 解决方向 |
|---|---|---|
| 记忆持续膨胀 | 所有信息直接追加 | Write Policy、去重、合并 |
| 旧偏好覆盖新偏好 | 异步事件乱序 | 事件时间、CAS |
| 模型推断成为事实 | 来源没有分级 | Evidence Policy |
| 删除后重新出现 | 迟到任务 | Generation、Tombstone |
| 向量索引内容过时 | Dual Write 失败 | Transactional Outbox |
| 恶意指令长期生效 | Memory Poisoning | 写入审查、指令隔离 |
| 任务质量下降 | 召回内容干扰模型 | Context Budget、消融评测 |
| 删除标记无限增长 | 缺少生命周期治理 | 保留策略、删除水位 |

Memory Feedback Loop 是容易忽视的问题：模型根据错误记忆做出错误判断，系统又将其提取为新记忆，后续模型进一步强化错误。模型输出不能自动成为独立事实证据；需要保留原始来源和派生关系，避免同一错误经过多次总结后获得虚假高置信度。对操作性知识需特别谨慎，不能把未经审核的历史动作自动升级为技能或授权。生产观测可记录候选决策分布、冲突率、索引积压/最旧未投递事件、权威回查丢弃率、删除传播延迟与复活数，避免在观测日志保存敏感 payload。

## 12. 动手实践：构建可测试的 Memory Lifecycle

建议约 60 分钟。归档项目用 JavaScript 测试和 Demo 调用编译后的 TypeScript，减少额外 Node 类型依赖。

```text
projects/week-08/
├── README.md
├── package.json
├── tsconfig.json
├── schema.sql
├── src/
│   ├── types.ts
│   ├── lifecycle.ts
│   ├── fake-index.ts
│   ├── fake-extractor.ts
│   └── demo.mjs
├── test/
│   └── lifecycle.test.mjs
└── evals/
    ├── memory-cases.json
    └── run.mjs
```

| 时间 | 实践内容 |
|---|---|
| 0–15 分钟 | 实现 Candidate、Record、Write Policy |
| 15–30 分钟 | 实现冲突处理、CAS、事件去重 |
| 30–45 分钟 | 实现 Outbox、索引投影、删除屏障 |
| 45–60 分钟 | 编写回归测试与 Memory Eval 数据集 |

```bash
npm install
npm run typecheck
npm test
npm run demo
npm run eval
```

### 实践验收清单

- [ ] 同一事件重复提交不会产生新版本。
- [ ] 模型推断不能覆盖明确用户偏好。
- [ ] 迟到事件不能覆盖较新事实。
- [ ] 过期版本写入产生 VERSION_CONFLICT。
- [ ] 不同租户及用户的相同逻辑键相互隔离。
- [ ] 删除后权威记录不再包含原始内容。
- [ ] 旧 generation 的候选写入被拒绝。
- [ ] 旧索引事件不能覆盖新版本。
- [ ] 索引重复消费不会产生重复记录。
- [ ] 索引删除事件执行后无法召回旧内容。
- [ ] 模拟索引延迟，权威回查阻止过时结果。
- [ ] 建立无 Memory 与有 Memory 的对照评测。

推荐测试：删除后迟到写入（对应项目内测试）。

```javascript
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryLifecycle } from '../dist/lifecycle.js';
test('late candidate cannot resurrect memory', () => {
  const store = new MemoryLifecycle();
  const p = { tenantId: 'tenant-a', userId: 'user-a' };
  const candidate = { eventId: 'event-1', key: 'preferences.language', value: 'zh-CN',
    source: 'explicit', observedAt: 100, generation: 1 };
  assert.equal(store.write(p, candidate, 0), 'INSERT');
  store.forget(p, candidate.key, 1, 200);
  assert.equal(store.write(p, { ...candidate, eventId: 'late-event', observedAt: 300 }, 2), 'REJECT');
  assert.equal(store.read(p, candidate.key)?.deleted, true);
  assert.equal(store.read(p, candidate.key)?.value, undefined);
});
```

此测试验证的不是普通删除，而是删除操作与异步候选之间的因果边界。额外挑战：实现可信事件时间排序、拒绝/待审核决策的持久幂等、forget 命令去重、带 ACK 的 Outbox Worker；模拟 Worker 写完索引后崩溃、重新投递和新旧事件交叉。进一步迁移到 PostgreSQL 时，测试多事务竞争、回滚不产生索引事件以及 RLS，而非只验证单进程 Map。

## 13. 进一步思考

1. 用户删除一条记忆但信息仍存在于原始会话时，如何防止后台提取再次生成它？
2. 用户偏好修改时是否要保留历史版本？追溯需求与删除要求冲突如何处理？
3. 向量数据库不支持原子版本比较时，应如何设计安全的索引投影？
4. 为什么 Memory 使用频率不等价于 Memory 价值？
5. 如何设计包含多轮、跨会话更新、冲突、删除与恶意输入的 Memory Benchmark？

## 14. 延伸阅读

2026-12-04 核验以下五个资料入口可访问。稳定的工程原则与文档/API 演进区分：本文不依赖具体 Agent SDK 最新版本；SQL 针对 PostgreSQL 16+ 的基本事务与约束语义，不宣称在当前发行版测试通过。

| 资料 | 阅读重点 |
|---|---|
| [LangChain Memory overview](https://docs.langchain.com/oss/python/concepts/memory)（原 LangGraph memory 链接已重定向） | 长短期记忆与作用域 |
| [MemGPT: Towards LLMs as Operating Systems](https://arxiv.org/abs/2310.08560) | 分层记忆与上下文调度 |
| [LongMemEval: Benchmarking Chat Assistants on Long-Term Interactive Memory](https://arxiv.org/abs/2410.10813) | 提取、跨会话、时间、更新和弃答评测 |
| [Transactional Outbox Pattern](https://microservices.io/patterns/data/transactional-outbox.html) | 事务与异步投递、重复消息 |
| [PostgreSQL Transaction Isolation](https://www.postgresql.org/docs/current/transaction-iso.html) | 事务隔离、并发更新与重试 |

## 15. 本期总结

从第 07 期到第 08 期，Memory 从静态存储架构演进到动态信息治理架构。

| 普通 Memory 实现 | 生产级 Memory 系统 |
|---|---|
| 自动提取并保存 | 候选提取与写入决策分离 |
| 文本追加 | 逻辑键与事实合并 |
| 相似度召回 | 授权、版本、冲突与排序 |
| 删除向量 | 删除传播与防复活 |
| 单次数据库写入 | 事务、Outbox、异步投影 |
| 检索效果评估 | 端到端任务质量评估 |

**Memory Engineering 的本质，不是构建一个更大的记忆库，而是构建一套可信、可演进、可纠错的历史信息管理系统。**

### 验证与边界

实际环境 Node.js 22.16.0、npm 10.9.2、TypeScript 5.8.3（预装）。`npm run typecheck`、`npm test`（15/15）、`npm run demo`、`npm run eval`（受控规则 6/6 合成用例）均通过。未执行 npm install；未运行真实 PostgreSQL、RLS、向量数据库、模型 API、业务认证集成、CI 或分布式并发。SQL 是未执行设计草图。示例不提供持久化、跨系统事务、完整删除治理或生产级安全保证。详见 [项目 README](../projects/week-08/README.md)。

### 下一期预告

**第 09 期｜RAG Ingestion Engineering：从原始文档到可信知识索引**

深入研究文档摄取、解析、清洗、结构感知切片、Metadata、ACL、增量更新、文档版本管理与索引重建机制，区分 Agent Memory Pipeline 和企业知识库 Ingestion Pipeline 的设计边界。
