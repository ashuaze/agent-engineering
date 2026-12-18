# Week 11 · Hybrid Orchestration Runtime

离线 IT 工单 CASE-317：固定查询路径、Fake Planner、DAG 验证与审批、未知结果对账。不连真实系统。

## 运行

Node.js 22.18+。当前验证使用 Node.js 24.24.0；锁定开发依赖以便复现。

```sh
npm ci
npm run typecheck
npm test
npm run demo
```

npm test 和 npm run demo 只需要 Node，不需真实模型、凭证或运行时依赖。类型检查需安装 TypeScript 和 Node 类型。

- src/runtime.ts：路由、能力表、依赖校验、执行门禁和模拟 Gateway。
- src/demo.ts：无批准不提交；第一次尝试丢回执；新计划先对账；确认接受后复用结果。
- test/runtime.test.ts：21 条独立用例，覆盖路由、预算、无效计划、证据或批准过期、限权、未知结果与复用。
- [完整课程](../../lessons/agent-engineering-week-11-2026-12-18.md)。

## 检查结果与限制

类型检查、21/21 离线用例和演示通过。演示观测到一次模拟尝试，不是生产去重保证。夹具没有持久化、并发 Worker、真实授权、真实模型、外部服务或 CI。批准键仅作教学比较；真实生产实现需要服务端可验证的批准记录和提供方约定的幂等及对账机制。
