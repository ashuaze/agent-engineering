# 第 11 期｜Planning & Routing：智能体的决策边界与执行编排

第三阶段：编排与治理 · 2026 年 12 月 18 日

前一讲解决“拿到什么证据、怎样排序”；这一讲解决“拿到证据后走哪条路、谁有权决定下一步”。第 5 期的 Tool Gateway 仍是动作边界，第 4 期的暂停恢复仍是执行语义：Planner 不接管两者。

**四个问题**：为什么意图正确仍会路由错误？怎样验证模型提出的计划？回执未知时能否换计划重做？怎样证明动态规划比固定流程多创造了价值？

贯穿案例：企业 IT 工单 CASE-317。查状态走固定只读路径；遇到政策例外，模型可以提出“读取工单、核对政策、送人工复核”的计划；工单身份不清就先澄清。送复核是模拟写入，不意味着批准例外。

## 1. Planning 的本质：分配系统决策权

Agent 架构中一个容易被忽略的问题是：模型不仅参与内容生成，也开始参与传统软件中由程序员预先定义的控制流决策。

传统软件在设计时确定控制流，运行时根据数据选择分支；Agent 系统则允许模型在运行时生成部分控制流。

这意味着 Planning 的引入不仅改变了任务执行方式，也改变了系统的正确性保证方式。

**传统 Workflow**

设计时确定路径空间，运行时选择路径。

**Agentic Workflow**

运行时生成路径，并根据环境反馈调整。

因此，生产级 Agent 的关键设计原则是：

**允许模型动态生成控制流，但不允许模型动态定义系统的安全规则。**

模型可以提出下一步做什么，却不能自行决定是否拥有权限、是否可以跳过审批、是否可以扩大预算。

## 2. 从 Intent 到 Execution 的决策链

```mermaid
flowchart TD
    A[User Request] --> B[Intent Analysis]
    B --> C[Task Specification]
    C --> D[Capability Resolution]
    D --> E[Routing Policy]
    E --> F{Execution Mode}
    F --> G[Fixed Workflow]
    F --> H[Dynamic DAG]
    F --> I[Adaptive Agent Loop]
    G --> J[Policy Validation]
    H --> J
    I --> J
    J --> K[Runtime Execution]
    K --> L[Outcome Evaluation]
    L --> M{Goal Satisfied}
    M -->|Yes| N[Complete]
    M -->|No| O[Bounded Replanning]
    O --> J
```

这些模块需要保持清晰的职责边界。

| 模块 | 核心职责 | 不应该承担 |
|--------|--------|--------|
| Intent Analyzer | 理解用户目标 | 最终权限裁决 |
| Task Specification | 结构化目标与约束 | 直接执行工具 |
| Router | 选择执行策略 | 绕过业务规则 |
| Planner | 生成任务及依赖 | 自行授予权限 |
| Policy Engine | 校验与授权 | 自由生成业务目标 |
| Runtime | 受控执行与恢复 | 隐式修改计划 |
| Evaluator | 判断任务完成程度 | 无限触发重规划 |

尤其需要避免将这些职责全部塞进一个 System Prompt，再依赖模型自行遵守。

## 3. 如何选择 Agent 的自主性？

自主性应该按任务类型分配，而不是作为整个产品的统一配置。

| 任务场景 | 推荐执行模式 |
|--------|--------|
| 查询订单状态 | 确定性 Workflow |
| 客服问题分流 | LLM Routing |
| 企业知识库问答 | 固定检索流程 + 模型生成 |
| 跨系统故障诊断 | Dynamic Planning |
| 开放式技术研究 | Adaptive Agent Loop |
| 大规模代码库分析 | 有界的多 Agent 编排 |

Anthropic 的经典工程文章将固定代码路径与模型动态控制路径区分开来，并强调从简单、可组合的模式开始。OpenAI Agents SDK 的编排指南也支持代码编排与模型编排的混合使用。

可以通过一个简化的工程决策模型理解自主性的价值：

