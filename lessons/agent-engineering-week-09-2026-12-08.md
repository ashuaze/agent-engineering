---
title: "第09期｜RAG Ingestion Engineering：从原始文档到可信知识索引"
issue: 9
date: 2026-12-08
timezone: Asia/Shanghai
tags: [RAG, Ingestion, Chunking, ACL, Versioning, TypeScript]
code_status: "类型检查、16/16 离线测试、Demo 通过；未验证真实解析、embedding、PostgreSQL、CI 或分布式集成"
---

# 第09期｜RAG Ingestion Engineering：从原始文档到可信知识索引

阅读约 20–25 分钟，实践 45–60 分钟。配套源码：[Week 09](../projects/week-09/README.md)。

> RAG 的质量上限，很大程度上在检索之前就被确定了。一个召回算法无法找回从未被正确解析、切片或索引的证据，也无法修补错误的权限模型。

## 01. 系统定位：Ingestion 不是上传文件

前两期讨论 Memory 的分类与生命周期：候选事实必须经过写入政策、逻辑键合并、版本管理和删除传播。企业知识库也有同样的一致性难题，但它的权威来源通常是外部文档系统，而不是对话中的个人偏好。Memory 在历史交互中发现值得复用的信息；RAG Ingestion 将明确授权的外部资料转换为可检索、可引用的证据。二者可以共用任务调度、Outbox 和检索基础设施，不应该混用事实权威性、访问范围与保留期限。

本期学习目标：设计文档版本与任务状态；将格式解析和切片解耦；选择 Metadata、ACL、索引身份；实现安全发布、更新、删除与重建；建立输入质量和数据新鲜度的验收指标。

贯穿示例：企业 IT 知识库的一份 VPN 操作手册从旧客户端迁移到新客户端。运维上传新版、撤销旧团队权限，同时两个异步索引 Worker 乱序完成。如果搜索能找到两套相互矛盾的操作手册，或被撤权人员仍看到旧版，系统就不是可靠的知识库。

```mermaid
flowchart TD
  S[Source connectors] --> R[Raw objects and source manifest]
  R --> P[Parser and OCR]
  P --> N[Normalize structural blocks]
  N --> Q{Quality gate}
  Q -->|reject| X[Quarantine and review]
  Q -->|pass| C[Chunk builder]
  C --> E[Embedding and lexical indexing]
  E --> M[Staged manifest and ACK]
  M --> V[Publish active version]
  A[Trusted ACL sync] --> D[(Canonical document registry)]
  V --> D
  D --> T[Retrieval authorization and version check]
  E --> I[(Search projection)]
  I --> T
  T --> B[Context Builder and citations]
```

设计边界：Source Connector 负责源身份与变化；Ingestion 负责可复现的派生数据；Retrieval 负责当前任务的召回；Context Builder 负责证据预算。模型不能选择文档权限或发布版本。

## 02. 身份和版本：先回答我们到底在索引什么

不要把文件名作为主键，也不要把 SHA-256 当作文档身份。文件可以改名，同一份二进制可以被多个部门分别上传（权限不同），而一个文档可以不断修订。稳定逻辑身份由 `tenant_id + source_id + external_id` 确定。内容哈希识别原始字节，而处理指纹识别从原始输入到索引结果的构建条件。

| 字段 | 语义 | 典型失败 |
|---|---|---|
| document_id | 租户内稳定业务身份 | 改名导致重复或错删 |
| source_seq / cursor | 源事件顺序或同步游标 | 异步任务用完成时间覆盖新版 |
| content_digest | 原文件内容摘要 | 同内容跨 ACL 被错误合并 |
| pipeline_fingerprint | 解析器/切片器/模型/配置版本 | 升级后误判无需重建 |
| revision | 不可变构建版本 | 新旧 Chunk 混合 |
| active_version | 当前唯一发布版本 | 部分构建结果提前对外可见 |
| incarnation | 删除重建屏障 | 迟到的 ACL/构建任务恢复旧授权 |
| acl_seq | 当前 incarnation 内权限版本 | 旧授权覆盖撤销 |

