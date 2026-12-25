# Tasks

## 1. 目录窗口变换与规则

- [x] 1.1 在 `packages/core/src` 增加纯函数 `inputWindow(limit)`：两项都存在时取 `Math.min`，只有一项取该项，否则 undefined；单元测试覆盖两项、仅 input、仅 context、input > context，以及 cap 后 `context=432_000, input=1_000_000` 时仍返回 432,000。明确该 helper 只用于 cap 判定，不接入 `watermark.ts` / `compaction.ts` 的窗口读取。
- [x] 1.2 新增 `packages/core/src/plugin/provider/claude-context-caps.ts`：对全 provider 的 Claude family 在 `inputWindow(limit) > 432_000` 时把 `limit.context` 设为 `Math.min(limit.context, 432_000)`，保留 input/output/cost；注册进 `ProviderPlugins`（`ModelsDevPlugin` 之后、`ConfigProviderPlugin` 之前）。补测试覆盖 1M、200k、已声明 400k input、input>context 不放大、cap 后幂等、非 Claude、以及用户显式配置覆盖。
- [x] 1.3 新增 `packages/core/src/plugin/provider/openai-context-caps.ts`：只在 `provider.id === "openai"` 应用 OAuth 或 API ID 匹配 `^gpt-\d+(?:\.\d+)?-(sol|terra)\b` 的 cap 规则（用 `api.id` 匹配，GPT-6.1+ 500,000、Astra/pre-6.1 272,000）；其他 GPT 与 provider 按 `family`/`id`/`api.id` 识别并取 `cost` 中所有高于 base 涨价档位（含 cache 价）的最小 `tier.size`；只在下限更小时改 `limit.input` 与 `limit.context = Math.min(原 context, input + output)`。补测试覆盖登录/未登录、Sol/Terra 无凭据、登录后 OpenRouter 不走官方规则、官方 provider 无登录非 Sol/Terra 走价档、无档位、乱序/便宜大档、family 缺失、mode 变体 api.id。
- [x] 1.4 为内置 provider 插件增加只读凭据读取（参考上游 `storedCredential`，不调用会刷新并写回的 `connection.resolve`，只判定是否 OAuth；读取失败按未登录），并订阅 `Integration.Event.ConnectionUpdated`（filter openai）触发 `ctx.catalog.reload()`。补测试覆盖登录/登出后 cap 立即生效与回退、仅有配置 apiKey 时 Sol/Terra 仍按 api.id 收紧、OAuth 与 key 同时存在沿用现有 active 选择。若只读读取需要扩展 internal 依赖，同步更新依赖列表且不扩大公开 plugin API。
- [x] 1.5 核对两个插件只改 `limit`，不改模型 ID、价格、输出上限与其他 provider 模型；确认 legacy `/api/provider` 与 model tooltip 的展示不在本变更范围；在 `packages/core` 运行插件聚焦测试并核对无公共类型变化（若有则按规则处理生成物）。

## 2. 水位与压缩使用生效窗口

- [x] 2.1 补目录变换 → 已导出的模型构建路径（`SessionRunnerModel.fromCatalogModel` / runner resolve）→ `SessionWatermark` `window` 的集成测试，以及 `SessionCompaction.thresholdExceeded` 测试，证明 `ContextWatermark`、自动压缩与后台候选都读取收紧后的 `limit.context`；用 fork 自己的 `window - max(buffer, output)` 公式断言，不照抄上游 367,200。
- [x] 2.2 补“未命中规则且 `limit.input < limit.context` 的模型水位保持既有公式”的回归测试；验证用户显式模型配置覆盖仍按既有优先级生效；覆盖登录切换后重新变换无陈旧缓存。
- [x] 2.3 完成标准自检：检查未引入同类、冗余、无用代码（新增长期无引用的导出、只服务死代码的 import、从未被消费的查询通道）；在 `packages/core` 运行 `bun typecheck` 与包级 `oxlint`；运行 `openspec validate provider-context-window-caps --strict`，确认全部通过。
- [ ] 2.4 按 `AGENTS.md` 的测试节奏运行受影响聚焦测试并记录；用户人工冒烟通过后再做全量回归、归档与合并。

## Implementation Commits

- `8ea3aba19d` `feat(core): 按官方压缩点收紧模型上下文窗口`

## Workflow follow-up

- 实现提交的 message body 记录 `Ported-from: ba07d23b2cced30fb557a273a1b1ea039298d85f` 与 `Ported-from: 2d3a8027410bd3a508c22e4d187d7ed0434d62b9`，footer 记录 `OpenSpec-Change: provider-context-window-caps`。
