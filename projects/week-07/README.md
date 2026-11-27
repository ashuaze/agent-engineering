# Week 07 — Memory 类型、存储模型与架构设计

配套课程：[第 07 期](../../lessons/agent-engineering-week-07-2026-11-27.md)。

## 运行

Node.js >=22，TypeScript 5.8.3（固定教学版本，而非最新版声明）。无运行时第三方依赖，无需 API Key 或真实模型。

```bash
npm install
npm run typecheck
npm test
npm run demo
```

## 验证记录（2026-11-27）

实际环境：Node.js v22.16.0、npm 10.9.2、预装全局 TypeScript 5.8.3。

- `npm run typecheck`：通过。
- `npm test`：编译成功，12/12 离线测试通过。
- `npm run demo`：通过，版本 1 → 2，跨租户查询为空，失效后查询为空。
- `npm install` 未执行；本次使用预装编译器，未验证全新依赖安装或 CI。
- PostgreSQL、RLS、向量检索、真实模型 API、真实认证授权均未运行。

## 教学边界

`InMemoryStore` 只支持可信调用方传入的 owner-private Principal，作用域筛选不是独立的 Run/Session ACL；调用方必须核验当前主体是否有权访问目标作用域。没有分布式事务、持久化、数据共享、审计或物理删除保证。样例 `id` 和 `sourceRef` 来自可信测试夹具；生产必须在服务端分配 ID、验证来源，不能相信模型提交的身份字段。`confidence` 不代表事实为真。

归档版在对话教学代码基础上增加了 `invalidate`、非法 TTL 校验、稳定排序和 tombstone 防复活示例；删除仅保留逻辑键及元数据、清空内容，不代表彻底遗忘（日志、备份和派生索引不在示例范围内）。教学 SQL 的 active 部分唯一索引不提供 tombstone 防复活，需增加跨状态稳定键或独立身份表。下一期进一步设计完整生命周期。测试与演示用 JavaScript 调用编译后的 TypeScript 核心，避免额外 Node 类型依赖。
