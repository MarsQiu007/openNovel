# Design

## Context

- V2 的模型目录是水位与压缩的唯一输入：`SessionRunnerModel.withDefaults` 把目录 `limit.context` / `limit.output` 写进 LLM route 的 limits，`watermark.ts` 的 `window` 与 `compaction.ts` 的触发线/摘要计划都读它；`watermark-core.ts` 的触发公式是 `window - max(buffer, output)`，当前默认 `buffer` 是固定 20,000，不是上游的 15%。
- 目录由 `ModelsDevPlugin` 从 models.dev 数据写入 `limit`；`ProviderPlugins` 在 `ModelsDevPlugin` 之后注册，`ConfigProviderPlugin` 在其后。`State` 的 transform 按注册顺序应用于 live 目录，因此内置 provider 插件可以在目录数据就绪后改写模型限制，用户显式配置覆盖仍然最后生效。
- `/api/provider` 是另一条 legacy 链路：`packages/opennovel` 的 provider handler 直接用 `ModelsDev.Service.get()` 构造 provider 列表，不走 V2 `Catalog` 与这些插件；应用里的 model tooltip 也读该列表的原始 `limit.context`。本变更只保证 V2 `ContextWatermark` 与自动压缩/后台候选；legacy provider 列表及 tooltip 的展示不在范围内（见 Non-Goals），不宣称它已经收紧。
- fork 没有上游的 `ClaudeContextCapsPlugin` / `OpenAIContextCapsPlugin`，也没有 `inputWindow` / `calculateCeiling`；`Model.Info.limit` 为 `context` 必填、`input` 可选、`output` 必填，`cost` 数组含带 `tier.size` 的上下文档位；`Model.Info.api.id` 是 canonical API ID（mode 变体 `id` 带后缀而 `api.id` 仍是 base）。fork 没有上游的 `modelID` 字段。
- 上游 #69198 的 432,000 是由 Anthropic 默认压缩点（约 400k 工作窗口）与上游 15% buffer 校准出来的 cap，不是官方 input limit。fork 的默认 buffer 是 20,000、公式不同，因此只能断言窗口/上限，不能照抄 367,200 的触发数字。
- `Integration.connection.active` 只返回连接身份，不暴露 method/OAuth 类型；`connection.resolve` 在 token 将过期时会刷新并写回凭据，不能用于只读判断。登录状态需要只读存储凭据读取；OpenAI 目前也没有订阅 `Integration.Event.ConnectionUpdated` 来 reload V2 catalog（`opennovel` provider 已有类似先例）。
- 上游 #70839 的 OpenAI 规则只对官方 `openai` provider 应用 OAuth cap；Sol/Terra 按 API ID 在官方 provider 上生效；其他 GPT/provider 走价格档位。价格档位要遍历所有较 base 涨价的档位并取最小 `tier.size`。

## Goals / Non-Goals

**Goals:**

- 让 V2 的模型有效窗口在进入 `ContextWatermark`、自动压缩与后台候选前就按上游校准规则收紧，不新增第二套阈值或 UI 逻辑。
- 覆盖 Claude 跨 provider 的 family 规则，以及官方 OpenAI provider 的 OAuth/Sol/Terra 规则和其他 GPT 的价格档位规则。
- 保证变换幂等、只收紧不放大、正确使用 `min(input, context)` 的有效输入窗口定义，并且不改模型身份、价格、输出上限。

**Non-Goals:**

- 不改 `/api/provider`、model tooltip 或 legacy provider 列表的窗口展示；那是另一条未经过 V2 `Catalog` 的链路，后续如需统一应另开提案。
- 不改 `compaction.buffer` / `compaction.keep`、压缩阈值算法、后台候选逻辑或 Context Epoch；尤其**不**把 `min(input, context)` 引入现有水位公式（未命中本次 cap 的模型行为必须保持不变）。
- 不调整 Anthropic / OpenAI 的请求体、认证或 token 计量；不移植上游 Console 配额/计费/其他 provider 修复。
- 不新增 UI；不按模型名硬扩展名单，没有目录与凭据依据不收紧。

## Decisions

### D1：有效输入窗口与目录收紧规则

