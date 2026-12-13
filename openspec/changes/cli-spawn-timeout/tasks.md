# Tasks

## 1. 调整 CLI 测试夹具冷启动预算

- [x] 1.1 `packages/opennovel/test/lib/cli-process.ts`：`spawn` 默认 `timeoutMs` 改为 Windows 60s / 其他平台 30s，`serve` 默认 `readyTimeoutMs` 改为 Windows 30s / 其他平台 15s，保留显式传参覆盖并补充注释
- [x] 1.2 `packages/opennovel/test/cli/help/help-snapshots.test.ts`：`--help` 并发冷启动在 Windows 上限制为 4 路，其他平台保持 8 路

## 2. 验证与收尾

- [x] 2.1 在 `packages/opennovel` 运行 `bun typecheck` 与 oxlint（检查改动文件），确认无类型与 lint 错误
- [x] 2.2 在 `packages/opennovel` 运行 CLI 测试目录全量 `bun test test/cli`，确认全部通过；自查无冗余、无用代码引入
- [x] 2.3 收集实现提交写入 `## Implementation Commits`，运行 `openspec validate cli-spawn-timeout --strict` 通过并归档

## Workflow follow-up

- 分支 `cli-spawn-timeout`，提交带 `OpenSpec-Change: cli-spawn-timeout` trailer
- 实现提交 → 记录提交 → `openspec validate cli-spawn-timeout --strict` → 归档（`skip_specs: true`，无需同步主 specs）→ ff-only 合并 main → 推送并等待 CI 全绿 → 删除本地/远端分支并 prune → 评论并关闭 issue #36

## Implementation Commits

- `038b82ee55` test(opennovel): 放宽 Windows CLI 子进程冷启动超时预算
