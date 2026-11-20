# Week 06 · Context Engineering

教学项目：确定性的上下文预算、租户隔离、过期过滤、来源标记、非可信配额、压缩覆盖校验。对应课程：[`../../lessons/agent-engineering-week-06-2026-11-20.md`](../../lessons/agent-engineering-week-06-2026-11-20.md)。

## 环境与命令

- Node.js >=22.18.0 推荐（本次实际环境 22.16.0，`--experimental-strip-types` 可以执行）。
- TypeScript ^5.9.3、@types/node ^22.15.0；`npm install` 后执行 `npm run typecheck && npm test && npm run demo`。
- 若离线环境已具备 Node 22 的类型剥离功能，可运行 `node --experimental-strip-types --test test/*.test.ts` 和 `node --experimental-strip-types src/demo.ts`。

## 本次实际验证（2026-11-20）

- `node --experimental-strip-types --test test/*.test.ts`：12/12 通过。
- `node --experimental-strip-types src/demo.ts`：通过，输出选择/拒绝决策及上下文。
- `tsc --noEmit`：**未通过**，运行环境缺少 `@types/node`（TS2688），不能宣称类型检查通过。
- 未运行 `npm install`、真实模型 API、PostgreSQL、CI 或真实 tokenizer；未验证 SDK 适配。

## 教学边界

`estimateTokens` 只是字符数近似值，不是任何厂商的 tokenizer；`renderContext` 中的非可信边界标记只是辅助提示，**不是安全隔离**。生产环境应使用模型特定 token 计数器、结构化消息角色、服务端 ACL、版本化的摘要和不可变审计记录。演示的排序策略不等于最优相关性策略，尤其不能让优先级影响权限过滤。