# Proposal

## Why

本机运行 `packages/opennovel` 的 `bun run script/httpapi-exercise.ts --mode effect` 时，`POST /api/session/{sessionID}/permission`（`v2.session.permission.create`）间歇失败：请求返回 200 且有 ID，但 `body.data.effect !== "ask"`（issue #35）。定向重跑 permission 场景可通过，全量串行在 Windows 高负载/磁盘延迟下偶发失败，CI Linux 因时序不同而全绿。

根因是权限求值与插件异步引导之间的竞态，而非 glob 匹配或练习器环境污染：

1. `PluginInternal`（`packages/core/src/plugin/internal.ts`）在层构建期 `arm` `PluginBoot` 后，通过 `Effect.forkScoped({ startImmediately: true })` 异步执行内置插件批（`AgentPlugin`、`ConfigAgentPlugin` 等）。
2. `State.batch`（`packages/core/src/state.ts`）先把所有 transform 应用到新草稿，**整批结束后才一次性 commit**；期间 `ConfigAgentPlugin` 等 transform 含异步配置/磁盘读取。在 commit 之前，`AgentV2` 注册表仍为空。
3. `SessionRunner`（`session/runner/llm.ts:236`）、`SessionRunnerModel`（`session/runner/model.ts`）与 `PermissionJudge`（`permission/judge.ts:94`）在读取 agent/catalog 前都会等待 `PluginBoot.ready`，**唯独 `PermissionV2.evaluateInput`（`packages/core/src/permission.ts:165`）直接调用 `agents.resolve(...)`**。
4. 若权限请求落在引导批 commit 之前的窗口内，`agents.resolve("build")` 返回 `undefined`，规则回落到 `missingAgentPermissions`（`* / * deny`），将本应命中 `read *.env ask` 的请求误判为硬拒绝 `deny`。

主规格 `plugin-boot-readiness` 的 Purpose 已声明「凡读取插件填充状态（agent 名册、skill 来源、模型/供应方 catalog）的消费者，必须在引导门放行之后读取，保证首个 provider turn 的系统上下文与权限判定基于完整配置态」，但权限求值入口漏接了该门。

## What Changes

- **权限求值接入引导就绪门**：`PermissionV2` 注入 `PluginBoot.Service`（`PermissionV2.node` 声明 `PluginBoot.node` 依赖），在 `evaluateInput` 完成会话存在性校验后、解析 agent 规则前等待 `PluginBoot.ready`。
- **规格补全**：在 `plugin-boot-readiness` 中新增权限求值等待引导门的可验证需求，覆盖「引导未完成时请求到达」「无引导方的最小层图」「引导批失败落定」三类场景。
- **确定性回归测试**：在 `packages/core` 新增单元测试，构造已 `arm` 且含未完成异步批的引导门，验证 `permission.ask` 在放行前不抢跑、放行后按已提交规则返回 `ask`；既有不含 `PluginInternal` 的测试图验证默认放行零等待。
- **验证**：`packages/core` 与 `packages/opennovel` 相关测试、`bun typecheck`、oxlint 通过；HttpApi 练习器（coverage / effect）通过；推送后 GitHub Actions 全绿并关闭 issue #35。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `plugin-boot-readiness`：将「读取插件填充状态前必须等待引导门」的契约显式覆盖到 V2 权限求值入口（`PermissionV2.evaluateInput`）。

## 非目标

- 不把 `PluginInternal` 改为同步阻塞层构建（保持既有的非阻塞启动与 `PluginBoot` 门闩设计）。
- 不修改 `State.batch` 的提交语义、`AgentPlugin` 的默认规则或 `PermissionJudge` 策略。
- 不为 `SessionWatermark` 等已显式容错降级的派生读模型增加阻塞等待。
- 不重构 `agent.list` 端点既有的等待/兜底逻辑（其对外行为已正确）。
- 不改公开 Protocol / Server HttpApi → 无需重新生成 SDK；无 locale 文案变更。

## Impact

- **packages/core**：`src/permission.ts`（注入 `PluginBoot` 并在 `evaluateInput` 等待 `ready`）、`test/permission.test.ts`（或新增聚焦测试文件）补充竞态回归用例。
- **packages/opennovel**：无生产代码改动；`httpapi-exercise --mode effect` 的 `permission.create` 在本机高负载下不再因引导竞态误红。
- 兼容性：`PluginBoot` 在无 `PluginInternal` 的最小/嵌入层图中默认已放行，既有调用方零等待；有 `PluginInternal` 时仅在启动后极短引导窗口内等待批提交，正常请求路径无额外开销。
