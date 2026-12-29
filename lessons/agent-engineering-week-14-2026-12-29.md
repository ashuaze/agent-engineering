---
title: "第 14 期｜Agent Observability：执行追踪、因果关系、审计与可重放调试"
series: "Agent 工程深度学习"
issue: 14
date: 2026-12-29
timezone: Asia/Shanghai
tags: [Observability, Tracing, Audit, Replay, Agent-SLO, TypeScript]
code_status: "Node.js 24.24.0 / TypeScript 5.9.3：类型检查、19/19 离线测试、Demo 通过；合成样例，不连接生产服务。"
---

# 第 14 期｜Agent Observability：执行追踪、因果关系、审计与可重放调试

第三阶段 · 编排与治理

建议阅读 20–25 分钟，实践 45–60 分钟。

## 0. 本期定位和学习目标

前面十二期建立了 Runtime、上下文、知识检索、模型网关和规划器，第十三期确立工具执行权限与数据流边界。现在我们把这些组件产生的事实连接起来。生产 Agent 的故障不一定表现为异常：模型返回正常、工具请求返回成功、任务的执行器退出了，用户仍可能拿不到约定结果。反之，观测后端看不到某条 Trace，也不意味着用户没有拿到结果。

本期的主旨是：**遥测是诊断证据，不是业务真相；可靠的 Agent 需要以可验证的执行事实为基础，使用遥测解释历史，而不是让遥测决定历史。**

学习之后应能回答：

1. 如何区分 Run、Attempt、Step、Span、Event 与 Audit Record？为何不让一个 ID 代表所有层级？
2. 多次恢复、并行分支、重规划、异步工具如何建立因果关系，避免凭时间戳猜测先后？
3. 如何为模型、检索、工具、权限和终态设计最小但足够的可观测字段？如何避免日志泄漏？
4. 如何在真实副作用不可重复时实现可重放调试？怎样区分用户结果、工具可用性与模型质量指标？
5. 如何验收一个 Agent 的 Observability，而不是仅确认能打开一张 Trace 瀑布图？

---

## 1. 先定义成功：执行完成不等于用户交付

以一个虚构的定时课程生成 Agent 为例。每期的合同是产生完整 Markdown、经过验证的源码包，并将两份文件在约定目录可用地归档，同时同步代码仓库和索引，最后返回准确链接。这个场景不是某个产品的生产日志复现，而是本期实验模型。

| 观察 | 能证明什么 | 不能证明什么 | 正确处理 |
|---|---|---|---|
| 写作器 Span 为 OK，只有预习摘要 | 某程序执行路径结束 | 完整课程存在、已发布 | 恢复同一期，补缺项 |
| Markdown、ZIP、测试和仓库均正确，Space 仍指向错误 ZIP | 文件生成与部分归档完成 | 索引正确、用户能够获取 | 只修复索引并回读 |
| 三端都匹配，但没有发送回执 | 约定内容可用 | 链接已发给用户 | 查询发送记录，必要时补发 |
| 已有匹配的发送回执，Trace 导出失败 | 发送服务接受了对应交付 | 客户是否实际阅读、理解 | 不因 Trace 缺失重新发布 |

这四行分别属于不同事实。系统体检要依靠完整证据集；“绿灯”不意味着证据齐备。“完成”至少有三个含义：执行器退出、可验证产物按合同持久存在、交付消息被通信服务接受。真正面向用户的结果还取决于 access、链接可读性和语义质量，不能在缺少证据时推断读者已使用。

传统微服务也存在这个问题，但 Agent 的目标是动态分解、模型决定的路径具有多样性、工具可能跨系统产生效果，完成条件比单一 HTTP 状态码更复杂。观测系统需要把**目标、行动、因果与可核验结果**连接起来。

## 2. 四类记录分别解决什么问题？

| 层 | 主责 | 数据特性 | 关键限制 |
|---|---|---|---|
| Runtime Event Store | 恢复、状态投影、重试 | 追加式业务事件；事务与唯一事件 ID | 未发生的事实不应补写为成功 |
| Audit Ledger | 权限、审批、敏感操作追责 | 受控、可复查、特定留存；拒绝和成功都记 | 不应被性能采样绕过 |
| Traces / Logs / Metrics | 诊断、延迟、成本、统计、告警 | 允许采样、聚合、丢弃；不同保留周期 | 不作为业务状态的唯一数据源 |
| Evidence / Evaluation Store | 答复依据与质量评估 | 版本化样本、评估结果、事实引用 | 不把模型自述当作事实；缺样本需标未知 |

