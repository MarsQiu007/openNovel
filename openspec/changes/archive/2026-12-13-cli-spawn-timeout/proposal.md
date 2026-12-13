# Proposal

## Why

CI `test` workflow 的 `unit (windows)` 在 `@opennovel-ai/opennovel:test` 分片下存在已立案的冷启动超时误红（issue #36）：

- run `48952565438`（job `150563006867`，提交 `f52d15d2c5`）：`packages/opennovel/test/cli/stats.test.ts:8`「汇总 run 创建的会话并按模型分组」失败，签名 `[opennovel] expected exit 0, got -1 after 30529ms`，子进程 stderr 为 `Error: Timed out`。
- 前一提交 `4eebc8b05f` 同 job 约 10 分钟前刚全绿；当次 diff 不涉及任何 CLI 启动或子进程运行时路径；本地同代码复跑通过（单个子进程耗时约 12s）。
- 根因：`packages/opennovel/test/lib/cli-process.ts` 的 `spawn` 默认 `timeoutMs = opts?.timeoutMs ?? 30_000`。所有 CLI 子进程（`run`、`stats`、`session`、`export`、`--help`、`serve`）都要经 `bun run --conditions=browser src/index.ts` 冷启动完整的插件与 Effect 服务图；在 Windows runner 上叠加 `turbo test` 多包并行与 4 分片并发时，30s 仅约为本机空闲耗时的 2.5 倍，余量不足。
- 同类隐患：`serve()` 的 `readyTimeoutMs` 默认仅 15s，走的也是同一条 CLI 冷启动链；`help-snapshots.test.ts` 以 `concurrency: 8` 同时冷启动 8 个完整 CLI 进程，在 4 vCPU 的 Windows runner 上会进一步放大 CPU/磁盘争抢。

## What Changes

- **Windows 默认子进程超时对齐冷启动 P99**：`cli-process.ts` 中 `spawn` 的默认 `timeoutMs` 在 Windows 上由 `30_000` 提升至 `60_000`（非 Windows 保持 `30_000`）；显式传入 `opts.timeoutMs` 时仍优先使用调用方值。`run` 经 `spawn` 自动继承该预算。
- **`serve` 就绪等待预算对齐**：`serve()` 的默认 `readyTimeoutMs` 在 Windows 上由 `15_000` 提升至 `30_000`（非 Windows 保持 `15_000`），仍小于 `serve-process.test.ts` 的 60s 用例总预算，超时时保留带 stderr 尾部的诊断信息。
- **降低 Windows 帮助快照并发争抢**：`help-snapshots.test.ts` 的 `Effect.partition` 并发度在 Windows 上由 `8` 降为 `4`（非 Windows 保持 `8`），与 GitHub Windows 标准 runner 的 4 vCPU 匹配。
- **验证**：`packages/opennovel` 包级 `bun typecheck` 与 oxlint 通过；CLI 测试目录全量通过；推送后 CI `unit (windows)` 不再出现 30s 冷启动超时签名，全绿后关闭 issue #36。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

（无。本变更只调整测试夹具的子进程超时预算与测试并发度，不改变任何 spec 级产品行为；`.openspec.yaml` 设置 `skip_specs: true`，先例 `archive/2026-10-15-unit-flake-hardening`、`archive/2026-11-14-mcp-stdio-flake`。）

## 非目标

- 不修改 CLI 生产启动路径、插件加载或 Effect 服务图（不做生产侧冷启动性能重构）。
- 不修改 Linux / macOS 的超时预算与并发度，不掩盖真实死锁（超时仍保留，仅放宽 Windows 冷启动上限）。
- 不改动各 CLI 测试的功能断言、快照内容或测试分片配置。
- 不治理其他测试家族的 flake（如 HttpApi 练习器问题另案处理）。
- 不改公开 Protocol / Server HttpApi → 无需重新生成 SDK；无 locale 文案变更。

## Impact

- **packages/opennovel**（仅测试代码）：`test/lib/cli-process.ts`（`spawn` 默认 `timeoutMs`、`serve` 默认 `readyTimeoutMs`）、`test/cli/help/help-snapshots.test.ts`（Windows 并发度）。
- CI：`unit (windows)` 的 CLI 子进程冷启动误红消除；常态下子进程完成即返回，不增加绿跑耗时；仅在真实挂死时 Windows 失败反馈最晚延后 30s。
- 无数据兼容影响，无生产运行时行为变更。
