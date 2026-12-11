# Week 10 · Retrieval Pipeline

[第 10 期完整讲义](../../lessons/agent-engineering-week-10-2026-12-11.md) · [课程总目录](../../README.md)

从第 09 期的版本化片段出发，比较 BM25、手工概念向量、RRF 和透明规则重排。演示相同首位命中下的证据缺失。Node.js >=22，TypeScript 5.8.3，安装后无需模型密钥和外部服务。

## 运行

在此项目目录执行。首次安装依赖需要 npm registry 或本地缓存。

```bash
npm ci
npm run typecheck
npm test
npm run demo
npm run eval
```

| 文件 | 作用 |
|---|---|
| [src/retrieval.ts](src/retrieval.ts) | 召回、独立超时、使用权威数据重新核验、名次融合、重排及降级 |
| [src/fixtures.mjs](src/fixtures.mjs) | 合成切片、滞后投影、八条查询与必要证据集合 |
| [src/demo.mjs](src/demo.mjs) | 对比改签问题的四路结果并注入向量故障 |
| [test/retrieval.test.mjs](test/retrieval.test.mjs) | 回归测试，覆盖撤权、污染、恶意重排结果、参数及超时 |
| [evals/run.mjs](evals/run.mjs) | 按查询输出结果 ID、宏平均 Recall@2、MRR@2 和全证据覆盖率 |

## 复现实验

默认每路取 5，融合窗口 6，最终取 2，RRF 常数 60。按 ID 打破召回与融合的同分，重排同分保留融合次序。设 `rank:false` 可关闭重排。演示中的标注要求同时得到 a、b。规则重排给出 b、g，漏掉 a 的审批条件。把 `top` 改为 3 可看到 a 排第三。测试特意保留该失败样本，用于练习改进。

| 方法 | Recall@2 | MRR@2 | 全证据覆盖率 |
|---|---:|---:|---:|
| lexical | 0.6875 | 0.6250 | 0.6250 |
| dense | 0.7500 | 0.7500 | 0.7500 |
| hybrid | 0.8125 | 0.8750 | 0.7500 |
| hybrid+rule | 0.9375 | 1.0000 | 0.8750 |

## 适用边界

- 词项使用空格切分的中文样本。向量由概念词表构造，精确遍历。重排器使用错误码、词项与概念匹配。无线上吞吐或质量推断。
- 索引与两种召回器处于可信域。片段 ID 全局唯一，同一版本的正文不可变。权威适配器只返回当前版本，读取异常直接上抛。身份在请求内固定。真实场景要校验主体变更、数据出域和授权代次。
- `counts` 仅包含各路清洗后的计数、融合总数和送排数。超时只约束异步等待，适配器要自行响应 AbortSignal。单路失败可降级，两路失败返回 unavailable，授权异常不放宽权限。
- 2026-12-11 在 Node.js 24.24.0、npm 11.21.3、TypeScript 5.8.3 下运行类型检查、20 个测试、demo 和 8 条查询的评测。四组均未返回禁用样本。真实模型、生产身份系统、数据库和远程 CI 未运行。