在 `packages/core` 增加纯函数 `inputWindow(limit)`：当 `limit.input` 与 `limit.context` 都是有效正数时取 `Math.min`；只有一项时取该项；都没有时 undefined。**这个函数只用于 cap 插件的判定，不替换 `watermark.ts` / `compaction.ts` 当前对 `limit.context` 的读取**，因此不会顺带改变所有 `input < context` 模型的现有水位。

新增两个内置 provider 目录变换，注册进 `ProviderPlugins`（`ModelsDevPlugin` 之后、`ConfigProviderPlugin` 之前）：

- `claude-context-caps`：遍历全 provider；对 `family` 以 `claude` 开头的模型，若 `inputWindow(limit) > 432_000`，把 `limit.context` 设为 `Math.min(limit.context, 432_000)`，保留原 `limit.input`/`output`/`cost`。把 `inputWindow` 的 min 定义用于判定后，`context=432k, input=1M` 的模型再算仍是 432k，重复执行幂等；`input > context` 且有效窗口 <=432k 的模型绝不放大。
- `openai-context-caps`：按 D2 规则算输入上限，仅当 `inputWindow(limit) > 上限` 时更新 `limit.input = 上限`，并令 `limit.context = Math.min(limit.context, 上限 + limit.output)`。只有有效窗口原值更大才改，且 `context` 用 min 防放大；计算不得用 `limit.input ?? limit.context`。

**替代方案**：在 `watermark-core.compute` 或 `compaction.plan` 里按模型名临时扣减窗口——会重复规则、让客户端与压缩不一致；在 `ModelsDevPlugin` 内写死 → 配置型 provider 与用户覆盖会绕过；把 `inputWindow` 当水位窗口 → 会改变所有 `input < context` 模型的既有行为，超出本变更。

### D2：OpenAI 规则只作用官方 provider，按 API ID 与所有涨价档位

`openai-context-caps` 按 upstream #70839 的实现来：

1. 只有 `provider.id === "openai"` 才参与 OAuth / Sol/Terra 规则；官方 provider 上 `api.id` 匹配 Sol/Terra（任意受支持版本，旧版本也按 272,000）即按该规则，不要求登录或 `apiKey` 凭据。
2. 官方 OpenAI provider 上若 OAuth 登录，或 `api.id` 匹配 Sol/Terra，使用 `cap(apiID)`：GPT-6.1+ 为 500,000；Astra 与 GPT-6.1 之前为 272,000。路径以 `api.id` 为 canonical API ID：`mode` 变体只改展示 `id`，仍用 base 的 `api.id` 匹配。
3. 官方 OpenAI provider 不满足 2，以及其他所有 provider（包括登录 ChatGPT 后的 OpenRouter），都走 `standardInput`：用 `family` 匹配 `^gpt(?:-|$)`、或 `id` / `api.id` 匹配 `(^|[/.])gpt-` 片段判定 GPT 模型；读 `cost` 的 base 档（无 tier 的第一项），遍历所有 `tier.size > 0` 且 `input` / `output` / `cache.read` / `cache.write` 任一高于 base 的档位，**取其中最小的 `tier.size`**；跳过比 base 便宜的档位，不依赖数组顺序。无涨价档位或非 GPT 时保持原值。
4. 对每个候选，只有输入上限小于当前 `inputWindow(limit)` 才收紧；最终 `limit.input = 上限`、`limit.context = Math.min(原 context, 上限 + limit.output)`。模型显示名、ID、价格、`output` 不变。

**替代方案**：把登录状态/API key 类型当条件——与上游 code 不符，还会漏掉“未登录但有配置 apiKey”的官方 Sol/Terra；取数组第一个涨价档——乱序价档会选错；按展示 id 匹配——会错认 mode 变体。

### D3：只读凭据读取与连接变化触发目录刷新

`openai-context-caps` 不使用 `connection.resolve`（它会刷新并写回 OAuth token）。实现需给内置 provider 插件增加只读凭据访问：参考上游 `storedCredential`，按当前 active connection 读取已存 credential 记录，沿用上游判断（`credential.type === "oauth"` 且 methodID 为 `chatgpt-browser` 或 `chatgpt-headless`）判断是否 OAuth 登录、不触发 refresh、不写回。若该服务不在 `PluginInternal` 的 provider 插件依赖里，则把它加入 internal plugin 可用的固定依赖（不扩展公开插件 API），沿用现有 active connection 的选择优先级。凭据读取失败或不存在时按未登录处理。

