# Tasks

## 1. 权限求值接入引导门

- [ ] 1.1 `packages/core/src/permission.ts`：`PermissionV2` 注入 `PluginBoot.Service`，在 `evaluateInput` 会话存在性校验之后、`agents.resolve` 之前等待 `pluginBoot.ready`，并在 `PermissionV2.node` 声明 `PluginBoot.node` 依赖
- [ ] 1.2 `packages/core/test/` 新增确定性回归测试：模拟引导批未提交时 `permission.ask` 阻塞等待，放行后按已提交规则返回 `ask`，且会话不存在时快速返回 `NotFoundError`

## 2. 验证与收尾

- [ ] 2.1 在 `packages/core` 运行权限与插件相关单测及 `bun typecheck`，在 `packages/opennovel` 运行 `bun typecheck`，并对改动文件运行 oxlint
- [ ] 2.2 在 `packages/opennovel` 运行 HttpApi 练习器（coverage 与 effect 的 permission 场景）确认通过；自查无冗余、无用代码引入
- [ ] 2.3 收集实现提交写入 `## Implementation Commits`，合并推送后确认 GitHub Actions 全绿，并关闭 issue #35

## Workflow follow-up

- 分支 `permission-boot-readiness`，提交带 `OpenSpec-Change: permission-boot-readiness` trailer
- 实现提交 → 记录提交 → `openspec validate permission-boot-readiness --strict` → 同步 `plugin-boot-readiness` 主规格 → 归档 → ff-only 合并 main → 推送并等待 CI 全绿 → 删除本地/远端分支并 prune → 评论并关闭 issue #35
