# Proposal

## Why

openNovel 的会话水位与自动压缩直接使用模型目录声明的 `limit.context`。部分模型目录给出的窗口大于上游按官方压缩点校准、或按计费档位实际提供的有效输入窗口（典型如 1M 窗口的 Claude），长写作会话会在远高于校准压缩点的水位才开始压缩，期间每一步都重复发送并计费大段上下文。上游 #69198 与 #70839 已在模型目录层统一收紧这些有效窗口，让 `ContextWatermark`、自动压缩与后台候选使用同一上限。

## What Changes

- 新增模型目录变换：按上游 #69198 与 #70839 的规则收紧部分模型的有效上下文窗口。Claude 家族按 `family` 跨 provider 生效；OpenAI 仅官方 `openai` provider 按 ChatGPT/Codex OAuth 登录或 API ID 匹配 Sol/Terra 生效，其他 provider 与其他 GPT 模型按目录中所有涨价档位的最小 `tier.size` 收紧。
- 收紧应使用 `limit.input` 与 `limit.context` 中较小者作为有效输入窗口（不把 `min` 引入既有水位公式），只改有效 `limit.context` / `limit.input`；模型 ID、价格、输出上限与 provider 认证不变；用户显式模型配置覆盖保持既有优先级。
- `ContextWatermark`、自动压缩与后台候选继续从同一份模型目录读取收紧后的 `limit.context`，不新增第二套阈值或配置；legacy `/api/provider` 及 model tooltip 的展示不在本变更范围。
- 新增目录变换测试，覆盖 Claude 1M/小窗口/已声明 input 的组合、OpenAI 登录、Sol/Terra、价格档位乱序分支、非目标模型与幂等重复应用，以及登录切换触发 reload。

**非目标**：

- 不改 `compaction.buffer` / `compaction.keep` 的默认值，也不改压缩阈值算法与前置估算。
- 不改 `/api/provider`、model tooltip 或 legacy provider 列表的原始窗口展示。
- 不改其他模型家族的窗口，不支持没有目录依据的自定义模型。
- 不移植上游的 Console 配额展示、计费/用量统计或其他无关 provider 修复。
- 不引入 UI 提示或新配置键。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `session-context-compaction`: `ContextWatermark`、自动压缩与后台候选读取的模型上下文窗口先按上游官方压缩点校准的规则收紧。

## Impact

- 受影响包：`packages/core`（模型目录变换、provider 插件注册、只读凭据访问、连接变化 reload、模型目录/水位测试）。
- 不修改公开 Protocol/HttpApi 类型，不需要重新生成 SDK；无数据库或本地数据迁移。
- 兼容性：未命中规则的模型与现在完全一致（包括 `input < context` 的模型水位公式）；命中模型会更早触发自动压缩并在 `ContextWatermark` 中显示更小的窗口，属于预期行为变化。既有会话无需改写，下一次水位计算即使用收紧后的窗口。
- 上游来源：`ba07d23b2cced30fb557a273a1b1ea039298d85f`（#69198）、`2d3a8027410bd3a508c22e4d187d7ed0434d62b9`（#70839）。