内容指纹建议用可信服务计算：`SHA256(raw_bytes)`；处理指纹对规范序列化的 parser version、normalization config、chunk policy、embedding model/revision/dimensions、lexical analyzer 等求哈希。哈希相同只表示定义范围内输入相同，不代表业务文档相同。改变配置时仍需明确重建意图。若源系统只有不透明 ETag 而无可排序序列，不要对 ETag 比大小；同步器应读取当前源快照，建立本地受控的单调版本/构建顺序，用 CAS 协调并发。同一事件 ID 不同内容应视为冲突而非静默吞掉。

反例：把 `updated_at` 当成可靠顺序，旧 PDF 的 OCR 因 80 页耗时更长，晚于新 PDF 完成，于是覆盖新版。修复：发布条件绑定任务的目标构建版本与权威记录的 desired version，而不是 Worker 完成时间。

## 03. Source Ingestion：变化检测与可恢复任务

上传、Webhooks、定时扫描、全量导入都应汇聚为规范化事件。事件只是变化信号，不是必然可信的最终文档内容。Webhook 可能重复、延迟、丢失；全量扫描必须分页、持久化 cursor，且只有在确认完整快照成功后，才能将未出现的旧对象标为删除。扫描中断时不能批量删除余下资料。

```typescript
interface SourceEvent {
  tenantId: string; sourceId: string; externalId: string;
  eventId: string; sourceVersion: string; observedAt: string;
  operation: 'upsert' | 'delete' | 'acl_changed';
  objectRef?: string; etag?: string;
}
interface IngestionJob {
  documentId: string; targetVersion: number; pipelineFingerprint: string;
  stage: 'FETCH' | 'PARSE' | 'NORMALIZE' | 'CHUNK' | 'EMBED' | 'INDEX' | 'VERIFY' | 'PUBLISH';
  attempt: number; leaseUntil?: string; fencingToken?: number;
  inputRef: string; outputManifestRef?: string; lastError?: string;
}
```

各阶段输入不可变、输出有 manifest，任务重试从已验证的阶段恢复。原始对象使用租户隔离的 Object Storage，持久化内容摘要、大小、源 URI 与采集时刻。下载时限制允许域、大小、超时和重定向，防止 SSRF；解析不可信文件应隔离进程，限制 CPU、内存、展开体积、页数和时间，不自动执行宏或 PDF 脚本。失败分类：暂时网络故障重试；不支持格式或密码保护进入人工处理；OCR 质量过低进入隔离；授权撤销直接停止发布。死信队列是待处理任务，不是任务完成。

状态模型可以拆开：文档可见状态由 active pointer 和 deleted 控制；构建状态独立维护。更新时旧版本仍可用（除非合规要求立即隐藏）；新版本失败不必使旧版本也不可用。初次导入没有可用旧版，因此构建未完成应不召回。

## 04. 解析与清洗：保留结构比提取纯文本重要

同一个 PDF 可能同时包含数字原生文本、扫描图、表格、页眉页脚、脚注和双栏布局。OCR 能读出字符，不代表理解了阅读顺序。HTML 的导航和正文、表格和图片说明，Office 中的批注和正文，也都需要明确处理。

推荐中间层不是一个 string，而是结构块：

```typescript
interface ParsedElement {
  elementId: string;
  type: 'heading' | 'paragraph' | 'list' | 'table' | 'figure' | 'code';
  text: string; sectionPath: string[]; page?: number;
  bbox?: [number, number, number, number];
  tableHtmlRef?: string; confidence?: number;
  sourceSpan?: { start: number; end: number; unit: 'codepoint' | 'byte' };
}
```

设计要点：优先原生文本，按页检测是否需 OCR；记录解析器、OCR 语言、置信度和处理版本；保留原始定位（页码、坐标、标题路径）及原始 artifact 引用。重复页眉/页脚通过跨页频率与位置联合判断，不要全局删除包含相同字样的正文。规范化换行、空白、编码；谨慎处理连字符、数字、单位、代码缩进、表格列。转换后的 offset 不等于原始 PDF 字节位置，应明确坐标系统并记录映射。原文与规范化结果都需要保留可追溯的引用，受数据保留政策约束。

