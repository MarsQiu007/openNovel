# Tasks

## 1. 共享快照 Schema 与活跃工作采集

- [x] 1.1 在 `packages/schema/src/session-compaction-work.ts` 定义 `SubagentEntry` / `BackgroundEntry` 共享 Schema（含 id、agent、title、running/idle 状态与 shell 类型），供事件 data 与核心渲染共用；补合法、缺省、非法形状的编解码测试，并在 `packages/schema` 运行 `bun typecheck`。
- [x] 1.2 新增 `packages/core/src/session/compaction-live-work.ts`：上限常量、`collect` 与纯渲染函数；把 `render` 放进不依赖 `SessionStore` / `BackgroundJob` / `SessionExecution` 的纯叶子模块（或仅 type import），供 `watermark-core` 单独引用。`collect` 用 `SessionStore.list` 取直接未归档子会话，用 `SessionExecution.active` 或 running `BackgroundJob.runningBackground` recovery（含嵌套 subagent 的 `parentSessionID` / `childSessionID` 与 shell 的 `sessionID`）判 running；按记录 `time.updated` 降序、idle 最多 10、总 20；本会话非 subagent 后台作业最多 20 条且命令截断 200 字符。写测试覆盖直接执行中的子会话、嵌套子代理/shell、归档与孙级排除、上限、空列表与截断，运行通过。
- [x] 1.3 确认 `SessionRunner` 层可读取 `SessionExecution.Service.active`（与同层 `SubagentArchive` 的既有依赖方式一致），并核对 `time.updated` 只是记录更新时间；若层装配失败，改为由更高层注入 active 查询函数并记录方案变更。
 
## 2. 落定采集与 durable 持久化

- [x] 2.1 给 `SessionCompaction.make` 的依赖加入由 runner 注入的采集函数；在 `SessionRunner` 层注入 `SessionStore`、`BackgroundJob` 与 `SessionExecution.active`（补齐相应 node deps）。前台 `compactAfterOverflow` 与 `applyCandidate` 都在发布 `Compaction.Ended` 前以落定当时状态采集；在 `packages/core/test/session-compaction.test.ts` 覆盖候选生成后才新建 subagent 的应用时刷新，运行聚焦测试。
- [x] 2.2 在 `packages/schema/src/session-event.ts` 的 `Compaction.Ended` data 增加可选 `subagents` / `background` 字段（durable payload），compaction 发布时填写，不得只放在 `publish` 的 options.metadata（它不进入 durable log）。在 `packages/core/src/session/compaction-state.ts` 的 completed 分支把事件 data 的两字段合并进消息 metadata，不覆盖其他键，终态幂等。
- [x] 2.3 补 durable 回路测试：从 durable event log 的 `readAggregate` / replay（必要时含 workspace history 同步）读回后，消息 metadata 与 provider 检查点仍含列表；旧 Ended 与旧消息无字段时行为不变。检查 metadata 大小受上限约束、不含作业输出或对话正文；完成无用代码自检（新增导出是否被引用、只服务死代码的 import 等），并说明现有 `shell` Recovery 分支为何保留。确认不新增 job 类型或工具。
- [x] 2.4 因 `SessionEvent` 是共享契约，按仓库规则在 `packages/client` 执行 `bun run generate` 并核对 `check:generated` 与 `packages/protocol/openapi.json` 等生成差异（若有），记录是否提交生成物。

## 3. 检查点投影、水位与验证

- [x] 3.1 在 `packages/core/src/session/runner/to-llm-message.ts` 的 compaction 分支中，于 `<summary>…</summary>` 之后、最近原生消息之前追加 `<subagents>` 与 `<background-work>` 块及“列表比摘要新”的固定说明；只在有合法 metadata 列表时追加，解码失败按无列表处理；不新增 `Message.system` 或额外回合。用 `to-llm-message` 单测覆盖渲染顺序、说明文本、旧检查点逐字不变与 `recentStartID` 顺序。
- [x] 3.2 在 `packages/core/src/session/watermark-core.ts` 的 `estimateMessage` 的 compaction 分支，用与投影相同的渲染文本把活跃工作列表计入 `estimateText`；补“客户端水位包含列表”“客户端水位与自动压缩阈值的列表估算一致（保留 legacy 上界兜底）”的测试，并确认 `recentStartID` 的原生尾部没有被重复计入。
- [x] 3.3 运行 `packages/core` 的 compaction、message-updater、to-llm-message、watermark 聚焦测试与集成测试；确认 provider 请求只在检查点内追加一个列表块（随检查点出现在后续请求直到下一次压缩），消息数与工具调用数不变。
- [x] 3.4 运行 `openspec validate compaction-live-work --strict`，在 `packages/schema` 与 `packages/core` 运行 `bun typecheck`、oxlint（含包级）与无用代码自检，确认全部通过。

