# Design

## 1. 根因与边界

`packages/opennovel/test/lib/cli-process.ts` 是所有 CLI 子进程测试的唯一入口：

- `spawn(args, opts)`（`cli-process.ts:202`）：`appProc.run(command, { timeout: Duration.millis(timeoutMs) })`，默认 `timeoutMs = 30_000`，超时后由 `AppProcess` 杀掉子进程并合成 `exitCode = -1`。
- `run(message, opts)`：组装 argv 后直接委托 `spawn`，继承同一默认超时。
- `serve(opts)`（`cli-process.ts:371`）：冷启动同一 `cliEntry`，用 `readyTimeoutMs = 15_000` 等待 stdout 出现 `listening on http://...`。
- `startRun`：流式长驻句柄，无内建超时，由外层 `cliIt.live` 的用例预算约束，无需调整。

本机空闲环境下单个 `stats` 子进程已需约 12s（见 issue #36 复测记录），而 CI Windows runner 同时承受 `bun turbo test` 多包并行与 opennovel 4 分片测试进程，30s 上限会被冷启动尾延迟击穿。

## 2. 方案选择

对比三个候选方向：

1. **仅给 `stats.test.ts` 单独传 `timeoutMs: 60_000`**：治标不治本。同文件的 `run("hi")`、`session.test.ts`、`export.test.ts`、`read-only.test.ts`、`help-snapshots.test.ts` 全部走同一冷启动路径且均未传 `timeoutMs`，下一处误红只是时间问题。
2. **全平台统一提高到 60s**：可行，但 Linux runner 冷启动余量充足，统一放宽会拖慢 Linux 真实挂死用例的失败反馈。
3. **按平台区分默认值（采用）**：Windows 默认 `timeoutMs = 60_000`、`readyTimeoutMs = 30_000`，非 Windows 维持 `30_000` / `15_000`；显式传参优先级不变。

## 3. 具体改动

- `test/lib/cli-process.ts`：
  - `const timeoutMs = opts?.timeoutMs ?? (process.platform === "win32" ? 60_000 : 30_000)`
  - `const readyTimeoutMs = opts?.readyTimeoutMs ?? (process.platform === "win32" ? 30_000 : 15_000)`
  - 补充注释说明 Windows 冷启动链路与 turbo 并行负载背景，避免后续被误调回 30s/15s。
- `test/cli/help/help-snapshots.test.ts`：
  - `Effect.partition(..., { concurrency: process.platform === "win32" ? 4 : 8 })`，使 36 个 `--help` 冷启动在 Windows 上按 4 路分批，降低瞬时 CPU/IO 峰值；该用例总预算 180s 足以覆盖分批耗时。

## 4. 验证策略

- 静态检查：`cd packages/opennovel && bun typecheck`、根目录 `bun x oxlint` 检查改动文件。
- 定向回归：`cd packages/opennovel && bun test test/cli/stats.test.ts test/cli/help/help-snapshots.test.ts test/cli/serve/serve-process.test.ts test/cli/session.test.ts test/cli/export.test.ts test/cli/agent.test.ts test/cli/smokes/read-only.test.ts`。
- 远端终验：合并推送后确认 `unit (windows)` 与 `unit (linux)` 全绿。