\[
V(a)=Q(a)-\lambda C(a)-\mu L(a)-\nu R(a)
\]

其中：

- \(Q\)：任务完成质量；
- \(C\)：执行成本；
- \(L\)：执行延迟；
- \(R\)：失败及副作用风险；
- \(a\)：选择的自主性级别。

这不是标准化的行业公式，而是一种用于架构决策的分析模型。只有新增自主性带来的质量收益足以抵消额外成本和风险，才值得增加系统复杂度。

## 4. Plan 不是文本，而是可验证的中间表示

可以借鉴编译器的设计思想，将模型生成的 Plan 看作一种 Intermediate Representation（IR）。

这种设计使 Planner 与 Executor 解耦。模型升级、Prompt 调整甚至更换 Planner 实现，都不必直接改变底层执行语义。

计划的数据模型可以包含：

```typescript
interface Plan {
  runId: string;
  revision: number;
  goal: string;
  steps: PlanStep[];
}

interface PlanStep {
  id: string;
  capability: string;
  dependsOn: string[];
  input: unknown;
  expectedOutput: string;
}

interface Capability {
  name: string;
  effect: "read" | "write";
  requiredPermission: string;
  requiresApproval: boolean;
}
```

注意，`Capability` 必须来自可信的服务端注册表，而不是模型生成的计划。

Plan 中即使出现 `requiresApproval: false`，也不应改变服务端对该操作的审批要求。

## 5. 计划验证：建立执行之前的正确性门禁

计划验证至少分为三个层次。

| 验证层 | 检查内容 |
|--------|--------|
| Structural Validation | Schema、唯一 ID、参数类型 |
| Semantic Validation | 依赖关系、能力存在性、前置条件 |
| Policy Validation | 权限、审批、预算、租户隔离 |

下面是使用拓扑排序验证计划依赖关系的教学实现：

```typescript
function topologicalSort(steps: PlanStep[]): string[] {
  const graph = new Map<string, string[]>();
  const degree = new Map<string, number>();

  for (const step of steps) {
    if (graph.has(step.id)) {
      throw new Error(`Duplicate step: ${step.id}`);
    }
    graph.set(step.id, []);
    degree.set(step.id, 0);
  }

  for (const step of steps) {
    for (const dep of new Set(step.dependsOn)) {
      if (!graph.has(dep)) {
        throw new Error(`Unknown dependency: ${dep}`);
      }

      graph.get(dep)!.push(step.id);
      degree.set(step.id, degree.get(step.id)! + 1);
    }
  }

  const ready = [...degree]
    .filter(([, count]) => count === 0)
    .map(([id]) => id);

  const ordered: string[] = [];

  for (let i = 0; i < ready.length; i++) {
    const id = ready[i];
    ordered.push(id);

    for (const next of graph.get(id)!) {
      const remaining = degree.get(next)! - 1;
      degree.set(next, remaining);

      if (remaining === 0) ready.push(next);
    }
  }

  if (ordered.length !== steps.length) {
    throw new Error("Cyclic plan");
  }

  return ordered;
}
```

时间复杂度为 \(O(V+E)\)，其中 V 为步骤数，E 为去重后的依赖关系数。

但通过拓扑验证只代表计划不存在循环依赖，并不代表计划正确、可执行或能够完成用户目标。

以上片段用于解释拓扑排序；项目中的完整校验器另有容量限制和业务门禁。

## 6. Replanning 与 Retry 的语义差异

这是动态 Agent Runtime 中非常重要的一组概念。

| 操作 | 计划是否改变 | 业务动作是否改变 |
|--------|--------|--------|
| Retry | 否 | 否 |
| Repair | 可能 | 通常修正参数 |
| Replan | 是 | 可能改变 |
| Resume | 通常否 | 从持久化状态继续 |
| Compensation | 可能 | 新增补偿动作 |

外部副作用结果未知时，优先对账，而不是重新规划并再次执行。

计划版本改变不能导致已经执行过的业务动作失去身份。业务幂等键应绑定逻辑操作，而不是简单绑定 `planRevision + stepIndex`。

