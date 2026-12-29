# Proposal

## Why

模型把 `limit.output` 报成与 `limit.context` 相同（`kimi-code-plan-cn/k3.2-flash` 两者均为 1,048,576）时，自动压缩触发线 `context - max(output, buffer)` 被压成 0：一次普通 AI 拆章会话仅用约 5.7 万 token 就在第 4 个工具回合前触发自动压缩。摘要请求又返回了空正文，压缩失败后本轮直接结束、工作队列仍停在 active 且单元进行中，流程实际卡死。模型声明的输出上限不能全量当作每次请求都必须预留的输入空间；空摘要也不应一次失败就终结，且失败后不应让活动队列无执行者地悬挂。

## What Changes

- 统一实际安全触发点计算：模型输出预留最多占窗口一半，至少保留一半窗口供输入，避免 `output` 接近或达到 `context` 时触发线被压成 0 或过低；客户端水位、自动压缩判定与后台候选继续共用同一实现。
- 摘要首次返回空正文时与结构不符一样进入一次有界补正（nudge）；补正后仍为空或不符合约定结构才进入失败终态，仍不以空摘要替换历史。
- 自动压缩失败导致本轮无后续执行时，活动工作队列自动挂起并记录脱敏的失败原因，不再停在 active 且无执行者；恢复必须由用户显式发起，不自动重放 provider 请求。

## Capabilities

### Modified Capabilities

- `session-context-compaction`: 输出预留封顶，避免模型输出上限使自动压缩触发点归零；空摘要首次返回时允许一次有界补正。
- `agent-work-continuation`: 自动压缩失败结束回合时，活动工作队列转挂起并写明原因。

## Impact

- `packages/core`：压缩触发线/水位核心、摘要补正、runner 的自动压缩失败分支与工作队列挂起。
- 测试：`packages/core` 的 session-compaction、session-watermark、session-runner 聚焦用例。
- 不涉及 API、数据库 schema、SDK 或配置格式变更。

## 非目标

- 不改默认 buffer 的数值/百分比语义，也不调整用户显式配置的百分比阈值。
- 不改摘要模板、摘要 token 预算或提供商错误分类。
- 不按模型名写特例，也不对 provider 请求做无限自动重试。
- 不自动恢复旧会话的已失败工作队列；修复后的续跑仍走显式恢复或用户新输入。
