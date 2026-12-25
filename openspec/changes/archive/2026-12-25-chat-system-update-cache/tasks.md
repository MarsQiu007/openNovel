# Tasks

## 1. 能力 Schema、配置与生成物

- [x] 1.1 在 `packages/schema/src/model.ts` 的 `Model.Capabilities` 与 `packages/llm/src/schema/options.ts` 的 `ModelCompatibility` 增加可选 `systemUpdates` boolean；补 schema 编解码/构造测试（有值、缺省、显式 false）并在 `packages/schema` 与 `packages/llm` 运行 `bun typecheck`。
- [x] 1.2 修正 `packages/core/src/config/plugin/provider.ts` 的 capabilities 构造：以既有 capabilities 展开后再覆盖 config 的 `tools` / `input` / `output`，显式 `systemUpdates` 优先、未给出时继承当前值；补“覆盖其他能力不清除 systemUpdates / 用户显式 true、false”的聚焦测试。
- [x] 1.3 在 `SessionRunnerModel.fromCatalogModel` 的三个构造分支（`@ai-sdk/openai`、`@ai-sdk/anthropic`、`@ai-sdk/openai-compatible`）把模型 capability 传入 LLM `Model.compatibility`（保留其他 compatibility 字段；无声明且无其他字段时保持 compatibility 为 undefined），补核心接线测试；确认 `@ai-sdk/openai` 走 Responses 不受影响。本 change 不预设任何模型为 true；不新增 models.dev 字段。
- [x] 1.4 按公开契约确定路径重新生成并提交生成物：在 `packages/client` 运行 `bun run generate` 与 `bun run check:generated`，运行根 `bun ./script/generate.ts` 与 `bun ./packages/sdk/js/script/build.ts`；核对 `packages/client/src/generated`、`packages/sdk/js/src/v2/gen/types.gen.ts`、`packages/sdk/openapi.json` 与 `packages/docs/openapi.json` 含 `systemUpdates` 且无意外差异（若生成器未自动同步 docs 副本，按现有流程同步后核对一致），并运行 client/sdk 的 typecheck。

## 2. OpenAI Chat 中段系统更新协议

- [x] 2.1 在 `packages/llm/src/protocols/openai-chat.ts` 的 `lowerMessages` 中按 `request.model.compatibility?.systemUpdates === true` 分支：支持模型经 `ProviderShared.systemUpdateText` 校验纯文本后用 `joinText` 作为独立 `role: "system"` 消息发出；缺省或 false 继续现有的 `wrappedSystemUpdate` user 内容包装。补 `packages/llm/test/provider/openai-chat.test.ts` 的三态、非文本 part 报错与“上一轮以 user 结尾后新增更新时此前序列化前缀不变”测试，运行该文件。
- [x] 2.2 只对支持模型实现 tool-call 边界的 FIFO 延后队列：记录 assistant tool calls 的未结算集合，系统更新先入队，仍有待结算调用时连续 system 只入队不提前刷出；工具结果全部结算后、遇到下一个既非 tool 结果也非 system 的消息或遍历结束时按原顺序刷出。覆盖完整序列、结果不齐/缺失、多个并行 calls、连续 system（`assistant calls → S1 → S2 → tool A → tool B`）与夹在结果之间（`assistant calls → S1 → tool A → S2 → tool B`），确认不丢弃、不插入 tool call 与结果之间。在 `openai-compatible-chat.test.ts` 与 `openai-chat.test.ts` 补用例并运行。
- [x] 2.3 验证 capability=false/未声明时请求与现有输出逐字节相同（含 tool 边界不启用新队列）、`pendingImages` 的 flush 与图片顺序未受影响（补 tool 结果带图片后接 system 的 `tool → user(image) → system` 用例）、没有其他 protocol 被误改；检查无重复逻辑或未引用导出，在 `packages/llm` 运行 `bun typecheck` 与 `oxlint`。

## 3. 文档与集成验证

- [x] 3.1 更新 `packages/llm/AGENTS.md` 的 Chronological System Updates 小节与 `specs/v2/schema-changelog.md` 的相关说明（原生中段 system 不再只列 Anthropic）；核对文档与实现一致。
- [x] 3.2 用 `@ai-sdk/openai-compatible`（带 `api.url`）的目录模型 + 配置显式 `capabilities.systemUpdates: true`，经 `SessionRunnerModel.fromCatalogModel` / runner resolve 与 `LLMClient.prepare` 断言实际 Chat Completions body 为独立 system 消息；并覆盖无该声明时仍是旧包装、`@ai-sdk/openai` 的 Responses 请求不受影响。
- [x] 3.3 运行 `openspec validate chat-system-update-cache --strict`，在 `packages/schema`、`packages/llm`、`packages/core` 运行 `bun typecheck` 与受影响 `oxlint`；完成“未引入同类、冗余、无用代码”的自检（新增导出是否被引用、只服务死代码的 import），确认全部通过。

## Implementation Commits

- `7af2a41d1a` `feat(llm): 按模型能力发送中段系统更新`

### 归档后收尾修复

