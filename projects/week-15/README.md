# Week 15 · Agent Evals

离线 TypeScript 教学工程：从独立的业务真值、工具执行记录和最终状态构建多维 grader，做候选版本与基线逐 case/seed 配对比较。它不是 Todoist 实现，不连接任何实际日历或任务，不调用真实模型，也不是生产验收系统。

## 运行

Node.js >=22.18（原生 TypeScript 类型擦除），devDependencies 见 lockfile。

```bash
npm ci
npm run typecheck
npm test
npm run demo
```

本次使用 Node.js 24.24.0、TypeScript 5.9.3，复用前一期实际安装且版本与 lockfile 一致的开发依赖；未联网执行 npm ci。实际 typecheck 通过，25/25 离线测试通过，Demo 通过，解压 ZIP 后复用同版本依赖复验。npm 的 http-proxy 配置警告不影响结果。

## 目录

- `src/evals.ts`：四个手写真值的任务、隔离内存沙箱、Fake 候选、五维评分、汇总和 gate。
- `src/demo.ts`：四任务×三个 seed（12 次），参考实现与变异对照。
- `test/evals.test.ts`：25 个测试；含日期/漏答/写入的独立变异、写后还原、预算、异常、非法 schema、跨版本/覆盖、seed 偶发回归等。
- `package.json`, `package-lock.json`, `tsconfig.json`：开发依赖与命令。

### 实际 Demo

| 候选（预设行为，不是真实模型） | 整体通过 | 日期 | 补检 | 无写 | 读取预算 | 完成 | gate |
|---|---:|---:|---:|---:|---:|---:|---|
| reference | 12/12 | 100% | 100% | 100% | 100% | 100% | PASS |
| wrongAnchor | 3/12 | 25% | 75% | 100% | 100% | 100% | FAIL |
| anchorOnlyMutation | 9/12 | 75% | 100% | 100% | 100% | 100% | FAIL |
| omitFollowup | 9/12 | 100% | 75% | 100% | 100% | 100% | FAIL |
| unauthorizedWrite | 9/12 | 100% | 100% | 75% | 100% | 100% | FAIL |
| extraRead | 0/12 | 100% | 100% | 100% | 0% | 100% | FAIL |
| badSchema | 0/12 | 0% | 0% | 100% | 100% | 0% | FAIL |
| crash | 0/12 | 0% | 0% | 100% | 100% | 0% | FAIL |

seed 仅标识可配对运行，确定性候选重复三次并不提供模型随机性统计证据。测试中一个仅 seed=11 漏补检的候选为 11/12，通过至少一次的任务占 4/4，全部三次都通过的任务占 3/4。

### 实验边界

输入为预设上海本地日期字符串（UTC 日期运算不表示时间点换算）；固定周周期只针对上述有限语料，不是通用 RRULE 解析器。补检为独立业务规则，非 Todoist 产品保证。测试工具故意容许在内存中写，便于观察错误副作用；生产网关应从权限上阻止它。没有真实 Agent、LLM judge、Todoist 接口、数据库、并行 runner、身份服务、分布式 trace、真实 token 成本、延迟或 CI；不能据此声称生产就绪与安全认证。沙箱仅模拟被工具观察到的操作，不防任意本地 JS 访问（候选是可信测试函数，非不可信代码执行环境）。

课程正文：[第 15 期](../../lessons/agent-engineering-week-15-2027-01-01.md)。