同时订阅 `Integration.Event.ConnectionUpdated`（filter `integrationID === "openai"`）→ `ctx.catalog.reload()`，与 `opennovel` provider 的既有 reload 先例一致；否则登录/登出后 cap 不会立即重算。API key 与 OAuth 同时存在时沿用现有 active connection 选择（不新增优先级），只在 connection updated 后重新计算。目录、凭据均不改写。

**替代方案**：在插件里调用 `connection.resolve`——会触发 OAuth 刷新，违反只读与 token 生命周期边界；依赖用户手动 reload 或只在启动时算——登录切换后状态陈旧。

### D4：测试以目录变换后的有效 limit 与水位输入为准

用 `PluginHost` 的测试 layer 构造带多个 provider 的目录并调用两个插件，断言：

- Claude：1M → `limit.context=432,000`；200,000 不变；`limit.input=400,000` 的大 context 不变；输入 > context 且窗口 <432k 不放大；cap 后 `context=432,000, input=1,000,000` 的 `inputWindow` 为 432,000 且重复执行幂等；非 Claude（Gemini 1M）不变。
- OpenAI：官方 OpenAI OAuth 下 GPT-6.1+ 输入 500,000、Astra/pre-6.1 272,000；官方 provider 的 Sol/Terra 无登录也有上限；登录后的 OpenRouter GPT 不走 500k 规则；官方 provider 无登录非 Sol/Terra 走价格档位；目录内配置 `apiKey` 无 active connection 时 Sol/Terra 仍被收紧；成本档位乱序/含更便宜大档/无档位/`id` 无 family、mode 后缀匹配 `api.id`；`context = min(原 context, input + output)`。
- 生效后 `SessionWatermark` 的 `window` / `SessionCompaction.thresholdExceeded` 使用收紧后的 `limit.context`（用现有构建路径，不调用私有 `withDefaults`）；另断言未命中规则的 `input<context` 模型水位保持现有公式。
- 登录/登出触发 `ConnectionUpdated` 后目录 reload 重新计算；保留 `ConfigProviderPlugin` 之后用户显式配置覆盖的回归测试；验证两个插件幂等且不改无关 provider 的 limit/cost。
- 只验证 V2 目录与水位路径；不测试也不修改 legacy `/api/provider`。

不改录制 cassette；这些测试全部基于本地目录数据与假凭据。

## Risks / Trade-offs

- [4 个上限是上游按官方压缩点校准的，并非每个 provider 的官方硬限制；fork buffer 不同] → 端口只收紧 `limit.context`，触发线一律按 fork 现有公式计算，测试只断言窗口与同一公式，不照抄 367,200。
- [配置覆盖会绕过 cap] → 这是既有用户配置优先级；spec 明确例外并加回归测试，不宣传绝对强制。
- [legacy `/api/provider`、model tooltip 仍显示原始窗口] → 本提案明确 Non-Goal：只保证 ContextWatermark 与自动压缩一致；后续另案统一展示链路。
- [凭据读取触发 OAuth refresh / 登录切换后陈旧] → 使用只读存储凭据（不调用 resolve），订阅 ConnectionUpdated 触发 catalog reload；测试覆盖登录、登出与同时存在 key/OAuth。
- [只按 family 检测 GPT 会漏掉第三方条目] → 按 upstream 同时看 family、id、api.id；用缺失 family 与 mode 变体测试覆盖，匹配用 api.id。
- [价格档位顺序或便宜大档导致误收紧] → 遍历所有高于 base 的档位取最小 tier.size，乱序/便宜大档测试锁定。
- [把 `inputWindow` 的 min 错接到所有水位消费者] → 只在 cap 插件使用该 helper；水位仍读 `limit.context`，并加未命中规则的 input<context 回归测试。

## Migration Plan

无数据迁移。此前已存会话下一次读水位时自然使用收紧后的 `limit.context`；历史消息、配置与 legacy provider 列表不变。回滚只需移除/禁用两个 provider 插件并恢复目录值。无需重新生成 SDK 或修改 Protocol；若目录模型生成器附带 `limit` 的公共 schema 发生变化，按仓库规则在 `packages/client` 重新生成后再验证。
