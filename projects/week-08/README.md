# Week 08 — Memory Lifecycle Engineering

配套课程：[第 08 期](../../lessons/agent-engineering-week-08-2026-12-04.md)。基于会话正文整理，修订同值确认的时间水位问题，并补充权威回查和确定性评测。

## 运行

Node.js >=22，TypeScript 5.8.3（固定教学版本，不是最新版声明）。无运行时第三方依赖；不需要 API Key 或真实模型。下载 ZIP 时课程链接为仓库相对路径，可在仓库中打开。

```bash
npm install
npm run typecheck
npm test
npm run demo
npm run eval
```

## 实际验证（2026-12-04）

环境：Node.js v22.16.0、npm 10.9.2、预装全局 TypeScript 5.8.3。

- `npm run typecheck`：通过。
- `npm test`：15/15 离线测试通过。
- `npm run demo`：通过，演示更新、迟到候选拒绝、索引滞后时的权威回查和删除传播。
- `npm run eval`：6 个合成用例 exact match，带生命周期管理 6/6，无长期记忆 2/6，简单追加末条 2/6。此为手工构造的规则测试，不代表实际模型任务准确率。
- 未运行 `npm install`，未验证全新依赖安装、真实模型、数据库、RLS、Embedding、真实向量索引、CI 或多 Worker 并发。

## 教学边界

`MemoryLifecycle` 是同步单进程 Map 内核，事件列表模拟 Outbox，不是持久化事务，也没有确认、重试或租约。`FakeVectorIndex` 为字符串匹配，不是向量数据库。`FakeExtractor` 仅复制可信测试输入，不执行 LLM 提取。查询和投影只处理可信服务生成的 ID；入口须进行运行时 Schema 校验、认证、授权及敏感内容过滤。允许键仅两种语言偏好，值仍需真实入口做语义白名单和 DLP。Principal、source、observedAt、generation、eventId 必须由可信入口绑定，不允许模型伪造或重用事件 ID。时间戳相同时示例保守拒绝，生产使用可信单调事件序列或定义明确的冲突规则。仅成功接受的写入记入去重集合；拒绝、待审核和 forget 命令的持久化幂等留作练习。

同值的再次明确确认会推进 observation watermark；模型推断不能刷新或覆盖用户明确偏好。删除后只有新 generation 下的新明确事件可重建；真实系统还需要源数据抑制、删除水位、缓存及摘要失效、备份策略和审计治理。SQL 是 PostgreSQL 16+ 教学草图，未运行；没有提供数据库适配器或 RLS。项目不保证真正的物理删除、exactly-once 或线性一致的跨系统检索。测试和 Demo 使用 JS 调用编译后的 TS 核心，减少外部依赖。
