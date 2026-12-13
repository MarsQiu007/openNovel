## ADDED Requirements

### Requirement: 权限求值读取 agent 规则前必须等待引导门放行

`PermissionV2` 在解析会话 agent 及其权限规则（`agents.resolve`）之前，MUST 先完成会话存在性校验并等待 `PluginBoot.ready` 放行，保证权限判定基于已提交的完整 agent 配置态；无引导方的最小层图默认立即通过，引导批失败落定后亦须放行并走正常求值/错误路径，不得挂死。

#### Scenario: 引导未完成时权限请求到达

- **WHEN** location 层已 arm 引导门且插件引导批尚未提交 agent 注册表
- **AND** 该 location 的既有会话收到权限求值请求（如读取 `.env`）
- **THEN** 求值在 `agents.resolve` 前阻塞于 `PluginBoot.ready`，不返回基于空注册表的误判
- **AND** 引导批提交并放行后，按已提交的 agent 规则返回判定（如 `read .env` 返回 `ask`）

#### Scenario: 权限请求指向不存在的会话

- **WHEN** 引导门尚未放行，且权限求值请求的 sessionID 不存在
- **THEN** 立即返回会话不存在错误，不等待引导门放行

#### Scenario: 无引导方的最小层图

- **WHEN** 层图未包含 PluginInternal（最小测试/嵌入场景）
- **AND** 收到权限求值请求
- **THEN** `PluginBoot.ready` 立即通过，不产生额外等待

#### Scenario: 引导批失败落定

- **WHEN** 插件引导批提交失败并触发放行
- **THEN** 权限求值从 `PluginBoot.ready` 唤醒，继续走既有规则求值与失败路径，不在门上挂死
