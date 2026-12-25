# Spec Delta

## ADDED Requirements

### Requirement: 上下文窗口按上游官方压缩点校准收紧

系统 SHALL 按上游 #69198 / #70839 校准的规则收紧模型目录中过大的上下文窗口，并让 ContextWatermark、自动压缩与后台候选读取收紧后的窗口。有效输入窗口 MUST 定义为 `limit.input` 与 `limit.context` 中已知值的较小者；Claude 家族按 `family` 跨 provider 判定：有效输入窗口大于 432,000 时 `limit.context` MUST 收紧为 432,000 并保留原 `limit.input`。未命中规则、原窗口已较小或用户显式模型配置覆盖时 MUST 保持既有值；模型 ID、价格与输出上限 MUST NOT 改变。

#### Scenario: Claude 1M 模型被收紧并用于水位

- **WHEN** 任意 provider 上一个上下文窗口为 1,000,000、有效输入窗口大于 432,000 的 Claude 家族模型进入目录
- **THEN** 其上下文窗口变为 432,000
- **AND** 输出上限、价格与模型 ID 保持不变
- **AND** ContextWatermark 与自动压缩按 432,000 计算窗口

#### Scenario: 小窗口 Claude 保持原值

- **WHEN** Claude 家族模型的窗口为 200,000
- **THEN** 其上下文窗口保持 200,000

#### Scenario: 已声明较小输入窗口的 Claude 保持原值

- **WHEN** Claude 家族模型上下文窗口为 1,000,000，但 `limit.input` 已声明为 400,000
- **THEN** 其窗口与输入上限均保持原值

#### Scenario: 输入上限大于上下文窗口时不放大窗口

- **WHEN** Claude 家族模型上下文窗口为 400,000，`limit.input` 为 500,000
- **THEN** 其上下文窗口保持 400,000
- **AND** 收紧规则不会把窗口放大

#### Scenario: 重复应用结果不变

- **WHEN** 目录变换对同一模型重复执行
- **THEN** 最终窗口与只执行一次相同

#### Scenario: 未命中规则的非目标模型保持原值

- **WHEN** 模型既非 Claude 家族也不是 GPT 模型（例如 Gemini）
- **THEN** 其上下文窗口保持目录原值

#### Scenario: 用户显式配置覆盖最终生效

- **WHEN** 用户显式模型配置为命中规则的模型设置了自己的 `limit.context`
- **THEN** 该配置按既有优先级覆盖自动收紧的结果

### Requirement: 官方 OpenAI provider 的登录与 Sol/Terra 规则

在 provider ID 为 `openai` 的官方 provider 上，ChatGPT/Codex OAuth 登录时系统 SHALL 按上游 cap 规则收紧：GPT-6.1 及之后的模型输入上限为 500,000，Astra 与 GPT-6.1 之前的模型为 272,000。该 provider 上 API ID 匹配 `gpt-<主版本>[.<次版本>]-(sol|terra)` 的模型即使未登录也 SHALL 按同一 cap 规则收紧，MUST NOT 要求存在 `apiKey` 凭据。其他 provider（包括登录后的 OpenRouter 等） MUST NOT 应用此 OAuth/Sol/Terra 规则。

#### Scenario: 官方 OpenAI provider 登录后的 GPT-6.1+

- **WHEN** 用户以 ChatGPT 或 Codex OAuth 登录官方 OpenAI provider 并选择一个 GPT-6.1 及之后的模型
- **THEN** 其有效输入上限为 500,000
- **AND** 其上下文窗口为原 context 与 500,000 加 output 的较小值
- **AND** ContextWatermark 与自动压缩使用该收紧后的窗口

#### Scenario: 官方 OpenAI provider 登录后的 Astra 与旧模型

- **WHEN** 用户以 ChatGPT 或 Codex OAuth 登录官方 OpenAI provider 并选择 Astra 或 GPT-6.1 之前的模型
- **THEN** 其有效输入上限为 272,000

#### Scenario: 官方 OpenAI provider 的 Sol/Terra 不要求登录

- **WHEN** 官方 OpenAI provider 上的模型 API ID 匹配 gpt-版本-Sol/Terra（或 gpt-版本.次版本-Sol/Terra），且没有任何 OAuth 登录
- **THEN** 系统仍按上游 cap 规则收紧该模型的输入与上下文窗口

#### Scenario: 其他 provider 不走官方登录规则

- **WHEN** 用户登录 ChatGPT 后经 OpenRouter 或其他非 openai provider 使用 GPT 模型
- **THEN** 该模型不按 500,000 / 272,000 的官方登录规则收紧
- **AND** 如需收紧则只按目录价格档位规则处理

### Requirement: 其他 GPT 模型按所有涨价档位的最小值收紧

对未命中官方 OpenAI 登录与 Sol/Terra 规则的 GPT 模型（`family` 匹配 `^gpt(?:-|$)`，或模型 ID / `api.id` 匹配 `(^|[/.])gpt-` 片段），系统 SHALL 取目录 `cost` 中所有相对 base 档上涨（`input` / `output` / `cache.read` / `cache.write` 任一上涨）且 `tier.size > 0` 的档位，以其中最小的 `tier.size` 作为输入上限；没有涨价档位时 MUST 保持原值。MUST NOT 依赖价格档位在数组中的顺序。模型 API ID 匹配上限规则时 MUST 使用 `api.id`，而不是可能带 mode 后缀的展示 ID。

#### Scenario: 乱序价格档位取最小

- **WHEN** 一个 GPT 模型的目录价格档位按 [500,000、272,000、128,000] 的乱序排列，其中 500,000 与 272,000 档相对 base 涨价，128,000 档相对 base 更便宜
- **THEN** 输入上限取 272,000 而不是数组中的第一个
- **AND** 上下文窗口取原 context 与输入上限加 output 的较小值

#### Scenario: 更便宜的大档位不命中

- **WHEN** 某个更大 tier.size 的价格相对 base 更便宜，而更小档位才上涨
- **THEN** 只取上涨档位中的最小 tier.size

#### Scenario: 无价格档位的 GPT 模型保持原值

- **WHEN** 在未命中官方 OpenAI OAuth 与 Sol/Terra 规则时，目录中的 GPT 模型没有相对 base 涨价的价格档位（例如 GPT-4.1）
- **THEN** 其窗口保持目录原值

#### Scenario: mode 变体使用 API ID 匹配

- **WHEN** 一个带 mode 后缀的模型变体（例如 `gpt-6.2-sol-fast`）拥有规范 `api.id` 为 `gpt-6.2-sol`
- **THEN** 上限匹配使用 `api.id` 并识别为 Sol 模型

### Requirement: 收紧后的窗口只影响水位计算

在用户未显式覆盖的前提下，收紧后的 `limit.context` SHALL 是 ContextWatermark、自动压缩与后台候选的唯一窗口来源；系统 MUST NOT 继续使用未收紧的目录原值或复制另一套官方上限判定。未命中收紧规则的模型 MUST 保持现行水位语义，尤其 `limit.input` 小于 `limit.context` 时不得因此改变原有窗口。

#### Scenario: 客户端水位与自动压缩看到同一窗口

- **WHEN** 一个被收紧的模型处于会话中
- **THEN** ContextWatermark 与自动压缩使用同一个收紧后的 `limit.context` 和触发点

#### Scenario: 未命中规则的模型水位不变

- **WHEN** 一个未命中收紧规则的模型只有 `limit.input` 小于 `limit.context`
- **THEN** 其 ContextWatermark 与自动压缩仍按既有 `limit.context` 公式计算
