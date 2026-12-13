# Design

## 1. 根因链复核

- **规则本身无缺陷**：`AgentPlugin` 为 `build` 注册 `{ action: "read", resource: "*.env", effect: "ask" }`，`Wildcard.match(".env", "*.env")` 为 `true`；`evaluate` 采用 `findLast`，命中即 `ask`，且显式 `ask` 规则优先于 `PermissionPolicy` 默认表。
- **竞态窗口来自 `State.batch` 的延迟提交**：`PluginInternal` fork 执行 `State.batch(...)`，依次注册 `ConfigReferencePlugin`、`AgentPlugin`、`CommandPlugin`、`SkillPlugin`、`ModelsDevPlugin`、`ConfigAgentPlugin` 等 transform；`AgentV2.reload` 在批末执行 `materialize()`，需等待所有 transform（含 `ConfigAgentPlugin` 的异步配置发现与读取）完成后才 `commit(next)`。在 `startImmediately: true` 的 fork 让出执行权后、批末 commit 前，`AgentV2.state` 仍是 `{ agents: new Map() }`。
- **权限链漏接 `PluginBoot`**：`PermissionV2.evaluateInput` 在 `sessions.get` 之后立即 `agents.resolve(input.agent ?? session.agent)`。一旦落入上述窗口，`agent` 为 `undefined`，`rules` 取 `missingAgentPermissions = [{ action: "*", resource: "*", effect: "deny" }]`，`denied()` 直接返回 `outcome: "deny"`，HTTP 层输出 `effect: "deny"`。
- **为何定向跑通过、全量偶发**：练习器每个场景都新建独立 tmpdir 与 location 层，`seedSession` 的 HTTP 往返通常足以让引导批完成 commit；定向运行时模块缓存已热、磁盘竞争小，窗口几乎不暴露；全量运行在高负载 Windows 机器上 I/O 与 GC 抖动放大窗口，首个权限请求即可能抢跑。

## 2. 修复方案

在 `packages/core/src/permission.ts`：

1. 引入 `PluginBoot`，在 `PermissionV2` 层构建中 `const pluginBoot = yield* PluginBoot.Service`。
2. 在 `evaluateInput` 中，先 `sessions.get(input.sessionID)` 校验会话存在（不存在立即返回 `SessionV2.NotFoundError`，不在引导门上无谓等待，与 `SessionRunner` 的归属校验先行原则一致），随后 `yield* pluginBoot.ready`，再执行 `agents.resolve(...)` 及后续规则求值。
3. 在 `PermissionV2.node` 的 `deps` 中加入 `PluginBoot.node`。

## 3. 关键权衡与安全性

- **无循环依赖**：`PluginBoot.node` 为叶子节点（`deps: []`）；`PermissionJudge.node` 与 `SessionRunnerModel.node` 已依赖它。
- **无死锁**：`PluginInternal` 引导批内的插件仅注册 `State.transform`，不调用 `PermissionV2.ask/assert`（`host.ts` 的 `askPermission` 仅在工具执行期触发）；即使引导批失败，`Effect.onExit(() => pluginBoot.release)` 也会放行，权限求值继续走既有失败/拒绝路径。
- **最小层图零影响**：`PluginBoot` 初始 `latch` 即为成功态，未包含 `PluginInternal` 的单元测试/嵌入图调用 `ready` 立即返回。
- **不在练习器侧打补丁**：该竞态在真实桌面端/CLI 首次打开项目并立即触发工具权限请求时同样可能发生，修复必须落在 core 求值入口。

## 4. 测试设计

在 `packages/core/test/` 中新增确定性回归用例（复用 `permission.test.ts` 的层装配模式，加入 `PluginBoot.node`）：

1. `boot armed` 后，先向 `AgentV2` 注册一个阻塞在 `Deferred` 上的异步 transform（模拟 `ConfigAgentPlugin` 的异步批），启动 `State.batch` 使其停留在未提交状态。
2. fork 调用 `permission.ask({ action: "read", resources: [".env"] })`，断言其在引导放行前尚未完成（未抢跑返回 `deny`）。
3. 完成阻塞 transform 并 `pluginBoot.release`，断言 `ask` 返回 `effect === "ask"`。
4. 既有 `permission.test.ts` 全部用例（未 `arm` 的 `PluginBoot`）保持通过，证明最小层图立即放行。