日志是某个组件的离散记录，Trace 描述一次执行的时间路径和操作之间的关系，Metrics 汇总跨运行的统计量。一个结构化日志可以关联 Span，但没有必要把 Span 中每个内部事件转成业务事件，也没有必要把全部业务事件发送给观测后端。

例如 Week 13 的授权决策需要记录 policy revision、申请范围、允许/拒绝、权限来源与审批标识。即使被拒绝的请求没有任何模型调用 Span，也必须有可靠的权限决策事实。反过来，模型网关可以产生很多内部重试 Span，不应每次把它们伪装成新的业务 Run。

```mermaid
flowchart LR
 U[User Goal / Contract] --> R[Runtime]
 R --> P[Planner]
 R --> M[Model Gateway]
 R --> T[Tool Gateway]
 R --> E[(Durable Events)]
 T --> A[(Restricted Audit)]
 P --> O[Telemetry SDK]
 M --> O
 T --> O
 R --> O
 O --> C[Collector / sampling / redaction]
 C --> V[Trace, metrics, logs]
 E --> Q[State projection / reconciler]
 A --> Q
 Q --> S[Evidence readback]
 S --> D[Delivery receipt]
 S --> X[Quality evaluation]
 V -. diagnosis only .-> Q
```

虚线不是控制依赖：可以用观测数据发现问题并触发对账，但最终状态必须由实际持久记录与可信目的地的读取决定。如果把 Collector 的 200 响应作为业务提交确认，就在故障场景中形成耦合：导出失败可能错误回滚已经成功的操作，导出成功也可能提前宣布成功。

生产中，事实日志的持久写入可以和业务数据或 Outbox 同事务完成；外部服务写入无法纳入本地事务时，用外部幂等键、响应回执与主动查询续接。Audit 还有独立权限和留存要求，不能简单复制所有请求体到 Event Store。

---

## 3. 关联标识：一次任务为什么可能跨多条 Trace？

### 3.1 业务身份和观测身份

| 字段 | 含义 | 生命周期 / 基数 |
|---|---|---|
| tenantRef / actorRef | 已认证租户与主体的受控引用 | 高基数，限制访问，不作指标 label |
| runId | 用户目标对应的逻辑任务 | 可跨进程、暂停、恢复、多个 Trace |
| attemptId | 某次执行尝试 | 每次恢复或明确重试产生新值 |
| planRevision | 规划版本 | 计划变动时递增或采用不可变版本引用 |
| stepId | 逻辑步骤 | 稳定引用，步骤重试不改逻辑 ID |
| operationId | 业务动作及其幂等边界 | 与语义绑定，跨尝试复用 |
| eventId / seq | 唯一事实与单聚合顺序 | 用于幂等追加、重放与追账 |
| traceId / spanId | 观测系统定位某次时间操作 | 可跨服务传播；不是身份授权 |
| parentSpanId / links | 单一直接父操作及附加因果关联 | 多原因、跨 Trace 使用 links |
| artifactVersion / evidenceId | 被读取、验证或交付的对象版本 | 不把文件名、标题当作对象身份 |

OpenTelemetry 的 Trace 数据模型明确区分单父子关系和 Links；同一条 Trace 的子 Span 具有同一个 Trace ID，Link 可指向另一条 Trace。[1] 这让跨恢复、批处理和 fan-in 的建模具有比“所有 Span 都塞到一条超长 Trace”更合理的方案。

假设长任务开始后等待人工审批，24 小时后另一个 Worker 接手。保留 runId，创建新的 attemptId 和实际延迟范围对应的 Trace；在有安全可用的上一 Trace 上下文时用 Span Link 表达恢复关系。对跨进程消息，只传播当前 W3C Trace Context 所需的关联信息；业务消息中另外带 runId、步骤引用、预期版本等受托数据；收到服务边界仍需认证授权，绝不能因为 traceparent 合法便认可身份。OpenTelemetry 的传播和导出本身是两个过程。[2]

### 3.2 并行和重规划

```mermaid
sequenceDiagram
 participant R as Runtime Attempt A
 participant P as Planner rev1
 participant K as Retrieval
 participant M as Model Gateway
 participant T as Tool Gateway
 participant E as Event Store
 R->>P: plan version 1
 par evidence A
  P->>K: query A / step-a
  K-->>P: result A / source version
 and evidence B
  P->>K: query B / step-b
  K-->>P: result B / source version
 end
 P->>M: combined evidence
 M-->>P: proposal
 P->>T: op-1 with permission
 T-->>P: response timeout (unknown)
 P->>E: outcome unknown, checkpoint
 Note over R,E: process may exit
 participant R2 as Runtime Attempt B
 R2->>E: load checkpoint and op-1
 R2->>T: read receipt only
 T-->>R2: existing receipt
 R2->>E: record observed outcome
```