- `6215aa7ff` `fix(core): 模型配置 capabilities 支持局部覆盖` —— 原配置 `capabilities` 复用 `ModelV2.Capabilities` 强制同时提供 `tools/input/output` 且整块覆盖会清掉未重填的能力（如图片输入）；改为各字段可选、仅覆盖显式给出的键，只声明 `systemUpdates: true` 即可安全 opt-in；同时修正主 spec「用户显式声明能力」场景漏写 OpenAI Chat 协议前提的表述（Anthropic/Responses 模型设 true 不会走独立 system 消息）

## Workflow follow-up

- 实现提交的 message body 记录 `Ported-from: 4f19185e38779f065cc1f23d36192df27c2f1760`，footer 记录 `OpenSpec-Change: chat-system-update-cache`。
- 提交计数：`Implementation Commits` 原实现提交 1 条，归档后收尾修复 1 条（共 2 条实现类提交；记录更新自身、合并 `origin/main` 与归档目录移动提交不计入）。
- 本地验收状态：本 change 原于 2026-12-25 提前归档（原「完成人工冒烟后…归档并合并」为归档前旧表述）。2026-12-25 已补齐全部本地推送前 CI 等价门禁、全量回归与自动化端到端冒烟（用户委托代理完成全部收尾，自动化冒烟覆盖代替人工点击冒烟），主 specs 已同步且 `openspec validate --specs --strict` 121/121 全绿、本 change 通过 `validate --archived`。明细见 `## 验收记录`。
- 唯一外部遗留（需用户本人 GitHub 凭据）：推送 `main` 到远端并确认远端 CI `generate` / `typecheck` / `test` 全绿。本机 `gh` token 失效（HTTP 401）、无 SSH 私钥与 git HTTPS 凭据，且 `github.com` DNS 污染；本地已 merge 最新 `origin/main` 且未 rebase，已登记提交 hash 保持不变。运行 `powershell -NoProfile -ExecutionPolicy Bypass -File "$env:USERPROFILE\opennovel-finish-push.ps1"` 可自动经本机 Clash 系统代理（默认 `127.0.0.1:7897`，无需修改 hosts）完成网页登录（失败可粘贴 PAT）与推送，并轮询远端 CI 至全绿。
- 后续单独评估模型默认启用（非本 change 承诺，产品后续工作）：当前没有 models.dev `systemUpdates` 数据源，需用真实模型验证后再补目录能力或 overlay；V2 `fromCatalogModel` 仅把 `@ai-sdk/openai-compatible`（带 `api.url`）路由到 OpenAI Chat 协议（`@ai-sdk/openai` 走 Responses 不读 `compatibility.systemUpdates`），启用清单需按此核对。配置侧局部覆盖已就绪（只写 `capabilities.systemUpdates: true` 不会清掉 `tools/input/output`）。

## 验收记录

- 工具链与环境：Bun `1.3.14`（对齐 `packageManager`），按 CI Windows `setup-bun` 参数 `--linker hoisted --frozen-lockfile` 干净重装依赖（`bun.lock` 与 HEAD 零差异）；本机无 Python/MSVC 且零引用未使用的 `tree-sitter-powershell` 原生包，安装脚本以 `--ignore-scripts` 跳过，实际运行依赖（含 `rg.exe` 本地二进制）已验证可用。
- 全量 typecheck（同 CI）：根 `bun turbo typecheck --concurrency=1` → **31 successful / 31 total，exit 0**（零缓存命中，覆盖 `schema`/`llm`/`core`/`client`/`sdk-next`/`app` 等全部 31 个包）。
- 生成物门：`packages/client` `bun run check:generated` 通过；根 `bun ./script/generate.ts` 后 44 个 client/sdk 生成文件 clean-filter blob hash 与 HEAD **0 差异**（`Model.Capabilities.systemUpdates` 在 client/legacy SDK/OpenAPI 生成物中一致）。
- HttpApi exerciser（coverage 模式）：`--mode coverage --fail-on-missing --fail-on-skip` → `pass=348 fail=0 skip=0 missing=0`，exit 0。
- `node-runtime` CI job：3 个 bundle 条件校验 + `node --test` → **9 pass / 0 fail**。
- 全量单测（受影响包闭包逐包串行真跑，`OPENNOVEL_TEST_SKIP_HEADLESS_BROWSER=true` 同 CI Windows）：CI 7 个测试任务包中 `app`（unit 1091 + browser 47）、`client`（16）、`core`（1527 pass / 0 fail，188 文件）、`novel-store`（375）、`session-ui`（102）、`ui`（12）均 0 失败；`opennovel` **148 文件全部覆盖**（仅基线 `98f19a3775` A/B 对照已证明同样失败的 `workspace.test.ts` 2 条既有本地环境用例失败；`httpapi-sdk` fake LLM 单跑通过）；与本 change 直接相关的 `llm`（320 pass / 0 fail，含 `openai-chat`/`openai-compatible-chat`/`schema` 协议与能力测试）、`schema`（42/42）、`server`（250/250）、`protocol`（2/2）全绿。`plugin` 与 `sdk-next` 的非零失败经同机基线 `98f19a3775` A/B 证明既有且不在 CI `turbo test` 任务内，未改动无关测试。
- OpenSpec 校验：主 spec `chronological-system-updates` `--type spec --strict` valid；全仓 `openspec validate --specs --strict` **121 passed / 0 failed**；本归档 change 通过 `validate --archived`。
