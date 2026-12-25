# Proposal

## Why

openNovel 的会话历史允许在中段出现系统消息（Context Source 更新产生的 Mid-Conversation System Message）。OpenAI Chat 协议当前把这类消息包装成 `<system-update>` 文本并拼进上一条 user 消息：当上一轮请求以 user 结尾、随后又出现系统更新（如连续更新或没有 assistant 输出的边界）时，旧实现会改写已发送过的 user 内容，下一轮请求的该处前缀就会变化，破坏 provider 前缀缓存。即使不命中这条路径，对支持中段 system 角色的模型继续降级成 user 文本也没有必要。上游 #71264 增加了按模型能力声明启用独立 `role: "system"` 的路径并处理工具调用边界的延后。

**当前目录数据源没有该能力字段**：`ModelsDev.Model` 与随包 api.json 快照中没有 `systemUpdates`，现有配置覆盖又会整块重建 capabilities。因此本 change 先把能力开关与协议支持落成可用的 opt-in 管网，由模型配置显式声明 `capabilities.systemUpdates: true` 启用，不预设任何模型为 true；真实模型的默认启用与目录数据补充是后续独立工作。

## What Changes

- 在公开的 `Model.Capabilities` 与 LLM 的 `ModelCompatibility` 增加可选 `systemUpdates`（缺省 false）；`SessionRunnerModel.fromCatalogModel` 新增把目录能力传入 LLM `Model.compatibility` 的接线（当前三个构造分支完全没有传 compatibility）。
- OpenAI Chat 及所有复用其协议的路由：对声明支持的模型把中段系统更新编码为独立 `role: "system"` 消息；未声明或为 false 的模型保持现有 `<system-update>` 包装降级与逐字节不变的行为。
- 工具调用边界只对支持模型启用 FIFO 延后队列：在对应 tool 结果之后、下一个既非 tool 结果也非 system 的消息之前或遍历结束时按顺序刷出；仍有待结算调用时连续 system 更新只入队、不提前刷出。不丢失结果不齐时的更新，也不把 system 插入 tool call 与结果之间。
- 配置覆盖模型能力时保留/接受 `systemUpdates`：显式值优先，否则继承当前值；不因覆盖 tools/input/output 而清除它。opt-in 配置需按现有 schema 同时提供必填的 tools/input/output，不修改 schema 的必填约束。默认无模型启用，本轮不改 models.dev 快照或 api.json。
- 同步公开 schema 的生成物（`packages/client`、legacy JS SDK、OpenAPI 副本），并更新目前仍描述“中段原生 system 仅支持 Anthropic”的文档。

**非目标**：

- 不移植 #71264 的 SSE fast path 与 TUI cache 遥测。
- 不改 Anthropic Messages / Bedrock 的原生处理或 `<system-update>` 包装格式。
- 不为未声明模型默认开启中段 system 角色，不按模型名或 provider 名硬编码启用，不伪造目录能力。
- 不改历史消息存储格式、Context Epoch 投影、prompt cache 策略与费用统计。

## Capabilities

### New Capabilities

- `chronological-system-updates`: 中段系统消息按模型能力以独立 system 消息或既有包装格式交给 provider，并在工具调用边界保持结构有效、前缀稳定。

### Modified Capabilities

（无）

## Impact

- 受影响包：`packages/schema`（`Model.Capabilities` 可选字段）、`packages/llm`（`ModelCompatibility`、OpenAI Chat 降级与测试）、`packages/core`（模型配置覆盖保留能力、`SessionRunnerModel` compatibility 接线与测试）。
- 生成物：`Model.Capabilities` 已在公开契约中（`packages/client/src/generated`、`packages/sdk/js/src/v2/gen/types.gen.ts`、`packages/sdk/openapi.json`、docs OpenAPI 副本）；按仓库规则运行 client generate 与 legacy JS SDK build 并提交生成差异。
- 兼容性：新增字段可选，缺省 false 时所有现有模型与请求逐字节不变；历史消息与客户端无需迁移。只有用户显式声明能力的模型改变请求形态，并需覆盖工具边界与非文本校验测试。
- 上游来源：`4f19185e38779f065cc1f23d36192df27c2f1760`（#71264）。