并行检索的父 Span 表示发起者，汇合步骤可以链接到两个具体结果 Span。业务层则必须依赖结果引用与 planRevision，而不依赖 Trace 是否完整。重规划 rev2 不抹掉 rev1；将变更原因、所依据的结果版本、被放弃步骤、未确定的外部效果分别记录。过去计划曾提出某动作不证明动作执行过；重新规划也不能取消已经被第三方接受的外部效应。

### 3.3 时间戳不是全局因果顺序

至少区分：

- occurredAt：来源系统声明事件实际发生的时间；
- observedAt：本系统首次观察该结果的时间；
- recordedAt：事实进入可靠存储的时间；
- seq：当前聚合内的追加顺序，来自事务或并发控制；
- monotonicDuration：同进程计算持续时间使用单调时钟，避免 wall clock 被校准影响。

跨服务的时间可能不同步、事件可能迟到。收到工具回执时间不能证明批准在执行时生效；对账是新增事实而非倒改历史。必要时持久化 causationId / expectedVersion，把依赖关系作为显式约束。例如授权 revocation 在 W1 生效，W2 才看到旧调用完成；根据权限决策与执行记录的实际边界判断，不能根据日志排序自动判定合法。

---

## 4. 观测点到底埋在哪些组件？

只关注 LLM 调用，最终只能看出模型是否响应，无法解释任务为何没有完成。按 Run 边界、决策边界、外部交互边界和验证边界布点更有效。

| 组件 | 追踪属性（受控类型） | 业务事实 | 诊断问题 |
|---|---|---|---|
| Admission / Router | route、queue wait、tenant tier、reason code | accepted/rejected、deadline、route rule revision | 请求是否入队，队列里多久 |
| Planner | planRevision、step count、replan reason | plan accepted/superseded、dependency | 为什么绕到人工流程 |
| Retrieval / Context | retrieval mode、candidate count、selected count、latency、source revision refs | evidence version、ACL check status、context manifest | 召回缺失还是 rerank 丢失 |
| Model Gateway | provider alias、model version、input/output/cache token count、retry、status | model invocation identity、成本结算、结构化输出验证 | 模型超时/限流或结构不合规 |
| Tool Gateway | allowlisted tool class、attempt、timeout class、receipt state | proposal validated、authorization、dispatch、receipt、unknown | 权限拒绝、外部结果未知、重复执行 |
| Evaluation / Acceptance | evaluation version、reason class、verdict | acceptance result、evidence IDs、actual artifact readback | 业务目标是否达成，何处失败 |
| Delivery / Handoff | channel class、retry count、response class | destination receipt、message or artifact ID | 链接是否被发出，谁接受交接 |

不是所有属性都应该进入所有信号。同一个 runId 可以留在访问隔离的 Trace 或日志中，但绝不作为通用 Prometheus label；同一个客户的原文、工具参数、完整用户提示不应默认出现在任何观测平台。span 名称使用稳定操作类别，如 tool.execute / retrieval.search，不能把任意查询和用户正文拼到名字里。

对于失败，区分 transport outcome、operation outcome 和 goal outcome。HTTP 200 可能包着业务拒绝，工具完成也不一定匹配用户目标，合规拒绝不是系统故障。不要直接把所有拒绝算成错误 Span。对 Span status 使用 SDK 的通行语义；在自定义属性中记录有界 outcome/reason，状态语义不要随供应商切换。模型自述“很有信心”不是系统可验证的判断依据。

### 4.1 决策记录，不记录隐藏推理

可观测性应该回答“依据什么可核实的信号，系统选择了动作 X？”而非无限量保存模型内部思考。有效的记录是：

```json
{
  "runId": "run-14",
  "attemptId": "a-2",
  "planRevision": "p-3",
  "stepId": "verify-artifact",
  "route": "reconcile_existing",
  "reasonCode": "SPACE_LINK_MISMATCH",
  "policyRevision": "release-policy-2",
  "evidenceRefs": ["library-readback-18","space-readback-19"],
  "alternatives": ["regenerate","repair_index_only"],
  "decisionSource": "deterministic_rule",
  "selected": "repair_index_only"
}
```

