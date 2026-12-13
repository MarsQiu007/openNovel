# Tasks

## 1. 向上遍历边界规范化

- [x] 1.1 先补失败回归测试：`filesystem.test.ts` 覆盖 Windows 混用分隔符下 `findUp` / `up` / `globUp` 不越过 `stop`；`config.test.ts` 覆盖会话目录与项目根分隔符不一致时不因上级 `.novel` 触发自动装配
- [x] 1.2 `packages/core/src/fs-util.ts`：在 `findUp` / `up` / `globUp` 入口规范化 `start` 与 `stop`，使新增回归用例转绿

## 2. 练习器诊断增强

- [x] 2.1 `packages/opennovel/test/server/httpapi-exercise/index.ts`：`v2.session.permission.create` 的 `effect` 断言附带实际返回值

## 3. 验证与收尾

- [x] 3.1 在 `packages/core` 运行 filesystem 与 config 聚焦测试及包内全量 `bun test`、`bun typecheck`，并在仓库根目录对改动文件运行 oxlint；自查无冗余、无用代码引入
- [x] 3.2 在 `packages/opennovel` 运行 `bun typecheck`、HttpApi 练习器快速区间与完整 `bun run test:httpapi`（coverage / auth / effect），确认本机 Windows 下 `v2.session.permission.create` 全部通过
- [x] 3.3 收集实现提交写入 `## Implementation Commits`，运行 `openspec validate config-upward-boundary --strict` 并同步 `novel-writer-wiring` 主规格

## Implementation Commits

- `958db01712` `fix(core): 统一向上遍历路径边界防止 Windows 分隔符越界`
- `0b73094303` `test(opennovel): 权限创建练习器断言输出实际 effect 值`

## Workflow follow-up

- 验证记录：`packages/core` 聚焦测试 65/65 通过，`bun typecheck` 通过；全量 `bun test` 1483 pass，9 个失败均为本机环境限制并已单独归因复测（2 个 `npm.test.ts` 因 Arborist 默认请求 npm registry audit 超时，关闭 audit/fund 后 4/4 通过；7 个 `tool-browser.test.ts` 因本机 Playwright Chromium 进程启动挂起超时，5s 探测复现）。`packages/opennovel` `bun typecheck` 通过；HttpApi 练习器快速区间 12/12 通过，完整 `bun run test:httpapi` coverage / auth / effect 均 342/342 通过。

- 分支 `config-upward-boundary`，提交带 `OpenSpec-Change: config-upward-boundary` trailer（2 个实现提交）
- 已合并推送 main，GitHub Actions `generate` / `typecheck` / `CodeQL` / `test` 全部通过（`test` run `49069484367`，`unit (windows)` 21m18s 全绿），本地/远端临时分支已清理并 prune，已评论并关闭 issue #35
- 实现提交 → 记录提交 → `openspec validate config-upward-boundary --strict` → 同步 `novel-writer-wiring` 主规格 → 归档 → ff-only 合并 main → 推送并等待 CI 全绿 → 删除本地/远端分支并 prune → 评论并关闭 issue #35
