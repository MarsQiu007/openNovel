# Proposal

## Why

`chapter-tab-switch-focus` 合并推送后，GitHub Actions `test` 工作流的 `unit (linux)` 在 `test:browser` 阶段失败：`novel-queries-reconcile.test.ts` 在顶层将 `@/context/sdk`、`@/context/server-sdk` 与 `@opennovel-ai/client` mock 为仅含少数字段的对象，且未保留原始模块导出。Bun 按文件系统发现顺序惰性加载测试文件，Linux runner 上 `command-palette.test.ts` 排在其后加载，链接 `createServerSdkContext` 时抛出 `SyntaxError: Export named 'createServerSdkContext' not found`，导致主分支质量门失败。

## What Changes

- 在 `packages/app/test-browser/novel-queries-reconcile.test.ts` 的三个 `mock.module` 工厂中展开对应原始模块命名空间，仅覆盖测试所需字段，保留 `createServerSdkContext` 等全部真实导出，消除跨测试文件的链接污染。
- 本地以触发失败的文件顺序及完整 `./test-browser` 套件验证通过。

## Capabilities

### New Capabilities

- 无。

### Modified Capabilities

- 无。本变更仅修复测试 mock 隔离，不改变产品需求，`.openspec.yaml` 已设置 `skip_specs: true`。

## Non-Goals

- 不改动 `novel-queries-reconcile.test.ts` 的测试断言与产品运行时代码。