该结构由信任边界内控制器生成，reasonCode 使用固定枚举，evidenceRefs 指向受限存储。这不是模型内部 token 推理。模型给出的解释可以成为一条“模型报告的理由”，需要单独标来源，不能反过来覆盖真实权限判断。版本化规则与结构化动作使调试可比较，并避免存储不可用或敏感的思维文本。

### 4.2 观测的信任边界与隐私

Trace Context、工具参数、外部错误体都可能来自非可信系统。采集前应做允许字段投影，确保值也受限（例如枚举、生成的 opaque ID、大小边界）。即便字段名是 allowlist，原始日志中的 exception.message 仍可能含订单信息、请求凭据、模型 prompt。OpenTelemetry 的敏感数据指南强调：采集系统不能替你判断业务上下文中哪些数据敏感，且低熵标识的简单哈希不保证匿名。[4]

建议建立三层防护：

1. 埋点层默认不采语义原文，只采最小引用、计数与版本；限制错误信息长度和类别。
2. Collector / exporter 做第二次过滤、路由、访问限制和限流。明确 exporter 的网络目的地，测试默认 instrumentation 的行为，禁止通过 baggage 传播敏感身份或业务文本。
3. 存储层按照租户、角色和目的区分查询权限与留存。审计记录与调试样本不共用开放日志索引。需要读取原文仅在明确授权的受控数据通道内，记录事件目的及访问事实。

调试数据是一个新的数据资产，不能认为它只是副产物。对删改、撤权、保留期限、原始证据和聚合指标之间的关系，应有明文治理规则，不能一边删除 Memory，一边永久存有完整 prompt 的 Trace。

---

## 5. 采样、丢失和关联：如何知道自己看到了多少？

一个 Span 被观察到之前，可能经历以下链路：

```mermaid
flowchart TD
 A[operation] --> B[SDK span start]
 B --> H{Head sampling / record?}
 H -->|no| N[No recorded span]
 H -->|yes| Q[bounded processor queue]
 Q --> X[export batch]
 X --> C[Collector]
 C --> T{optional tail sampling}
 T -->|keep| S[trace backend]
 T -->|drop| D[dropped trace]
 Q -. overflow .-> L[metric: dropped]
 X -. failure .-> L
 C -. restart / incomplete trace .-> L
```

Head sampling 在执行初期做决定，开销低，但无法预知后续失败；Tail sampling 收集更多数据后按全 Trace 的表现决策，可以提升错误样本覆盖率，但需要保留有界时间的状态、处理迟到 Span 和跨 Collector 的路由，同样会丢失。采样标志本身不保证 Export 成功。[1][3]

典型策略：

- 普通成功 Run 低比例采样，按 route/provider/env 层级观察成本；错误、未知外部结果、权限决策异常、慢 Run 提高观测覆盖。
- 审计和业务事件不参与 Trace 的概率采样。它们应按业务留存策略可靠写入，必要时对敏感字段仅保留引用。不可接受损失的事件不能放在无界异步队列里“以后再发送”。
- 监控观测系统本身：采样率、丢弃计数、队列占用、export 失败率、延迟与已知版本缺失；告警平台故障不要递归地产生更多遥测。
- 关联查询时显示“未知”或“部分 Trace”。不得将无匹配 Span 等同于未调用工具。由 Event Store/外部回执确认事实。

假设成功 Run 采样率 1%，失败 Run 采样 100%，直接按 Trace 存量算失败率会产生严重偏差。真实 1,000 Runs 中 20 失败、980 成功，采样预计保留 20 失败和约 10 成功。看 Trace 样本失败率接近 2/3，并不能推出线上失败率 67%。对实际目标的成功率从全量的低成本业务计数或明确抽样权重得到，Trace 用于诊断而非分母。

### 5.1 关键路径和延迟归因

若两路检索并行分别耗时 180 ms 与 400 ms，汇合后模型生成 900 ms，工具执行 500 ms，提交 80 ms。在无其他开销的假设下 wall time 约 1,880 ms，不是 2,060 ms。串行路径相加，平行段取必要分支的最长路径，再加实际排队、调度、传输、重试和屏障时间。

不要对所有 Span 的 duration 相加求 Run latency。父 Span 已包含子 Span；并行执行也重叠。关键路径分析需要真实依赖，不能单凭纵向排序推理，特别是异步任务跨 Trace 或有不完整 Span 时。不完整状态应显式输出 confidence/unknown，不杜撰缺失阶段的时间。对长任务区分 active time、waiting time、wall-clock time 与 deadline remaining。

