# Week 12 · Model Gateway

对应课程：[第 12 期｜Model Gateway：模型路由、缓存、可靠性与成本控制](../../lessons/agent-engineering-week-12-2026-12-22.md)

这个教学项目用无外部服务的 TypeScript 夹具验证 Model Gateway 的三个确定性边界。

- 先按能力、数据分类、上下文窗口、预算、截止时间和健康状态过滤模型，再排序。
- 缓存键包含租户、主体、授权范围、模型与策略版本。
- 预算预留和结算不会让两个请求同时超过账户上限。

## 环境

- Node.js 24.24.0
- TypeScript 5.8.3
- `tsx` 4.19.2

## 运行

```bash
npm install
npm run typecheck
npm test
npm run demo
```

本仓库没有提交 `node_modules`。`npm install` 需要网络，若环境无法联网，可以使用等价的本地 TypeScript/Node 工具链检查 `src/` 和 `test/`。

## 验证记录

2026-12-22 在 Node.js 24.24.0、TypeScript 5.8.3 环境下验证了类型检查、4 个测试用例和演示。测试覆盖能力过滤、硬约束拒绝、缓存隔离和预算超限。课程正文中列出的 14 个断言包含这些边界的组合场景，当前项目保留最小可运行夹具以便读者扩展。

没有连接真实模型供应商、PostgreSQL、分布式限流、真实授权服务或 CI。演示中的价格和模型能力是教学数据，不能用于生产路由。
