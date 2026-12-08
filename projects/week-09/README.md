# Week 09 — RAG Ingestion Engineering

配套课程：[第 09 期](../../lessons/agent-engineering-week-09-2026-12-08.md)。

## 运行

Node.js >=22，TypeScript 5.8.3（固定教学版本，不宣称最新）。无运行时依赖或 API key。

```bash
npm install
npm run typecheck
npm test
npm run demo
```

实际验证（2026-12-08）：Node.js v22.16.0、npm 10.9.2、预装 TypeScript 5.8.3。`npm run typecheck`、`npm test`（16/16）、`npm run demo` 均通过。未执行 npm install；未验证全新安装、CI、真实 PostgreSQL/RLS、OCR、embedding、向量数据库或分布式并发。

Demo 显示 v1 → staging 保持 v1 → v2 → ACL 撤销后空 → 删除后空。测试覆盖重复源事件、乱序、空解析、不完整索引、不可变版本、版本切换、权限撤销、租户/组隔离、删除防复活与迟到 ACL。

## 教学边界

`Ingestion` 是单进程 Map，`FakeIndex` 用字符串匹配模拟候选召回，不是向量索引。结构块由 fixture 提供，不做真正 PDF/OCR。字符预算使用 Unicode code point，不是模型 token 或 grapheme；切片不保存精确字符偏移。`digest`、`sourceSeq`、`incarnation`、`aclSeq`、索引 ACK 与 Principal 必须由可信适配器/服务端绑定，不允许 LLM 直接设置。源事件水位要求每文档严格单调；策略变更重建需另有协调过的构建序列，不能凭空修改源版本。ACL 在每个文档 incarnation 内有独立单调序列；删除重置权限并提升 incarnation。真实 ACL 源需提供一致的生命周期身份，首次导入与乱序到达要补偿同步，未知 ACL 默认拒绝。示例仅支持组 allow，无 deny/inherited ACL；不证明授权端到端或撤权与模型调用并发安全。发布依赖可信索引确认集合，无实际持久化 ACK、事务、租约或回收；旧块仍在内存中，不代表物理删除。`schema.sql` 是未执行设计草图。部署前应实现真实 ACL、缓存失效、权限回查、事务、Outbox、异步重试和可审计删除。