---

## 6. 可重放调试不是重新执行老任务

| 模式 | 输入 | 允许的效果 | 验证目标 |
|---|---|---|---|
| 事实回放 | 已提交的有序事件 + 固定投影器版本 | 无外部效果 | 重建状态和失败原因 |
| 确定性 Fixture | 已记录的模型/工具合成返回、固定时钟和配置 | 本地模拟 | 复现边界判断或回归 |
| 反事实比较 | 同一输入、不同路由/规则版本或 FakeModel | 隔离环境，不真实写入 | 比较两种决策 |
| 恢复 / 补偿 | 当前状态和授权、已知回执与缺口 | 有明确当前权限和复用幂等键时才允许外部操作 | 修复实际用户结果 |
| 再跑真实模型 | 当前模型、版本和输入 | 仅在获准的隔离条件下执行 | 观察新系统行为，不证明历史重现 |

不可把 replay 同 resume 混用。第 04 期讲恢复时的 checkpoint，第 05 期讲工具幂等；本期强调在不改变真实状态的前提下解释发生过什么。若用历史凭据直接调用工具，可能重复发送、重复提交、重新泄露已撤权数据；重放历史批准不意味着现在还批准。真实恢复需要新鲜权限与当前回执核对。

### 6.1 记录可重放的最小事实

对状态投影依赖的事件持久化 schema version、sequence、causation、idempotency key、对象版本。不要只保存最后状态，因为发现何时变差需要历史证据，也不要保存整个程序堆栈或随意 dump 模型上下文。版本演进时，明确：

- 向后兼容的新增字段，旧投影器仍可读取；
- 对语义有变化的版本用显式转换（保留原事件，派生新投影）；
- 使用固定已知 fixture 断言旧数据迁移后状态；
- 不可逆删除的数据只保留允许保留的证据引用和原因。无法重放的步骤标记原因，不凭当前库猜原先输入。

举例：在内存教学实现中，一组事实按单写者追加顺序重放。检查通过与产物回读各自独立，释放资格由当前证据版本推导。只有匹配版本的回执才表示已交付。代码不调用真实工具和通信接口：

```ts
const journal = new Journal(manifest);
for (const fact of trustedRecordedFacts) journal.append(fact);
const result = journal.status();
const reconstructed = Journal.replay(manifest, journal.snapshot());
assert.deepEqual(reconstructed.status(), result);
```

完整实现见 [实践源码](../projects/week-14/src/observability.ts)。Replay 接收的是可信记录，不是模型生成的任意事件。当传入事件的 issue、revision 不吻合或同一事件 ID 内容冲突时拒绝。实际生产实现应采用稳定规范化序列化、校验 Schema、事务性唯一键及消费幂等，样例的 JSON.stringify 不属于安全签名或跨系统 canonicalization 方案。

### 6.2 用版本绑定避免错确认

对每一期的文件建立 immutable manifest：markdown digest / ZIP digest / 项目树或对应 commit / 目标链接映射。先生成并验证真实字节，再核对各目标实际内容。有些系统只存索引，因此该处应核对链接目标实际对应的文件，而非声称它保存了 ZIP 字节。仓库只存讲义与源码时，以映射后的讲义字节和项目文件树进行比较。

```mermaid
stateDiagram-v2
 [*] --> Incomplete
 Incomplete --> ReadyToSend: all checks and readbacks match
 ReadyToSend --> Delivered: matching delivery receipt
 ReadyToSend --> Incomplete: new mismatched evidence
 Delivered --> Incomplete: artifact changed or mismatch found
 Delivered --> ReadyToSend: evidence revision changed, reconcile receipt
 ReadyToSend --> ReadyToSend: send outcome unknown, read receipt
```

上述图是证据视图，不是通信状态机。实际发送还应有 outbox item / delivery fingerprint。若服务端在接受后超时，不要因为 receipt 尚未落库就直接发送第二封。先根据相同 message intent/idempotency key 读回；无法确认时标记 unknown 并人工处理或安全降级。重新核验完全相同的内容也不必再发一次，应该确认旧发送是否仍适用。

样例的 basis 是证据追加版本，故意保守：新证据会改变 basis，旧回执需要对账，而非自动失效已发消息。这一边界尤其重要；在实际系统中证据的版本与发送幂等键是不同概念。

---

## 7. 如何设计有工程意义的 Agent SLI / SLO？

模型调用成功率、首 token 延迟、输出 token、工具 5xx 率是**组件指标**。Agent 的用户目标需要单独定义。