质量门禁不是“解析器退出码为零”：空页比例、每页字符数、OCR 置信度分布、乱码比例、结构异常和表格一致性可帮助识别质量问题。文档本就含空白页或图像时，需要分类型阈值和人工复核；不要仅用一个分数丢弃所有低分证据。采样人工比较原图与输出，尤其是金额、日期、命令参数。

## 05. Chunking：以可回答问题的证据单元为目标

简单固定长度切片速度快，但可能把“仅限财务组”与其操作规则分开，或将表头和数据行拆散。结构感知策略先分段，再在预算内合并相邻同主题块；超长块按句子或段落拆分，最后才回退到字符/Token 切分。

| 策略 | 适合 | 风险 |
|---|---|---|
| Fixed token window + overlap | 无明显结构的正文 | 跨主题混合、重复召回 |
| Section / heading aware | 手册、政策、Markdown | 标题缺失或章节超长 |
| Table aware | 费用、配置矩阵 | 表头丢失、数值错位 |
| Parent-child | 长章节中的细粒度定位 | 扩展父块时超预算或越权 |
| Semantic boundary | 主题变化明显的长文 | 成本、非确定性、跨版本漂移 |

例：VPN 手册章节「Windows 11 / 首次配置」的每一条操作应携带所属标题，引用可回到第几页。索引文本可以是标题路径+内容，展示证据仍应是原始段落，而非生成的摘要。对表格应保留列名、行键、单位和表格范围；跨页表需要验证续表。对代码块避免切断配置命令或改变缩进。Parent-child 的小块适于召回，大块适于回答；扩展必须再次验证父子同属当前版本与授权范围。

预算不只看模型输入窗口。Chunk 过短会缺少证据，过长会稀释相关性、增加 embedding/上下文开销。初始可试 300–600 tokens、10%–15% overlap（教学起点而非普遍最优）。实际按真实 tokenizer 和问答集调参。对于固定窗口长度 L、重叠 O（0 ≤ O < L）、原文 T tokens，窗口数量近似 `max(1, ceil((T-L)/(L-O))+1)`，边界以实际切片器为准。T=10,000、L=500、O=100 得 25 块；无重叠 20 块，索引数约增 25%，最后一块可能不足长度。不要无条件重复每个标题和前后块；检索阶段要合并重复证据并衡量成本。

实践内核用结构块 + Unicode code point 上限演示确定性切片，不是生产 tokenizer；真实部署需要按模型版本预算、边界语义和多语言评测。

## 06. Metadata：让每一个 Chunk 可以被验证

Metadata 不只是搜索过滤器，还是解释、权限和更新的基础。至少保存：

| 类别 | 字段示例 | 用途 |
|---|---|---|
| Identity | tenant, doc, revision, ordinal, chunk_id | 定位、幂等 upsert |
| Provenance | source URI/ref, page, section_path, element IDs | 引用、纠错 |
| Processing | raw digest, parser/chunker fingerprint, embedding fingerprint | 重建和成本复用 |
| Lifecycle | published_at, effective_at, expires_at, active revision | 新鲜度、时效 |
| Access | ACL policy ref/version, scope, classification | 授权过滤及回查 |
| Quality | parse status, language, quality flags | 质量诊断 |

Chunk ID 可以由 (tenant, doc, revision, ordinal) 确定性派生；不能只依赖内容 hash，因为相同内容可能来自不同文档或位置。一个文档内部相同片段也可能具有不同上下文。跨文档复用 embedding 可以节约成本，但必须严格隔离缓存租户、数据处理协议和模型配置，不合并权限与引用。缓存键包含规范化文本与 embedding 指纹；任何敏感正文、嵌入或缓存都应遵守数据治理。对于旧版本的引用，回答保存当时的 version 和 locator，后续打开历史版本仍应重新授权，不因曾经可读而永久开放。

## 07. ACL：将权限从相似度中剥离

在企业系统里，ACL 必须从可信目录或源文档系统同步。不能把“用户有权”写入 prompt 让模型判断；不能将 ACL 作为相关性权重。默认拒绝未知权限，禁止跨 tenant，用户组来自可信身份服务而非模型参数。

