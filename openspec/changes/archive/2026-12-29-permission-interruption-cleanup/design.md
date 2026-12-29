# Design

## Context

`PermissionV2.assert` 在 `create(request)` 之后等待 `Deferred`。等待被中断时，`Effect.ensuring` 仅执行 `pending.delete(request.id)`；而前端 `permission.replied` reducer 只在收到 `permission.v2.replied` 事件时移除 `permission` 列表条目。`PermissionV2.reply` 自己的成功/拒绝路径会先发布 `Event.Replied` 再删除 pending，因此没有这个问题。

复现中，`code_mode` 超时中断了内部 `deduplicate_relationships` 的等待；服务器 pending 已无 `per_2c16e5cc…`，但前端仍显示它。之后直接调用产生的新 pending `per_2c16f9c8…` 无法显示，因为前端取会话权限数组的第一条；对旧 ID 的回复返回 404，前端把普通对象错误字符串化为「请求失败 [object Object]」。

## Goals / Non-Goals

**Goals:**

- 权限等待被中断时撤回 pending 并通知客户端，旧面板不再残留。
- 正常回复路径的事件数量与语义不变。
- 不改变权限判定、保存规则或任一工具的执行结果。

**Non-Goals:**

- 不新增协议事件类型或修改 SDK 生成产物。
- 不调整前端审批面板的视觉和交互。
- 不处理进程关闭时的 pending（进程本身消失）。

## Decisions

### D1：在 assert 的 finally 中对仍存的 pending 发布 replied(reject)

`PermissionV2.assert` 的 `ensuring` 改为先 `pending.delete(id)`；仅当 `delete` 返回 true（说明不是正常 reply 删的）时，发布 `PermissionV2.Event.Replied`，`{ sessionID, requestID, reply: "reject" }`。发布失败不阻断中断清理。正常 `once` / `always` / `reject` 已由 `reply` 删除并发布事件，finally 的 delete 返回 false，因此不重复。

备选：新增 `permission.v2.cancelled` 事件——需要改 schema、协议与生成客户端，收益仅是语义名词，不值得；让前端在 404 时重新拉取或强制删除——需要改多个 UI 状态，且没有解决事件源不一致；均不采用。

## Risks / Trade-offs

- [撤回事件显示为 reject] → 只用于撤回过期面板；等待已经被中断，实际工具不会执行，也不会保存规则。
- [finally 中发布事件失败] → 用 catch 忽略，pending 已删除；客户端重启/刷新或后续收到新事件会重新同步。
- [同一事件被重复发布] → 仅当 `pending.delete` 返回 true 时发布，正常回复路径已先删除，不会重复。

## Migration Plan

无数据迁移。部署后已存在但未回复的权限请求在进程内存中，无法跨重启保留；修复只影响新的中断事件。当前卡住的会话可用刷新页面清掉旧前端状态，再由服务器有效请求继续；新代码下不再产生僵尸面板。
