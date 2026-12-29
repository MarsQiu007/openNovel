# Tasks

## 1. 中断清理补发权限撤回事件

- [x] 1.1 修改 `packages/core/src/permission.ts` 的 `assert` 清理逻辑：`pending.delete` 返回 true 时发布 `PermissionV2.Event.Replied`（`reply: "reject"`），正常回复不重复；在 `packages/core/test/permission.test.ts` 覆盖「中断后 list 为空并收到 replied」「正常 reply 只发一条」「旧请求撤回后新请求可回复」，运行 `bun test test/permission.test.ts` 通过。
- [x] 1.2 在 `packages/core` 运行 `bun test test/permission.test.ts test/permission-judge.test.ts test/permission-policy.test.ts`、`bun typecheck`，并对 `packages/core/src/permission.ts`、`packages/core/test/permission.test.ts` 运行 `bun run lint --`，确认通过。

## Implementation Commits

- `0a195ec4e2` `fix(core): 中断权限等待时撤回待审批请求`

## Workflow follow-up

- 用户验收后同步主 specs、记录 Implementation Commits、归档、ff 合入 `main` 并清理分支。