推荐三层边界：①搜索端尽量提前过滤 tenant、group/visibility，避免未授权候选进入外部结果和统计；②权威服务在返回正文之前回查当前 ACL、active version、deleted；③Context Builder 在构建模型输入及引用展示时按授权时效策略复核。PostgreSQL RLS 可作为额外防护，但表 owner、BYPASSRLS、连接池身份设置、服务角色等需要单独测试；不能仅靠 tenant 字段声称已经隔离。复杂源权限可能包含继承、显式拒绝、动态群组和文档级例外，不能粗暴转成 allow-list。

```mermaid
sequenceDiagram
  participant A as Source ACL
  participant D as Canonical Store
  participant Q as Search
  participant R as Retrieval Gateway
  participant M as Model
  A->>D: Revoke group access, increment acl_seq
  R->>Q: Query with tenant and available ACL filter
  Q-->>R: Candidate IDs and versions (possibly stale)
  R->>D: Authorize and check current revision
  D-->>R: Deny revoked candidates
  R->>M: Only authorized current evidence
```

索引中的 ACL 是投影，传播延迟不可用作授权放行理由。对于高敏资料，当权威服务不可用，应 fail closed；对已在上下文、缓存、日志或生成中的内容，必须定义撤权生效边界和终止/清理政策。没有普通数据库查询能收回已经被用户看到的内容。权限变化不等同内容变化；不要因为内容 hash 一致而跳过 ACL 同步。示例独立维护 ACL 序列及删除 incarnation，删除后来自旧 incarnation 的授权不得应用到重建文档。

## 08. 索引与发布：从 Dual Write 到版本化可见性

Embedding 是外部计算，写向量库与写业务库不是同一个事务。推荐 staging/publish：目标版本的块和索引先准备，验证预期 Chunk ID manifest、模型指纹、向量维度、写入 ACK；再在权威库内原子切换 active version。旧版本可以异步回收，但不得继续作为当前证据。

```mermaid
sequenceDiagram
  participant W as Ingestion Worker
  participant D as Document DB
  participant I as Search Index
  W->>D: Create desired revision v2, stage manifest
  W->>I: Idempotent upsert v2 chunks
  I-->>W: Index ACK
  W->>D: Transaction: verify desired=v2 and complete manifest
  D->>D: Set active=v2, record GC outbox
  Note over D,I: v1 physical rows may still exist
  W->>I: Asynchronous cleanup of v1
```

在事务中锁定 doc 行或用 CAS（`WHERE desired_version = :v AND deleted=false`）；确保 READY 和完整 manifest 的检查也在一致的事务内。若 v3 已被请求，v2 的旧 Worker 不得发布。不能只检查索引数量：预期 A、B、C 和实际 A、B、D 数量相同却缺失 C。可靠 ACK 应绑定 build 版本、Chunk ID、payload digest、索引 namespace 及可读性；实际索引可见性可能晚于写成功。必要时先查询确认或用版本 namespace 切换。外部系统不支持原子版本比较时，使用不可变 versioned ID 避免旧写覆盖新写，读取回查拒绝孤儿块，定期 GC 与 reconciliation。GC 本身也必须绑定版本，不得误删当前版本。

与第08期的 Outbox 一样，权威状态和待处理事件在一个事务提交，Worker 至少一次执行；幂等 upsert、租约、fencing 和重试退避负责应对重复和崩溃。以下 SQL 是教学设计草图，完整表定义见源码 `schema.sql`，没有实际执行 PostgreSQL。

```sql
BEGIN;
SELECT desired_version, active_version, deleted
FROM documents
WHERE tenant_id = $1 AND source_id = $2 AND external_id = $3
FOR UPDATE;
-- 业务代码验证 !deleted、desired_version=$4、READY 与已确认的完整 manifest；
-- 不满足即 ROLLBACK。同步更新新旧 revision 状态。
UPDATE documents SET active_version=$4
WHERE tenant_id=$1 AND source_id=$2 AND external_id=$3
  AND desired_version=$4 AND NOT deleted;
-- 必须确认 UPDATE 命中 1 行，再写 GC outbox。
COMMIT;
```

一致性不等于所有文档同一时刻更新：单文档原子发布不能保证多文档知识库快照一致。如果政策手册和附件必须同批生效，引入 corpus epoch/manifest 与原子指针；普通 FAQ 可以允许每文档独立更新以减少停顿。