| SLI | 分子 / 分母 | 防止误读 |
|---|---|---|
| 约定交付及时率 | 截止时间内完整交付且有可核验结果的 eligible Runs / 达到观察截止时间的 eligible Runs | 排除尚未到 deadline 的任务；拒绝和取消按预定义规则分类 |
| 工具结果未知率 | outcome unknown 的外部写尝试 / eligible 外部写尝试 | 同一 op 多次 retry 与 distinct op 分开报 |
| 证据合规率 | 被接受答复中正确来源且现时授权的可核验声明 / 待核验声明 | 缺失事实不能被成功拒绝样本掩盖 |
| 单次成功成本 | 已归因的模型、检索、工具、重试总成本 / 完整成功的 Run 数 | 明确窗口、不把失败耗费从分子删掉 |
| 人工接管率 | 有效接管的 Runs / eligible Runs | 计划内人工批准与非预期升级分开 |
| 端到端尾延迟 | eligible Run 完成时间的分位数（或截止时间达标比例） | 报告超时、仍在运行的截尾样本，不只看成功子集 |

Google SRE Workbook 建议从用户体验出发选择 SLI 定义与实施方式，观测位置不同会得到不同覆盖。[5] 例如系统接受 1,000 个应完成任务，980 个准时且完整，10 个仅有预习稿，10 个因输出无法回读失败。若只使用执行器的 1,000 个 normal exit，就无法识别缺口。实际及时交付 SLI 98%；如 SLO 99%，同一窗口最多允许 10 个坏事件，消耗 20 个，约为预算的两倍。在这个合成数字中，不能把 20 个未达标全部归因为模型，需查看分类和证据回读。

对于一部分异步审批可延长 deadline 的产品，是否暂停计时必须由预先约定的服务合同确定。不能让系统在失败后自行暂停计时提高成功率。需要区分 SLA（对外承诺）、SLO（内部目标）和 SLI（实际测量），而不是宣布每项组件都要达到 99.99%。

### 7.1 指标与告警

一个实用仪表盘应从总体用户目标出发：

- 顶行：合格 Run 数、完整达标比例、缺证比例、p95 wall-time、每成功 Run 成本。
- 中行：按 route 与原因码拆解失败，queue wait、model latency、tool unknown、artifact mismatch、reconciliation backlog。
- 底行：Trace/Ledger lag、export dropped、采样率与版本；正常情况下观测系统和任务功能可以独立退化。
- Drill-down：通过 runId / attemptId 在受限环境定位事实、trace/span 及证据版本。对高基数 ID 使用日志查询或 exemplars，不放到 metrics label。

告警依据影响和处置动作设计。例如“最近 20 分钟连续积压未知外部写效果”应有独立值班策略，比“某个模型 Span 报错”更值得触发升级。SLO burn rate 需要明确窗口和样本量；小流量任务不能按单次模型调用的错误率简单估算整体预算。同类报警聚合，但仍要保留独立操作数，避免重复通知遮蔽真正待对账的行为。

---

## 8. 实践：构建 Agent Observability Evidence Lab

### 8.1 目标与代码结构

用合成定时课程任务模拟三端产物核对。课程包不调用真实模型或第三方服务；我们关注的是正确的日志边界、回放和验收逻辑。生产接入 OpenTelemetry 时，可将这个精简 Span 结构换成 SDK instrumentation；日志依然完全独立，不能因为 exporter 拒绝就抛弃事实。

```text
week-14/
  README.md
  package.json
  package-lock.json
  tsconfig.json
  src/
    observability.ts
    demo.ts
  test/
    observability.test.ts
```

```sh
cd projects/week-14      # 若使用下载 ZIP，进入解压的 week-14/
npm ci
npm run typecheck
npm test
npm run demo
```

Node.js >=22.18（实测 24.24.0），TypeScript 5.9.3，Node 内建 test runner 和类型擦除，tsconfig 启用 strict、noUncheckedIndexedAccess，目标 ES2023。测试与 Demo 为完全离线合成数据，无模型 API、真实 GitHub、文件库和发送。依赖仅用于开发类型检查。本次复用同环境之前已安装的锁定工具链，不宣称实测在线 npm ci。

### 8.2 关键实现与行为

```ts
type Result = {
  state: "incomplete" | "ready-to-send" | "delivered";
  missing: string[];
  basis: number;
};
```

