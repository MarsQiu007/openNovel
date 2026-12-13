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
- 已合并推送 main，GitHub Actions `generate` / `typecheck` / `CodeQL` / `test` 全部通过（`test` run `49069484367`，`unit (windows)` 21m18s 全绿），本地/远端临时分支已清理并 prune，已评论并关闭 issue #36

## Implementation Commits

- `356078033b` `test(opennovel): 放宽 Windows CLI 子进程冷启动超时预算`