## 09. 增量更新、删除与索引重建

| 变化 | 应执行 | 不应执行 |
|---|---|---|
| 内容变化 | 新 revision、解析切片与索引、发布 | 原地覆盖所有旧块 |
| 仅 ACL 变化 | 权威 ACL 原子更新、清理缓存/投影 | 等待重新 embedding 才撤权 |
| 仅文件改名 | 更新元数据或可追踪引用 | 按文件名创建全新文档 |
| 删除 | 先 tombstone/取消 active，再异步清除 | 仅从向量库删除 |
| parser/model 升级 | 新处理指纹、影子构建、质量门禁 | 新旧 embedding 混用 |

删除必须先取消权威可见性，保留不含正文的顺序屏障，拒绝旧任务复活；再处理对象存储、索引、派生摘要、缓存和日志备份的保留政策。全量 reconcile 比较源清单、权威版本与索引 manifest；孤儿行回收，漏索引重新投递。对于源数据读取失败，不应该把“读不到”解释为“已删除”，需要明确 404、权限失效、临时网络问题等语义。合规删除可能要求立即禁止读，异步物理清除需可跟踪与有截止时限。

模型升级时采用 shadow index：构建新 namespace，固定查询侧 embedding 模型，跑与旧索引相同的回归集，做抽样线上影子对比，原子切换 corpus routing，保留可授权的回滚窗口。混用不同 embedding space 即使维度相同也不能直接比较分数。不要为了节省重建费用让旧索引永久承载不兼容的 schema。监控成本：`embedding_cost ≈ total_input_tokens × price_per_token`（不含解析、存储、网络和重试）；通过内容 hash、稳定 chunk 和配置指纹安全复用，避免逐字符变化触发整库重复嵌入。

## 10. 可观测性与质量验收：文档就绪不代表问题可回答

按文档构建和按知识检索分别观察：

| 指标 | 定义/作用 |
|---|---|
| Ingestion lag | 源事件发生至可检索发布的时延，按 p50/p95/p99 和源分类 |
| Parse coverage | 成功解析的有效页/预期有效页；页数不明应标注 |
| Chunk integrity | 含完整标题路径与定位的块比例、空块与异常长度 |
| Index completeness | 已确认的预期 ID 数/预期 ID 总数，另做集合比对 |
| Stale exposure | 权威回查前后旧版本候选数，最终暴露必须为零 |
| Unauthorized exposure | 无权内容进入模型/引用/可观察接口次数，门禁为零 |
| Citation accuracy | 引用能否定位到支持答案的原文和版本 |
| Retrieval quality | 答案证据 Recall@K、MRR/nDCG（下一期详述） |

观测需要 doc/version/job/stage/attempt/trace 的关联 ID，避免记录敏感正文到通用日志。样本构建：同一问题分别查询旧/新版 VPN 手册；只有有权限的用户可以看新答案；手册存在但 OCR 漏掉关键步骤时，应区分 parser failure 与 ranking failure。准备无答案问题，确认系统不会把空检索伪装成可靠回答。用固定 corpus、固定 query、证据标签及权限标签做变更前后对比；同一错误从解析到生成可能逐层传播，逐层消融才定位根因。

## 11. 实践内核：TypeScript 版本化 Ingestion

环境 Node.js >=22、TypeScript 5.8.3 固定教学版本；不需要真实 LLM。FakeIndex 用字符串检索模拟滞后投影，专注验证版本、ACL 和发布安全，不模拟语义质量。下面是配套项目的完整核心文件（单进程 Map，仅用于离线验证）。

