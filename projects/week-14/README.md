# Week 14 · Agent Observability Evidence Lab

对应讲义：[第 14 期｜Agent Observability](../../lessons/agent-engineering-week-14-2026-12-29.md)

本项目将成功的执行 Trace、测试记录、产物回读证据和发送回执分开。所有 ID、文件标识、目的地、回执及丢失行为均为合成教学数据。

## 运行

Node.js >= 22.18（实测 24.24.0，TypeScript 5.9.3）。安装锁定的开发依赖：

```sh
npm ci
npm run typecheck
npm test
npm run demo
```

运行测试/demo 无需模型、网络、API Key 或真实文件服务。项目采用 Node 的 TypeScript 类型擦除和 Node test runner；TypeScript 编译器单独检查类型。

- `src/observability.ts`：模拟证据日志、归档状态派生、读取回放、独立可丢失的 Span 投影。
- `test/observability.test.ts`：19 个离线场景。
- `src/demo.ts`：预习稿、错误的 ZIP 链接、仅修复缺口、回执、丢失 Span 后的纯回放。

## 验证及边界

实际运行 typecheck、19/19 测试、demo 通过。开发依赖来自同环境上期已安装的锁定版本；无网络下载。代码演示只用内存数组和合成 ID，不能替代持久化、有认证的适配器、真实哈希/提交、OpenTelemetry SDK/Collector、日志后端、模型服务、实际发送、生产权限、分布式并发测试或 CI。事件重放不执行任何工具。样例用单写者追加顺序和 JSON.stringify 比较完全相同的对象序列，不是规范化序列化或分布式去重。真实系统需在事务中接收、排序、验证身份及幂等键，请求与回执对账；重新验证与发送应使用独立幂等交付键，不能看到 ready 就盲目再发。样例的 basis 只表达证据版本，任何新的回读都要求重新确认发送回执是否仍适用，不代表必须再次发送。遥测字段值仍须来自受控生成器（示例的类型系统不是运行时校验器）；恶意或敏感值即使放入允许字段也要在实际系统拒绝。