否则模型每次生成新计划，都可能产生新的幂等键，从而绕过重复执行保护。

## 7. Durable Execution：如何让动态规划支持恢复？

动态规划与持久化执行并不矛盾，前提是区分两种确定性：

**决策过程可以是不确定的，决策结果的重放必须受到控制。**

建议记录以下事件：

```text
RouteSelected
PlanProposed
PlanValidated
PlanCommitted
StepStarted
ApprovalRequested
ApprovalGranted
StepCompleted
StepOutcomeUnknown
ReplanRequested
PlanRevisionCommitted
RunCompleted
```

恢复时读取已经提交的 Plan 和执行历史，而不是重新调用模型生成一份可能不同的计划。

Temporal 的 Workflow Definition 文档也强调，工作流重放需要确定性；外部 API、数据库访问及模型调用等非确定性操作应放入 Activities。

这与第 03、04 期的 Runtime 状态机和 Checkpoint 设计形成直接联系。

## 8. 多 Agent 编排：真正的问题是任务所有权

多 Agent 架构不只是多个模型实例之间传递消息，还涉及任务所有权和控制权的分配。

**Manager Pattern**

Manager 保留任务所有权，Worker 返回局部结果。

**Handoff Pattern**

控制权移交给 Specialist，由其负责后续任务。

OpenAI Agents SDK 当前文档明确区分了 Agents as Tools 与 Handoffs 两种模式。Handoff 不意味着任务结束后一定自动返回原 Agent；需要确定返回路径时，可以由代码控制编排。

无论采用哪一种模式，委派都不应该自动扩大权限。子 Agent 的有效权限应受父级授权范围、任务范围及自身能力限制共同约束。

## 9. 如何评估 Router 和 Planner？

不应该仅以最终回答质量衡量编排系统。

| 指标 | 衡量目标 |
|--------|--------|
| Route Accuracy | 是否选择正确执行路径 |
| Abstention Quality | 不确定时是否合理拒绝或澄清 |
| Plan Validity | 计划是否满足结构与业务约束 |
| Goal Completion | 是否真正完成用户目标 |
| Unnecessary Actions | 是否执行无必要的操作 |
| Policy Violations | 是否突破授权与安全边界 |
| Replan Rate | 初始计划的稳定性 |
| Cost per Success | 每个成功任务的平均成本 |

尤其值得建立反事实评测：针对同一批任务分别使用固定 Workflow、LLM Router 和动态 Planner，比较质量、成本和失败模式。

这比单独证明 Agent 能完成某个复杂任务更有工程价值。


### CASE-317：同一次业务操作的两种身份

审批键绑定租户、工单、运行、计划版本、政策版本、证据版本和能力。它回答“人批准的是不是现在看到的动作”。业务操作键绑定租户、工单和送审类型，在这个案例的一工单一次复核约束下跨版本稳定。它回答“这是不是已经发起的那次业务操作”。真实业务允许同工单多次独立复核时，应由服务端分配稳定的复核实例 ID，而非用步骤序号或版本号拼凑。

| 收到的事实 | Planner 提出重做时，系统应该 |
| --- | --- |
| 有已接受回执且依然有读取权限 | 复用原结果；不再提交 |
| 发起过，但回执未知 | 对账；不再提交 |
| 权威对账确认未提交，批准仍匹配 | 允许相同逻辑操作继续 |
| 确认未提交，但计划、政策或证据已更新 | 重新校验、请求当前批准 |
| 权限已撤销 | 拒绝；生产系统的对账由另有权限的后台角色承接 |

新计划可以重做无副作用的取证；不能抹去旧动作已发出的事实。不要把“本地没有记录”解释成“从未发出”。这个夹具通过单进程模拟完整的操作记录，生产侧需先持久化提交意图，并按提供方合同对账。