```typescript
export interface Principal { tenant: string; groups: readonly string[] }
export interface DocKey { tenant: string; source: string; externalId: string }
export interface Block { section: string; page: number; text: string }
export interface Chunk { id: string; document: string; version: number; ordinal: number; section: string; page: number; text: string }
export interface Candidate { id: string; document: string; version: number }
export interface Job { document: string; version: number; digest: string; pipeline: string }
interface Revision { digest: string; pipeline: string; state: 'STAGING' | 'READY' | 'PUBLISHED' | 'SUPERSEDED'; chunks: Chunk[] }
interface Document { tenant: string; sourceSeq: number; desired: number; active?: number; deleted: boolean; groups: string[]; aclSeq: number; incarnation: number; revisions: Map<number, Revision> }
const keyOf = (k: DocKey) => JSON.stringify([k.tenant,k.source,k.externalId]);
const idOf = (doc: string, version: number, ordinal: number) => JSON.stringify([doc,version,ordinal]);
const clone = <T extends object>(x: T): T => ({...x});
function seq(n: number) { if (!Number.isSafeInteger(n) || n<1) throw Error('BAD_SEQUENCE'); }
function validateGroups(groups: readonly string[]) { if (groups.some(g=>!g.trim())) throw Error('BAD_GROUP'); }

// Preserves section/page provenance; character budget is NOT a tokenizer.
export function chunkBlocks(doc: string, version: number, blocks: readonly Block[], maxChars = 480): Chunk[] {
  if (!Number.isSafeInteger(maxChars) || maxChars<8) throw Error('BAD_BUDGET');
  const result: Chunk[]=[];
  for (const b of blocks) {
    if (!Number.isSafeInteger(b.page) || b.page<1 || !b.section.trim()) throw Error('BAD_BLOCK');
    const normalized=b.text.replace(/\r\n/g,'\n').trim();
    const chars=Array.from(normalized); // code points, not UTF-16 offsets
    for (let start=0;start<chars.length;start+=maxChars) {
      const text=chars.slice(start,start+maxChars).join('').trim();
      if (!text) continue;
      const ordinal=result.length;
      result.push({id:idOf(doc,version,ordinal),document:doc,version,ordinal,section:b.section,page:b.page,text});
    }
  }
  return result;
}

// In-memory canonical store: trusted adapter supplies sequence/digest/groups, no auth middleware.
export class Ingestion {
  private docs=new Map<string,Document>();
  begin(k:DocKey, sourceSeq:number, digest:string, pipeline:string): Job | undefined {
    seq(sourceSeq); if (!digest || !pipeline) throw Error('BAD_IDENTITY');
    const document=keyOf(k); let d=this.docs.get(document);
    if (!d) { d={tenant:k.tenant,sourceSeq:0,desired:0,deleted:false,groups:[],aclSeq:0,incarnation:0,revisions:new Map()}; this.docs.set(document,d); }
    if (sourceSeq<d.sourceSeq) return;
    if (sourceSeq===d.sourceSeq) {
      if (d.deleted) return;
      const r=d.revisions.get(d.desired)!;
      if (r.digest!==digest || r.pipeline!==pipeline) throw Error('SOURCE_SEQUENCE_CONFLICT');
      return {document,version:d.desired,digest,pipeline};
    }
    const current=d.revisions.get(d.desired);
    d.sourceSeq=sourceSeq;
    // Identical newer source event does not invalidate an identical in-flight build.
    if (!d.deleted && current?.digest===digest && current.pipeline===pipeline) return {document,version:d.desired,digest,pipeline};
    if (current && current.state!=='PUBLISHED') current.state='SUPERSEDED';
    d.desired++; d.deleted=false;
    d.revisions.set(d.desired,{digest,pipeline,state:'STAGING',chunks:[]});
    return {document,version:d.desired,digest,pipeline};
  }
  setAcl(k:DocKey, incarnation:number, aclSeq:number, groups:readonly string[]): boolean {
    seq(aclSeq); validateGroups(groups); const d=this.docs.get(keyOf(k));
    if (!d || d.deleted || d.incarnation!==incarnation || aclSeq<=d.aclSeq) return false;
    d.aclSeq=aclSeq; d.groups=[...new Set(groups)]; return true;
  }
  private requireJob(j:Job) {
    const d=this.docs.get(j.document),r=d?.revisions.get(j.version);
    if (!d || !r || r.digest!==j.digest || r.pipeline!==j.pipeline) throw Error('UNKNOWN_JOB');
    if (d.deleted || d.desired!==j.version) throw Error('STALE_JOB');
    return {d,r};
  }
  stage(j:Job, blocks:readonly Block[], maxChars=480): Chunk[] {
    const {r}=this.requireJob(j); const chunks=chunkBlocks(j.document,j.version,blocks,maxChars);
    if (!chunks.length) throw Error('EMPTY_PARSE');
    if (r.state!=='STAGING') {
      if (JSON.stringify(r.chunks)!==JSON.stringify(chunks)) throw Error('IMMUTABLE_REVISION');
      return r.chunks.map(clone);
    }
    r.chunks=chunks; r.state='READY'; return chunks.map(clone);
  }
  publish(j:Job, indexed:readonly string[]): void {
    const {d,r}=this.requireJob(j);
    if (r.state==='PUBLISHED') return;
    if (r.state!=='READY') throw Error('NOT_READY');
    const ids=new Set(indexed);
    if (ids.size!==r.chunks.length || r.chunks.some(c=>!ids.has(c.id))) throw Error('INCOMPLETE_INDEX');
    if (d.active!==undefined) d.revisions.get(d.active)!.state='SUPERSEDED';
    r.state='PUBLISHED'; d.active=j.version;
  }
  remove(k:DocKey, sourceSeq:number): boolean {
    seq(sourceSeq); const id=keyOf(k); let d=this.docs.get(id);
    if (!d) { d={tenant:k.tenant,sourceSeq:0,desired:0,deleted:true,groups:[],aclSeq:0,incarnation:0,revisions:new Map()}; this.docs.set(id,d); }
    if (sourceSeq<=d.sourceSeq) return false;
    d.sourceSeq=sourceSeq; d.deleted=true; d.active=undefined; d.groups=[]; d.incarnation=sourceSeq; d.aclSeq=0;
    for (const r of d.revisions.values()) r.state='SUPERSEDED';
    return true;
  }
  // Reject stale or foreign candidates before their text leaves the trusted service.
  retrieve(p:Principal, candidates:readonly Candidate[]): Chunk[] {
    const seen=new Set<string>(); const out:Chunk[]=[];
    for (const c of candidates) {
      const d=this.docs.get(c.document);
      if (!d || d.tenant!==p.tenant || d.deleted || d.active!==c.version || !d.groups.some(g=>p.groups.includes(g))) continue;
      const r=d.revisions.get(c.version); if (r?.state!=='PUBLISHED') continue;
      const chunk=r.chunks.find(x=>x.id===c.id); if (!chunk || seen.has(chunk.id)) continue;
      seen.add(chunk.id); out.push(clone(chunk));
    }
    return out;
  }
}

// Fake search projection, deliberately keeps stale rows to simulate delayed deletion.
export class FakeIndex {
  private rows=new Map<string,Chunk>();
  put(chunks:readonly Chunk[]): string[] { for (const c of chunks) this.rows.set(c.id,clone(c)); return chunks.map(c=>c.id); }
  search(q:string): Candidate[] { return [...this.rows.values()].filter(c=>c.text.includes(q)).map(({id,document,version})=>({id,document,version})); }
}
```