checkFacts 固定 typecheck/test/demo 三个 check；readback 固定 Library/GitHub/Space 三类目标。这个教学模型将每个目标的正确映射简化为合成 md 和 zip 标识：GitHub 对应项目树、Space 对应链接目标。实际适配器要产生真实 digest、提交 SHA、文件身份与读取时间；三个回读的匹配证据不能由模型伪造。只有匹配同一 manifest revision 的事实可以加入日志。

```ts
const j = new Journal(manifest);
for (const f of checkFacts()) j.append(f);
for (const d of destinations) {
  j.append(readback(d, "a1", d === "space" ? "zip-wrong" : manifest.zip));
}
assert.deepEqual(j.status().missing, ["readback:space"]);
j.append(readback("space", "a2"));
assert.equal(j.status().state, "ready-to-send");
j.append(sent(j, "a2")); // 合成回执，完全不发送消息
assert.equal(j.status().state, "delivered");
```

Demo 的真实输出摘要：

| 步骤 | 状态 | 证据版本 / 缺口 |
|---|---|---|
| 写作器 Span OK，但只有摘要 | incomplete | 0；3 项验证和 3 项回读未满足 |
| 其它项齐全，Space ZIP 错误 | incomplete | 6；仅 readback:space |
| 修复 Space 的模拟回读 | ready-to-send | 7；仍缺发送回执 |
| 合成回执匹配 basis | delivered | 7 |
| Trace 全丢弃，再回放事实 | delivered | 7；观测记录 0 条不撤销交付 |

Source 中 LossyTelemetry 的 record 方法对允许字段显式投影（不保存附加 rawPrompt/API key），而不是 spread 整个传入对象。额外字段被丢弃只是第一层保护：类型声明和字段白名单都不能验证运行时的值可信；生产中应验证来源、枚举、标识生成、长度和敏感数据处理。

### 8.3 19 项离线测试（实际运行）

1. OK runner Span 不构成交付；2. 所有事实但无回执只是 ready；3. 回执后 delivered；4. Trace 丢失不撤销已验证事实；5. 错误 ZIP 只需修索引；6. 后来观察的失败不能被旧回执遮盖；7. 测试失败阻止交付；8. 无验证拒收回执；9. 过期 basis 拒绝；10. 空回执拒绝；11–12. 错版本/错期号拒绝；13. 完全一致的事件重复追加幂等；14. 冲突事件拒绝；15. 纯回放重建相同结果；16. snapshot 外部变更不修改日志；17. 丢弃额外敏感字段；18. 跨尝试 Span Link 关联；19. 负时长无效。

实测 `npm run typecheck`、`npm test`（19/19）、`npm run demo` 均成功。验证范围限制：单写者内存数据、合成版本 ID、固定回执与模拟观测数据，无真实 OTel SDK、Collector、Trace 存储、模型、工具、外部业务服务、持久化与授权系统、分布式并发和 CI；不证明生产就绪。

### 8.4 动手练习（45–60 分钟）

| 时间 | 作业 | 验收 |
|---|---|---|
| 10 min | 跑 Demo 和测试，画出四类记录与不同身份 | 用自己的话解释为何 Trace OK 不等于交付 |
| 15 min | 修改模拟快照，使 GitHub 项目的 manifest revision 错误 | 此 Run 拒绝错版本，旧事实不能替代，正确读取后仅补该目标 |
| 10 min | 注入 exporter 丢失、串联两个 attempt 的 span link | 回放仍同样；观测缺失明确为 unknown |
| 10 min | 模拟第三方已发送但本地 receipt 未提交 | 设计 send intent ID 和对账步骤；禁止直接重复发送，不需要真实 API |
| 10 min | 加入一条有界错误 reason；尝试传入敏感内容 | 单元测试证实拒绝或丢弃，不采集全文 |

进阶：为 Journal 使用本地 SQLite/Postgres 的事务和事件唯一键，模拟两个 worker 竞争同一 run/revision；建立业务结果与观测队列分离的失败注入。另起分支验证，不把本期 offline 样例中的单进程行为当成已获得分布式一致性。不要用实际邮箱、订单或生产工具作为测试数据。

---

## 9. 工程中的故障模式与处置手册