```mermaid
sequenceDiagram
  participant P as Planner
  participant R as Runtime
  participant G as Tool Gateway
  P->>R: 提出修订 1
  R->>R: 校验依赖和当前审批
  R->>G: 以稳定业务键送审
  G--xR: 回执未知
  P->>R: 提出修订 2
  R->>G: 用原业务键查询
  G-->>R: 已接受
  R->>R: 复用原结果，不重复送审
```

用同一批固定用例，比较固定规则、允许澄清的分类器和受同一门禁约束的动态规划器。分别记录误走写分支、必要动作漏做、需要澄清而未澄清、完成率、成本和延迟。先要求权限与错误副作用回归集无突破，再比质量与成本；不要用加权总分把越权风险抵消。

## 10. 动手实践：离线 Hybrid Orchestration Runtime（45–60 分钟）

项目入口：[实践说明](../projects/week-11/README.md)。使用 Node.js 22.18+，无运行时依赖；TypeScript 和 Node 类型只用于静态检查。Fake Planner 生成计划，服务端能力表决定预算与写入类型，固定路径不消费 Planner 输出。静态依赖只决定先后；执行时要真正完成前置读取，才允许进入送审门禁。

```typescript
const steps = validate(candidate, budget, command.caseId);
for (const step of steps) {
  if (step.cap === "submit_review")
    return gateway.execute(command, currentSnapshot, approval);
  if (!read(step.cap, step.caseId))
    return "read_failed";
}
```

片段省略路由、固定路径和计划版本校验，请以项目的 drive 函数为准。

1. **10 分钟：跑基线。** 运行 npm test 和 npm run demo，分别解释查状态、未知回执和已接受回执。
2. **15 分钟：做反例。** 在合法提交前让政策读取失败。DAG 仍可通过，Gateway 写次数必须为零。再给 Planner 一个不存在的能力，断言校验拒绝。
3. **15 分钟：改计划。** 先模拟丢回执，再换计划版本与审批。预期进入对账；提供方确认已接受时复用原结果，写尝试保持一次。若确认未提交，则只有新批准才能重试。
4. **5–20 分钟：扩评测。** 加入政策撤回与身份不清样本，分别断言决策、写尝试和对账次数，不只检查最终文案。

**本期验证。** Node.js 24.24.0：`npm run typecheck`、21/21 离线测试、`npm run demo` 通过。演示只模拟一次外部写尝试：回执丢失后先对账，确认接受后复用结果。

**验证边界。** 单进程内存夹具不包含持久化、数据库事务、并发 Worker、真实授权服务、模型调用、真实提供方或 CI。审批比较键不是签名凭证；生产需要从受信记录验证批准权限、有效期和撤销，并采用外部提供方支持的幂等及查询语义。固定测试不能推断生产违规率或模型路由准确率。

## 11. 思考题

1. 何时一条确定性路由规则比高准确率分类器更可靠？
2. 如果审批键跨版本不变，而业务操作键随版本改变，会分别引入什么错误？
3. 已通过结构与拓扑验证的计划为什么不能直接执行？
4. 同一工单可合法发起两轮复核时，怎样设计业务操作身份？
5. 若交接改变任务所有者，谁负责重新校验权限、批准和预算？

## 12. 参考资料

1. [Anthropic · Building Effective Agents](https://www.anthropic.com/research/building-effective-agents)：预定义流程与模型动态控制；不是 SDK 版本指南。
2. [OpenAI Agents SDK · Agent Orchestration](https://openai.github.io/openai-agents-js/guides/multi-agent/)：代码编排和模型编排。
3. [OpenAI Agents SDK · Agents](https://openai.github.io/openai-agents-js/guides/agents/)：Agent、工具和交接的语义；本文代码不依赖该 SDK。
4. [Temporal · Workflow Definition](https://docs.temporal.io/workflow-definition#deterministic-constraints)：确定性约束与重放；本文代码不依赖 Temporal。

## 13. 下期预告

第 12 期转向 Model Gateway。Planner、Router 和 Evaluator 会提出不同模型需求；能力目录、超时、预算、限流、回退和缓存隔离由共享网关承接，不应由每个步骤各自实现。