注意：`setAcl` 的 incarnation 由源生命周期适配器绑定，不能让调用者随意选择；删除和重建需要完整 ACL 快照，示例对未知组默认拒绝。`publish` 只验证可信 ACK 的 ID 集合，不证明真实索引持久化、读取一致性。代码中 `sourceSeq` 对每个文档单调，ACL 使用另一条按 incarnation 单调的序列；真实系统的源序列、重建版本和协调器协议需分开设计。示例未持久化任务阶段、完整历史事件、物理删除和 Outbox，SQL 仅示意。FakeIndex 保留旧块用于证明回查的必要性，不能将其当作真正删除。

## 12. 45–60 分钟动手实践

进入 `projects/week-09/`；运行 `npm install`、`npm run typecheck`、`npm test`、`npm run demo`。实践用例均不依赖模型 API。若环境已有 TypeScript 5.8.3 可直接跑后面三条；安装失败需如实记录。

| 时间 | 任务 | 验收 |
|---|---|---|
| 0–15 分钟 | 增加多页结构块 fixture，修改 chunk budget | 每块可回溯页码/章节，超长块有界，空解析拒绝 |
| 15–30 分钟 | 模拟新版和旧版 Worker 乱序完成 | 旧 Worker 发布失败，staging 期间只读旧 active |
| 30–45 分钟 | 模拟权限撤销、删除、重建和迟到 ACL | 检索空、旧事件拒绝、重建默认无权限 |
| 45–60 分钟 | 增加 manifest 错误或缺失索引测试 | 错误集合无法发布；保留旧版可见性；记录限制 |