| 症状 | 首先核对 | 不要做 |
|---|---|---|
| Run 显示 OK，用户说结果缺失 | 具体交付合同、真实产物版本、目的地、回执 | 只截图成功 Trace 或盲目重跑 |
| 大量 span 消失 | 各组件事实、export dropped、采样策略、Collector 重启 | 将缺 Span 解释为未执行 |
| 同一逻辑任务出现多个 Trace | runId 与 attemptId、checkpoint、link | 把它们误判为多次独立用户任务 |
| Token 成本忽高忽低 | provider 实际结算、cache 计数、路由、重试次数 | 从模型预计 token 推算真实费用 |
| 权限拒绝异常集中 | policy 版本、身份、资源与审批范围 | 为减少报警放宽权限 |
| Replay 发生真实副作用 | 立即切断实际外部适配器，核对回执 | 再跑一遍“看看能否恢复” |
| 未知外部写入积压 | 按 operationId 查真实回执与有效授权 | 把 unknown 当作失败或成功并批量重试 |

在事件调查中按以下次序工作：先确定目标与身份（哪个用户、哪个 run、哪个时间窗），再核对事实（已经提交、未知、缺失），定位最早证据偏离的阶段；Trace 用于比较相邻尝试、等待时间和依赖，不替代可信状态；最后选择最小修复范围并记录新证据。写入后的回读和读者是否成功获取是不同事实。

修复成功不是监控所有组件恢复绿灯，而是原目标的结果与授权边界恢复。如果修复需要修改既有文件，记录 base revision、期望内容和远程 head，防止覆盖并行修改。如果只需要目录链接，勿重新生成正文及源码。修复产生的新 attempt 应保留原 Run，而不是制造一个新的“成功任务”来掩盖失败。这样才具有用户目标层的连续性。

架构建议按系统成熟度分阶段：

- 最小应用：定义用户目标与持久终态，统一 IDs 和失败原因，工具网关审计与幂等。
- 多 Worker ：事务事件、Outbox、恢复 Attempt、关联 Trace，保留外部 receipt 以及调度时延。
- 多租户生产：分类采集、不同留存和权限、跨租户隔离验证、SLO/成本分层、监控自身故障。
- 大规模调试：可重放证据、隔离 fixture、评测版本对比、跨配置回归。先证明最重要的诊断能完成，再追求更细粒度埋点。

---

## 10. 思考题

1. 若一个 Agent 有三个并行检索分支，最终仅使用其中一条。应该把汇合阶段的哪些依赖记为业务证据？Trace Links 与证据引用有哪些不同？
2. 在已知 1% 成功采样和 100% 错误采样时，能否直接从 Trace 算出失败率？有哪些全量低成本替代数据？
3. 原模型输出已删除，但有当期选择的证据 ID 和 planRevision。哪些行为仍能确定性回放？哪些只能标为无法复现？
4. 某次工具调用超时，后来观测系统显示 Span error，但外部系统确认成功。恢复时应怎样处置，如何保持审计和历史事实？
5. 如果交付链接被修复后需要确认原发送回执是否有效，如何让业务状态、发送幂等和新的读取证据独立演进？

## 11. 与上下期联系

第 13 期将授权、审批和实际操作限定在可信执行层；本期把执行事实、诊断信号、审计记录和最终验收分层。第 15 期 Evals 将把可重放数据和版本化证据转为评测样本，讨论工具质量、对抗测试、离线回归与线上评估。Observability 回答“发生了什么、在哪一步偏离”，Evals 回答“在受控样本中应该发生什么，质量是否变差”。两者应使用一致的标识、版本与权限边界，但不能把诊断样本的抽样分布直接当作整体评价数据。

## 参考资料

以下一手资料于 2026-12-29 在线打开核对；本期方案为教学设计，不宣称与某个厂商生产实现等价。

[1] OpenTelemetry, [Traces Data Model](https://opentelemetry.io/docs/specs/otel/trace/data-model/) — Trace/Span、父子关系、Links、采样标志与传播/导出区别。

[2] OpenTelemetry, [Context Propagation](https://opentelemetry.io/docs/concepts/context-propagation/) — 跨服务传播与日志关联。

[3] OpenTelemetry, [Tracing SDK Specification](https://opentelemetry.io/docs/specs/otel/trace/sdk/) — SDK sampling、recording 与 span processors 等机制。

[4] OpenTelemetry, [Handling Sensitive Data](https://opentelemetry.io/docs/security/handling-sensitive-data/) — 敏感数据最小化、采集者责任与哈希限制。

[5] Google, [The Site Reliability Workbook: Implementing SLOs](https://sre.google/workbook/implementing-slos/) — SLI 规范、测量位置与用户体验目标。

## 系列导航

- [第 13 期 Agent Security](agent-engineering-week-13-2026-12-25.md)
- [第 14 期配套工程](../projects/week-14/README.md)
- [课程总目录](../README.md)
- 下期：第 15 期 Evals（规划中）。