## Implementation Commits

- `edced31728` `feat(core): 压缩检查点保留活跃工作快照`

### 归档后收尾修复

- `db4437fdd` `fix(core): 压缩活跃工作快照排除内部归因会话` —— fork 特有的 `tool-insight` organize 内部后台会话也带 `parentID` 且运行期间未归档，会被误列为 `running` subagent 暴露给模型；`collect` 排除带 `SessionPurpose` 标记的内部会话（上游无此机制），补全 design D4 要求的 `WORK_NOTE` 字段/状态解释，同步主 spec 与回归测试

## Workflow follow-up

- 实现提交的 message body 记录 `Ported-from: c9afad62068201f61c4d12ddac5cedbfe7e33808` 与 `Ported-from: fc932c8cc17b4fe9120c5d5fa2b24de9ec6b6f06`，footer 记录 `OpenSpec-Change: compaction-live-work`。
- 提交计数：`Implementation Commits` 原实现提交 1 条，归档后收尾修复 1 条（共 2 条实现类提交；记录更新自身、合并 `origin/main` 与归档目录移动提交不计入）。
- 本地验收状态：本 change 原于 2026-12-25 提前归档（原「完成人工冒烟后…归档并合并」为归档前旧表述）。2026-12-25 已补齐全部本地推送前 CI 等价门禁、全量回归与自动化端到端冒烟（用户委托代理完成全部收尾，自动化冒烟覆盖代替人工点击冒烟），主 specs 已同步且 `openspec validate --specs --strict` 121/121 全绿、本 change 通过 `validate --archived`。明细见 `## 验收记录`。
- 唯一外部遗留（需用户本人 GitHub 凭据）：推送 `main` 到远端并确认远端 CI `generate` / `typecheck` / `test` 全绿。本机 `gh` token 失效（HTTP 401）、无 SSH 私钥与 git HTTPS 凭据，且 `github.com` DNS 污染；本地已 merge 最新 `origin/main` 且未 rebase，已登记提交 hash 保持不变。运行 `powershell -NoProfile -ExecutionPolicy Bypass -File "$env:USERPROFILE\opennovel-finish-push.ps1"` 可自动经本机 Clash 系统代理（默认 `127.0.0.1:7897`，无需修改 hosts）完成网页登录（失败可粘贴 PAT）与推送，并轮询远端 CI 至全绿。

## 验收记录

- 工具链与环境：Bun `1.3.14`（对齐 `packageManager`），按 CI Windows `setup-bun` 参数 `--linker hoisted --frozen-lockfile` 干净重装依赖（`bun.lock` 与 HEAD 零差异）；本机无 Python/MSVC 且零引用未使用的 `tree-sitter-powershell` 原生包，安装脚本以 `--ignore-scripts` 跳过，实际运行依赖（含 `rg.exe` 本地二进制）已验证可用。
- 全量 typecheck（同 CI）：根 `bun turbo typecheck --concurrency=1` → **31 successful / 31 total，exit 0**（零缓存命中）。
- 生成物门：`packages/client` `bun run check:generated` 通过；根 `bun ./script/generate.ts` 后 44 个 client/sdk 生成文件 clean-filter blob hash 与 HEAD **0 差异**（本 change 的 `Session.CompactionWork.*` / `Compaction.Ended` 生成物完整一致）。
- HttpApi exerciser（coverage 模式）：`--mode coverage --fail-on-missing --fail-on-skip` → `pass=348 fail=0 skip=0 missing=0`，exit 0。
- `node-runtime` CI job：3 个 bundle 条件校验 + `node --test` → **9 pass / 0 fail**。
- 全量单测（受影响包闭包逐包串行真跑，`OPENNOVEL_TEST_SKIP_HEADLESS_BROWSER=true` 同 CI Windows）：CI 7 个测试任务包中 `app`（unit 1091 + browser 47）、`client`（16）、`core`（1527 pass / 0 fail，188 文件）、`novel-store`（375）、`session-ui`（102）、`ui`（12）均 0 失败；`opennovel` **148 文件全部覆盖**，仅基线 `98f19a3775` A/B 对照已证明同样失败的 `workspace.test.ts` 2 条既有本地环境用例失败（基线与当前均 `0 pass / 2 fail` 同签名），分片 3 的 `httpapi-sdk` fake LLM 单跑已通过。额外超 CI 跑的 `schema`（42/42）、`llm`（320 pass/0 fail）、`server`（250/250）、`protocol`（2/2）全绿；`plugin` 与 `sdk-next` 的非零失败经基线 A/B 证明既有且不在 CI `turbo test` 任务内，未改动无关测试。
- OpenSpec 校验：主 spec `session-context-compaction` `--type spec --strict` valid；全仓 `openspec validate --specs --strict` **121 passed / 0 failed**；本归档 change 通过 `validate --archived`。