示例测试思路：

```javascript
const j1 = store.begin(key, 1, 'hash1', 'parser@1');
store.setAcl(key, 0, 1, ['it']);
store.publish(j1, index.put(store.stage(j1, blocksOld)));
const j2 = store.begin(key, 2, 'hash2', 'parser@1');
index.put(store.stage(j2, blocksNew));
// 尚未 publish：必须只有旧版。
assert.deepEqual(store.retrieve(principal, index.search('VPN')).map(c=>c.version), [1]);
store.setAcl(key, 0, 2, []);
assert.equal(store.retrieve(principal, index.search('VPN')).length, 0);
```

以上片段的 store/index/key/blocks/principal 由测试 fixture 提供，完整测试在项目中。额外挑战：实现一个持久化 SourceEvent inbox（事件 ID + payload digest），模拟发布 CAS 冲突及事务回滚；实现 ACL 独立同步、按源快照 reconciliation 和 versioned GC，验证在真实 PostgreSQL 两个连接竞争时没有部分发布。再引入真实 PDF/OCR 样本和 embedding 模型，测量切片质量与成本，不要把规则测试当作真实检索评测。

## 13. 思考题

1. 同一二进制被两个租户上传，如何安全复用解析或 embedding 结果？哪些数据必须独立？
2. 源平台只提供 ETag 和不可靠 Webhook，如何设计增量同步、重扫和单调构建版本？
3. 为什么新索引行已写入也不代表可发布？如何判断读一致性、manifest 完整与原子切换？
4. 向量索引的 ACL 还没更新，权威存储刚撤权。如何处理正在生成的答案、候选泄漏和缓存？
5. 政策手册与附件必须同时更新，单文档 active pointer 是否足够？如何设计 corpus epoch 和回滚？

## 14. 参考资料

2026-12-08 已打开并核验五个资料入口。稳定原则与具体版本分开：示例 SQL 以 PostgreSQL 16+ 基本事务/约束为设计范围，未实际运行；官方 current 文档会随版本变化。项目固定 TS 5.8.3，并不宣称最新；本期不使用特定 SDK 的易变 API。

- [Unstructured — Chunking](https://docs.unstructured.io/open-source/core-functionality/chunking)：格式解析后的结构元素切片、长元素拆分与表格处理。
- [PostgreSQL — Row Security Policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)：RLS 的策略边界、角色与默认拒绝。
- [PostgreSQL — Transaction Isolation](https://www.postgresql.org/docs/current/transaction-iso.html)：并发事务、隔离与重试。
- [pgvector](https://github.com/pgvector/pgvector)：向量索引、过滤及近似搜索的工程权衡，下一期进一步讨论。
- [Microsoft Learn — Change and delete detection](https://learn.microsoft.com/en-us/azure/search/search-how-to-index-azure-blob-changed-deleted)：增量索引与删除检测的区别，旧 URL 已重定向。

## 15. 总结与下期预告

生产级 Ingestion 的产物不是一些向量，而是一套可追溯、可验证、可发布、可撤销的知识版本。文档身份与内容身份分离；解析结构与切片分离；权威状态与检索投影分离；内容更新与权限更新分离；写入成功与对外可见分离。第08期 Memory 的 revision、tombstone 与权威回查在这里再次出现，但这次面向外部知识来源。

实际环境 Node.js v22.16.0、npm 10.9.2、TypeScript 5.8.3（预装）。类型检查、16/16 离线测试和 Demo 通过，未执行 npm install。未测试真实 OCR、embedding、PostgreSQL/RLS、向量索引、CI、真实身份授权或分布式并发。未宣称生产就绪。详情见项目 README。

**下一期｜第10期 Retrieval Pipeline：BM25、Vector、Hybrid Search 与 Rerank。** 以本期发布的可信证据为基础，讨论查询改写、召回合并、ACL 前置过滤、排序、证据去重和检索评测；理解为什么检索得分不能直接等同回答质量。
