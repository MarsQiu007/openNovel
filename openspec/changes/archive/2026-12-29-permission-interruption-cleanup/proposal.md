# Proposal

## Why

当等待用户授权的工具被中断或取消（典型场景：`code_mode` 60 秒超时取消其内部 `deduplicate_relationships` 的权限等待）时，`PermissionV2.assert` 的清理只从 pending 集合删除请求，不发送 `permission.v2.replied` 事件。前端只在收到该事件时移除权限面板，于是旧请求永久留在界面；之后同一会话出现的新有效请求会被旧请求挡在前面。点击旧面板向服务器回复过期 ID 返回 404 `PermissionNotFoundError`，界面显示「请求失败 [object Object]」，而真正有效的权限请求无法被回复，会话卡死。

## What Changes

- 在权限等待的清理阶段，如果该请求仍在 pending 集合且等待被中断，发布现有的 `permission.v2.replied`（`reply: "reject"`）事件并从 pending 移除，让前端按现有 reducer 移除权限面板。
- 正常回复（`once` / `always` / `reject`）仍走原路径，不重复发送撤回事件；中断清理绝不授予权限或修改保存的规则。
- 新增回归测试覆盖：中断后 pending 为空且发出 replied 事件；随后同一会话的新权限请求仍可正常列出并被回复。

## Capabilities

### New Capabilities

- `permission-request-lifecycle`: 待审批权限请求的生命周期——等待被中断时必须撤回客户端上的待审批提示。

## Impact

- `packages/core/src/permission.ts` 与 `packages/core/test/permission.test.ts`。
- 复用既有 `permission.v2.replied` 事件与前端现有 reducer，不改 Protocol、SDK 生成产物或权限判定规则。

## 非目标

- 不调整权限策略、LLM 裁判、保存的 allow 规则或用户回复语义。
- 不把被中断的请求视为允许，也不执行被取消的工具。
- 不新增事件类型、不改前端审批交互或其他暂停面板。
