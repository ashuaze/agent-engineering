---
title: "第 12 期｜Model Gateway：模型路由、缓存、可靠性与成本控制"
series: "Agent 工程深度学习"
issue: 12
date: 2026-12-22
timezone: Asia/Shanghai
tags: [Agent, Model-Gateway, Routing, Cache, Reliability, Budget, TypeScript]
code_status: "Node.js 24.24.0，TypeScript 5.8.3；离线类型检查、4 个单元测试和演示通过。未连接真实模型供应商、数据库、分布式限流或生产 CI。"
---

# 第 12 期｜Model Gateway：模型路由、缓存、可靠性与成本控制

2026-12-22 · 第三阶段：编排与治理 · 阅读约 20–25 分钟 · 实践约 45–60 分钟

[第 11 期｜Planning & Routing：智能体的决策边界与执行编排](https://github.com/ashuaze/agent-engineering/blob/main/lessons/agent-engineering-week-11-2026-12-18.md) · [本期实践项目](https://github.com/ashuaze/agent-engineering/tree/main/projects/week-12)

> **贯穿案例**：企业 IT 助手收到一个“帮我分析这次线上告警，并给出修复步骤”的请求。系统需要先用便宜模型做分类，再用具备工具调用能力的模型规划，最后用高质量模型生成面向人的结论。请求可能包含受限日志，某个供应商正在限流，租户预算也只剩一小部分。

## 开篇问题：模型调用为什么要成为一个独立的系统边界？

如果每个 Agent 步骤都直接调用供应商 SDK，系统会很快出现四类不可见的耦合。

第一，Planner、Context Builder 和 Evaluator 各自选择模型，同一个租户的预算无法被统一控制。第二，供应商短暂返回 429 时，每个调用方都用自己的重试策略，失败会被放大成流量尖峰。第三，模型输出被缓存后，权限、提示词版本或知识版本变化，旧答案可能被错误复用。第四，团队可以统计总 Token，却无法回答一次业务操作究竟花了多少钱、哪个模型路由带来了质量收益。

本期的可检验主张是：**Model Gateway 的核心价值不是把多个 SDK 包一层，而是把模型调用变成一个有能力约束、资源准入、失败语义、缓存身份和成本回执的受治理资源。**

验证这个主张的方法很直接。给同一组请求注入模型故障、预算竞争、权限变化和缓存命中，检查系统是否仍然满足以下性质。

- 不具备所需能力或数据权限的模型永远不会被选中。
- 重试不会把不可重试的副作用或流式半成品再次提交。
- 缓存不会跨租户、跨权限、跨提示词版本复用结果。
- 并发请求不能通过竞态条件超出预算。
- 每次调用都有可关联的模型版本、策略版本、实际用量和失败原因。

这些性质靠 Prompt 约定无法保证，需要由 Gateway 和 Runtime 的确定性代码共同实现。

## 01. 它在 Agent 系统中的位置

第 11 期将 Planning 与 Routing 的决策边界分开了。Planner 可以提出步骤和模型需求，Router 可以选择执行路径，但二者都不应该直接掌握供应商凭证、租户配额或安全策略。Model Gateway 位于 Runtime 和模型供应商之间，承接的是**模型资源治理**。

```mermaid
flowchart LR
    A[Runtime / Planner] --> B[Request Normalizer]
    B --> C[Policy + Budget Admission]
    C --> D[Capability Router]
    D --> E[Cache + Reliability]
    E --> F[Provider Adapters]
    F --> G[Model Providers]
    E --> H[Usage Receipt / Trace]
```

Gateway 接收的是一次逻辑推理请求，而不是某个供应商的原始 JSON。逻辑请求应至少包含租户、任务类型、所需能力、输入数据分类、截止时间、预算上限、提示词版本和工具 Schema 版本。供应商 Adapter 负责把它转换成具体协议，Runtime 只消费统一的响应和错误模型。

### 四层职责

| 层次 | 解决的问题 | 典型职责 |
|---|---|---|
| 协议抽象 | 不同供应商接口不一致 | 消息、工具调用、流式事件、错误归一化 |
| 路由与可靠性 | 选谁、失败怎么办 | 能力过滤、健康状态、重试、回退、熔断 |
| 资源治理 | 谁能用多少 | 预算预留、并发、优先级、租户配额 |
| 智能治理 | 花费是否值得 | 质量评测、成本归因、策略版本、路由复盘 |

把所有层都实现成一个巨大的 Proxy 会造成新的耦合。协议层的确定性适配可以先稳定下来，资源和智能治理则应保留独立的接口，便于以后替换计费或评测系统。

## 02. Model Registry：注册能力，而不是注册名称

一个只有 `provider` 和 `modelId` 的配置表不足以支撑路由。Gateway 需要同时记录静态能力、合规属性、价格版本和动态健康状态。静态能力回答“它能不能做”，健康状态回答“它现在是否值得调用”。

```typescript
interface ModelDescriptor {
  id: string;
  provider: string;
  revision: string;
  capabilities: {
    toolCalling: boolean;
    structuredOutput: boolean;
    vision: boolean;
    streaming: boolean;
  };
  limits: {
    contextWindow: number;
    maxOutputTokens: number;
  };
  policy: {
    regions: string[];
    dataClasses: string[];
  };
  pricing: {
    inputMicrosPerMillion: number;
    outputMicrosPerMillion: number;
    effectiveFrom: string;
  };
}

interface ModelHealth {
  modelId: string;
  observedAt: string;
  healthy: boolean;
  p95LatencyMs: number;
  errorRate: number;
  remainingConcurrency: number;
}
```

这里有两个容易被混淆的事实。

**支持结构化输出不代表任务质量足够。** 能力字段只能作为硬过滤条件，任务质量应由针对任务类型的评测数据提供。**健康也不是永久属性。** 供应商的限流、区域故障和价格变化都需要有时间戳。把健康状态写回模型静态表，会让缓存和审计无法解释过去的决策。

Registry 还需要版本化。一个模型的价格或工具调用协议变化时，旧的成本估计和旧的缓存键不能悄悄继续使用。实际实现可以用 `descriptorRevision` 和 `pricingRevision` 作为不可变快照，路由决策记录它们的值。

## 03. 路由是约束优化，不是“挑最强的模型”

对请求 (r) 和候选模型 (m)，先得到满足硬约束的集合 (F(r))，再在集合内排序。

\[
F(r)=\{m\mid Capability(m)\supseteq Required(r),
DataPolicy(m)\supseteq DataClass(r),
Budget(m)\leq Remaining(r),
Health(m)=healthy\}
\]

在 (F(r)) 内，可以用质量、成本和延迟建立排序函数。

\[
m^*=\arg\max_{m\in F(r)}[Q(m,t)-\lambda C(m,r)-\mu L(m,r)]
\]

数据合规、权限、工具能力和上下文窗口属于硬约束，不能用更高的质量分数抵消。质量分数、延迟和价格才适合参与软排序。这个区分可以防止“高质量模型所以允许读取受限数据”这类错误决策进入代码。

```mermaid
flowchart TD
    A[Registered models] --> B{Capabilities}
    B -->|fail| X[Reject with reason]
    B --> C{Data policy and region}
    C -->|fail| X
    C --> D{Context and deadline}
    D -->|fail| X
    D --> E{Budget admission}
    E -->|fail| X
    E --> F[Rank by quality cost latency]
    F --> G[Pin model revision]
```

### 一个真实可用的替代设计

很多团队一开始会给每个任务写一个固定模型名。这种设计在模型数量少、流量小且没有数据合规差异时很有效，调试路径也最短。可以保留固定路由作为默认策略，在以下条件出现时再引入动态选择。

- 同一任务有清晰的低成本和高质量档位，并且评测能区分两者。
- 供应商故障需要切换，且切换模型不会改变工具协议或安全边界。
- 租户、区域或数据分类决定了可用模型集合。
- 预算、截止时间和并发容量会随请求变化。

动态路由的收益必须用回归集测量。只比较平均 Token 费用不够，至少要同时看任务成功率、错误接受率、P95 延迟、回退比例和每次成功任务成本。

### 失败路径：把模型名称交给模型

让模型输出“下一步使用哪一个模型”看起来灵活，实际上会把供应商凭证、预算和合规决策暴露给不可信输入。模型可以提出 `quality=high` 或 `needsVision=true`，但最终的候选过滤和版本绑定必须由 Gateway 完成。模型也不能通过改写任务类型来绕过数据分类。

## 04. 缓存：复用计算，不复用安全判断

Model Gateway 中常见的缓存至少有四种。

| 类型 | 复用对象 | 主要收益 | 主要风险 |
|---|---|---|---|
| Prefix cache | 重复提示词前缀的推理计算 | 降低重复计算 | 命中条件依赖供应商实现 |
| Exact response cache | 完全匹配请求的响应 | 降低成本和延迟 | 陈旧、权限变化、工具副作用 |
| Semantic cache | 语义相近问题的响应 | 提高相似问句命中率 | 错误相似、跨租户泄漏 |
| Embedding cache | 文本到向量的结果 | 避免重复嵌入 | 模型或预处理版本不一致 |

Prefix cache 通常不会改变结果语义，Exact response cache 会直接跳过模型推理，Semantic cache 还增加了“相似是否足够”的判定。因此三者的失效和审计要求不同。

### 缓存键必须包含安全身份

只对用户问题做哈希是不安全的。两个用户都问“我的工资是多少”，它们的身份、权限和知识版本可能完全不同。一个可审计的响应缓存身份至少应包括以下字段。

```typescript
interface ResponseCacheIdentity {
  tenantId: string;
  subjectId: string;
  authorizationScopeHash: string;
  modelRevision: string;
  promptRevision: string;
  toolSchemaHash: string;
  policyRevision: string;
  knowledgeVersion?: string;
  normalizedRequestHash: string;
}
```

缓存命中前仍然要执行当前请求的权限检查。缓存键可以降低误用概率，不能替代授权。包含工具调用的响应更严格。一个模型响应可能提出“创建工单”，它只是提议，不是已完成的业务动作。缓存可以复用可见的文本结果，不能跳过 Tool Gateway 的授权、幂等和回执查询。

### 失效策略与代价

权限撤销、提示词改变、工具 Schema 改变、知识版本更新和模型版本升级都可能让旧结果失效。最安全的策略是把版本作为键的一部分，让旧缓存自然不可命中。代价是命中率下降和存储增长。TTL 只能处理时间陈旧，不能处理权限变化。对于受限数据，宁可牺牲命中率，也不要把授权判断委托给缓存。

## 05. 可靠性：Retry、Fallback 和 Circuit Breaker 各自解决什么

这些机制不应被合并成“失败就再试一次”。

- **Retry** 处理可恢复的瞬时故障，例如连接中断或有明确 `Retry-After` 的限流。它需要有界次数、指数退避和抖动。
- **Fallback** 处理主模型不可用，但备用模型满足同一安全和能力约束的情况。回退必须记录模型变化，不能静默伪装成同一次推理。
- **Circuit breaker** 处理持续故障。它在一段时间内拒绝向已经失败的供应商发送请求，避免雪崩，再用探测请求判断是否恢复。

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Open: error threshold reached
    Open --> HalfOpen: cool-down elapsed
    HalfOpen --> Closed: probe succeeds
    HalfOpen --> Open: probe fails
```

### 错误分类比重试次数更重要

| 错误 | 是否自动重试 | 说明 |
|---|---|---|
| 网络瞬时断开 | 有界重试 | 需要确认请求是否已被供应商接受 |
| 429 限流 | 遵守 Retry-After | 结合租户队列和并发额度 |
| 持续 5xx | 熔断或回退 | 备用模型必须重新过硬约束 |
| 上下文超限 | 不盲目重试 | 回到 Context Builder 调整 |
| 参数不合法 | 拒绝 | 修复请求或 Schema |
| 认证失败 | 停止 | 不重复发送凭证错误请求 |
| 安全策略拒绝 | 不绕过 | 更换模型不能规避策略 |

### 流式响应的边界

流式响应一旦向用户输出了首个 Token，就不能简单切换到另一模型再拼接。那会产生重复文本、语义冲突或两个相互矛盾的工具调用。Gateway 应显式记录 `BEFORE_FIRST_TOKEN`、`STREAMING`、`COMPLETED` 和 `INTERRUPTED` 四个阶段。首 Token 之前可以透明回退，之后应发送中断事件，或由应用层执行明确的重新生成策略。

同样，工具调用请求不能按普通文本请求重试。调用是否已经到达 Tool Gateway，是一个未知结果问题。Runtime 需要沿用第 4 期的检查点与第 5 期的幂等键，先查询回执，再决定是否再次请求模型。

## 06. 预算与准入：从事后统计到事前 Reservation

许多系统只在响应结束后统计 Token，这只能做账单，不能做预算控制。并发请求都先读取“剩余预算”再扣减，会出现竞态，最终支出超过限制。

Gateway 应在调用前预留一个估算上限，在调用后用实际用量结算并释放未使用部分。

```mermaid
sequenceDiagram
    participant R as Runtime
    participant G as Model Gateway
    participant B as Budget Ledger
    participant M as Provider

    R->>G: Generate request
    G->>B: Reserve estimated maximum
    B-->>G: Reservation granted
    G->>M: Invoke model
    M-->>G: Response and usage
    G->>B: Settle actual usage
    B-->>G: Release unused reservation
    G-->>R: Result and usage receipt
```

预算需要分层组织。组织、租户、用户、Run 和 Step 都可以有上限。子 Agent 不能通过重新规划自动获得新的预算。高优先级请求可以有独立额度，但不能跳过组织级安全限制。

一个 PostgreSQL 原子预留可以写成如下形式。

```sql
UPDATE budget_accounts
SET reserved_micros = reserved_micros + $1
WHERE id = $2
  AND spent_micros + reserved_micros + $1 <= limit_micros
RETURNING id, reserved_micros;
```

实际计费还需要 Reservation Ledger、幂等结算、超时回收和“供应商返回未知用量”的处理。单条 SQL 只是并发扣减的一个原子步骤，不是完整计费系统。

## 07. 计量：成本回执要能回到业务任务

只记录供应商账单无法回答“这次 IT 工单为什么花了这么多”。每个模型调用都应生成不可变的 Usage Receipt，至少包含：

- `traceId`、`runId`、`stepId`、租户和主体；
- 模型 ID、revision、路由策略 revision；
- 输入和输出 Token，估算成本与最终成本；
- 缓存命中、重试次数、回退模型、延迟和错误分类；
- 数据分类和权限范围的哈希，而不是原始敏感数据。

成本归因应在调用完成时写入 Runtime 的 Step 事件。这样可以把一次模型成本和一次工具副作用、一次检索版本、一次人工审批关联起来。将成本仅写入独立监控系统，会失去任务级重放和事后审计能力。

## 08. 一个最小的 Gateway 实现

下面的代码刻意把硬过滤、排序和预算预留放在同一个纯函数边界，便于离线验证。真实系统还需要数据库事务、供应商 Adapter、流式事件和分布式限流。

```typescript
export type Capability = "text" | "tools" | "json" | "vision";

export interface Candidate {
  id: string;
  capabilities: Capability[];
  contextWindow: number;
  maxOutputTokens: number;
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

export function selectModel(
  request: RoutingRequest,
  candidates: Candidate[],
): Candidate {
  const eligible = candidates.filter(model =>
    model.healthy &&
    request.requiredCapabilities.every(cap => model.capabilities.includes(cap)) &&
    model.dataClasses.includes(request.dataClass) &&
    model.contextWindow >= request.inputTokens + request.maxOutputTokens &&
    model.estimatedCostMicros <= request.budgetMicros &&
    model.estimatedLatencyMs <= request.deadlineMs &&
    model.qualityScore >= request.minQuality,
  );

  if (eligible.length === 0) {
    throw new Error("NO_ELIGIBLE_MODEL");
  }

  return eligible.sort((a, b) => {
    const aScore = a.qualityScore * 100 - a.estimatedCostMicros / 1000 - a.estimatedLatencyMs / 100;
    const bScore = b.qualityScore * 100 - b.estimatedCostMicros / 1000 - b.estimatedLatencyMs / 100;
    return bScore - aScore;
  })[0];
}
```

这个实现有意不支持“质量不够时自动放宽数据权限”。如果没有符合条件的候选模型，系统应返回可解释的拒绝原因，由上层决定缩短上下文、请求用户确认或进入人工队列。

### 最小调用流程

```typescript
export interface UsageReceipt {
  requestId: string;
  modelId: string;
  modelRevision: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostMicros: number;
  actualCostMicros: number;
  cache: "miss" | "hit";
  attempts: number;
}

export async function generate(
  request: RoutingRequest,
  candidates: Candidate[],
  invoke: (model: Candidate) => Promise<{ text: string; inputTokens: number; outputTokens: number }>,
): Promise<{ text: string; receipt: UsageReceipt }> {
  const model = selectModel(request, candidates);
  const started = Date.now();
  const result = await invoke(model);
  const actualCostMicros = result.inputTokens * 2 + result.outputTokens * 8;
  return {
    text: result.text,
    receipt: {
      requestId: crypto.randomUUID(),
      modelId: model.id,
      modelRevision: "demo-revision",
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      estimatedCostMicros: model.estimatedCostMicros,
      actualCostMicros,
      cache: "miss",
      attempts: 1,
    },
  };
}
```

教学代码中的价格只是确定性夹具，不能代表任何供应商当前价格。生产实现应从带生效时间的配置快照读取价格，并把快照版本写入回执。

## 09. 设计取舍与失败路径

### 固定路由与动态路由

固定路由的优点是可预测、易回归和低延迟，适合单一任务与稳定流量。动态路由可以利用成本和质量差异，但引入了策略版本、评测漂移和更复杂的审计。先用固定路由建立基线，再用离线评测证明动态路由能降低“每个成功任务成本”或改善 P95 质量，才值得启用。

### Exact cache 与 semantic cache

Exact cache 的错误空间主要是版本和权限失效，容易通过键设计和 TTL 控制。Semantic cache 还需要阈值评估、否定样本和跨领域隔离，错误命中更难发现。高风险业务应先使用 Exact cache，并把 semantic cache 限制在低风险、只读、可验证的内容上。

### Fallback 与质量降级

回退模型不是免费的。它可能改变工具调用协议、结构化输出稳定性和内容安全行为。每个候选模型都要重新走能力和政策过滤，并在回执中记录回退原因。若没有满足硬约束的模型，应返回明确的暂不可用，而不是自动降级到未授权供应商。

### 失败场景推演

1. **预算并发超限**：两个请求同时读取余额并调用模型。修复方法是预留操作具备原子条件，失败请求在模型调用前结束。
2. **缓存跨权限复用**：键只包含问题文本。修复方法是加入租户、主体、权限范围、策略和知识版本，命中前仍做当前授权检查。
3. **429 风暴**：每个 Worker 独立重试。修复方法是集中限流、遵守 `Retry-After`、带抖动退避并以熔断保护供应商。
4. **流式回退重复**：输出部分文本后切换模型。修复方法是把首 Token 作为状态边界，发送中断事件，不拼接两个生成序列。
5. **工具调用被缓存**：直接重放旧的 Tool Call。修复方法是缓存文本或计划提议，不缓存已完成副作用，所有动作重新经过 Tool Gateway。

## 10. 动手实践：离线 Model Gateway

项目入口是[第 12 期实践目录](https://github.com/ashuaze/agent-engineering/tree/main/projects/week-12)，不调用真实模型，使用 FakeProvider 和内存 Budget Ledger 验证决定性部分。

1. **跑基线**。执行 `npm install`、`npm run typecheck`、`npm test` 和 `npm run demo`。记录 Node.js、TypeScript 版本以及每个命令的结果。
2. **改硬约束**。加入一个不支持 `tools` 或不允许当前数据分类的候选模型，断言它永远不会被选中。
3. **做预算竞态**。让两个请求并发预留同一账户，预算只够一个请求，断言只有一个 Reservation 成功。
4. **做缓存隔离**。让两个租户使用相同问题文本和不同权限哈希，断言缓存键不同。随后改变 `policyRevision`，断言旧结果不命中。
5. **做故障注入**。模拟一次 429、一次持续 5xx 和一次参数错误，分别观察 Retry、Fallback 和 Reject 的分支。为流式响应增加首 Token 后的中断测试。

### 验收条件

- 不满足能力、数据策略、上下文、预算或截止时间的模型被拒绝，并有稳定错误码。
- 预算预留具备原子语义，未获得 Reservation 的请求不会调用 Provider。
- 缓存身份包含租户、主体、权限范围、模型、提示词、工具 Schema 和策略版本。
- 重试次数有上限，参数错误和安全拒绝不会被重试。
- 每次调用产生包含模型 revision、策略 revision、用量和尝试次数的回执。

### 本期验证状态

本期项目在 Node.js 24.24.0 和 TypeScript 5.8.3 下使用无运行时依赖的离线夹具验证。已通过类型检查、4 个单元测试和演示。未验证真实供应商价格、真实流式协议、PostgreSQL 事务隔离、分布式限流、跨区域故障转移、真实权限服务和 CI。测试通过只说明教学实现满足夹具中的断言，不能推断生产系统的可用性或模型质量。

## 11. 复盘清单

上线前至少回答以下问题。

- 哪些字段是路由硬约束，哪些只是排序偏好？
- 模型版本、价格版本和提示词版本能否在一次调用后被准确恢复？
- 缓存命中是否仍执行当前权限检查？权限撤销如何使旧结果失效？
- 已发送部分流式输出后，系统向客户端传递什么状态？
- 模型调用与 Tool Gateway 的副作用是否使用不同的幂等语义？
- 预算失败是在模型调用前被拒绝，还是调用后才发现？
- 一次成功业务任务的成本能否关联到 Run、Step、租户和路由策略？

## 12. 思考题

1. 如果低成本模型在评测集上质量略低，但能把 P95 延迟减半，应该用哪些业务指标决定是否启用它？
2. 为什么 TTL 不能替代权限版本？请给出一个撤权后仍然命中缓存的具体序列。
3. 供应商返回 500 时，什么证据能让你判断请求没有产生副作用，从而安全重试？
4. 多租户共享 Prefix Cache 时，哪些内容可以共享，哪些内容必须按租户隔离？
5. 预算预留成功后进程崩溃，Reservation 如何回收，如何避免重复结算？

## 13. 参考资料

以下链接在 2026-12-22 查阅。链接说明的是公开协议或架构原则，本文的路由公式、错误分类和缓存身份是基于这些材料的工程推导。

1. [OpenAI API 文档：Rate limits](https://platform.openai.com/docs/guides/rate-limits) · 限流、退避和请求控制。
2. [OpenAI API 文档：Prompt caching](https://platform.openai.com/docs/guides/prompt-caching) · 提示词前缀缓存的工作边界。
3. [Anthropic：Building effective agents](https://www.anthropic.com/research/building-effective-agents) · 固定流程与动态 Agent 模式的取舍。
4. [Temporal：Workflow definition](https://docs.temporal.io/workflow-definition#deterministic-constraints) · 长任务恢复和确定性约束，与本文的 Gateway 交接语义相关。
5. [PostgreSQL：UPDATE](https://www.postgresql.org/docs/current/sql-update.html) · 原子条件更新示例的数据库语义。示例不等于完整计费实现。
6. [OpenTelemetry：Traces](https://opentelemetry.io/docs/concepts/signals/traces/) · Trace、Span 和跨服务关联的公开规范。

## 14. 下期预告

第 13 期进入 Agent Security。我们将把 Prompt Injection、检索内容污染、工具权限和数据外泄放在同一条攻击链上，讨论为什么“让模型忽略恶意指令”不能成为安全边界，以及 Gateway、Context Builder 和 Tool Gateway 如何共同执行授权。

## 本期资料

- [GitHub 课程正文](https://github.com/ashuaze/agent-engineering/blob/main/lessons/agent-engineering-week-12-2026-12-22.md)
- [GitHub 实践目录](https://github.com/ashuaze/agent-engineering/tree/main/projects/week-12)
- [课程 Space 首页](https://chatgpt.com/space/page_6b1b6db80360819186d916f442964784)
- [第三阶段：编排与治理](https://chatgpt.com/space/page_47d8da7c04f88191ae6977cedf701ad9)
- [资料文件夹](https://chatgpt.com/library/d/6b1b6778c96c819189b525f001595bd4)

> **未验证边界**：本文没有宣称任何供应商的当前价格、限流阈值或缓存命中率，也没有用离线测试替代真实模型、数据库、分布式系统和生产权限服务验证。上线前应将这些边界转化为环境级测试与运行时监控。
