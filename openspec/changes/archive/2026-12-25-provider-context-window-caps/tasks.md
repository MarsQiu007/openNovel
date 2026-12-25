# Tasks

## 1. 目录窗口变换与规则

- [x] 1.1 在 `packages/core/src` 增加纯函数 `inputWindow(limit)`：两项都存在时取 `Math.min`，只有一项取该项，否则 undefined；单元测试覆盖两项、仅 input、仅 context、input > context，以及 cap 后 `context=432_000, input=1_000_000` 时仍返回 432,000。明确该 helper 只用于 cap 判定，不接入 `watermark.ts` / `compaction.ts` 的窗口读取。
- [x] 1.2 新增 `packages/core/src/plugin/provider/claude-context-caps.ts`：对全 provider 的 Claude family 在 `inputWindow(limit) > 432_000` 时把 `limit.context` 设为 `Math.min(limit.context, 432_000)`，保留 input/output/cost；注册进 `ProviderPlugins`（`ModelsDevPlugin` 之后、`ConfigProviderPlugin` 之前）。补测试覆盖 1M、200k、已声明 400k input、input>context 不放大、cap 后幂等、非 Claude、以及用户显式配置覆盖。
- [x] 1.3 新增 `packages/core/src/plugin/provider/openai-context-caps.ts`：只在 `provider.id === "openai"` 应用 OAuth 或 API ID 匹配 `^gpt-\d+(?:\.\d+)?-(sol|terra)\b` 的 cap 规则（用 `api.id` 匹配，GPT-6.1+ 500,000、Astra/pre-6.1 272,000）；其他 GPT 与 provider 按 `family`/`id`/`api.id` 识别并取 `cost` 中所有高于 base 涨价档位（含 cache 价）的最小 `tier.size`；只在下限更小时改 `limit.input` 与 `limit.context = Math.min(原 context, input + output)`。补测试覆盖登录/未登录、Sol/Terra 无凭据、登录后 OpenRouter 不走官方规则、官方 provider 无登录非 Sol/Terra 走价档、无档位、乱序/便宜大档、family 缺失、mode 变体 api.id。
- [x] 1.4 为内置 provider 插件增加只读凭据读取（参考上游 `storedCredential`，不调用会刷新并写回的 `connection.resolve`，只判定是否 OAuth；读取失败按未登录），并订阅 `Integration.Event.ConnectionUpdated`（filter openai）触发 `ctx.catalog.reload()`。补测试覆盖登录/登出后 cap 立即生效与回退、仅有配置 apiKey 时 Sol/Terra 仍按 api.id 收紧、OAuth 与 key 同时存在沿用现有 active 选择。若只读读取需要扩展 internal 依赖，同步更新依赖列表且不扩大公开 plugin API。
- [x] 1.5 核对两个插件只改 `limit`，不改模型 ID、价格、输出上限与其他 provider 模型；确认 legacy `/api/provider` 与 model tooltip 的展示不在本变更范围；在 `packages/core` 运行插件聚焦测试并核对无公共类型变化（若有则按规则处理生成物）。

## 2. 水位与压缩使用生效窗口

- [x] 2.1 补目录变换 → 已导出的模型构建路径（`SessionRunnerModel.fromCatalogModel` / runner resolve）→ `SessionWatermark` `window` 的集成测试，以及 `SessionCompaction.thresholdExceeded` 测试，证明 `ContextWatermark`、自动压缩与后台候选都读取收紧后的 `limit.context`；用 fork 自己的 `window - max(buffer, output)` 公式断言，不照抄上游 367,200。
- [x] 2.2 补“未命中规则且 `limit.input < limit.context` 的模型水位保持既有公式”的回归测试；验证用户显式模型配置覆盖仍按既有优先级生效；覆盖登录切换后重新变换无陈旧缓存。
- [x] 2.3 完成标准自检：检查未引入同类、冗余、无用代码（新增长期无引用的导出、只服务死代码的 import、从未被消费的查询通道）；在 `packages/core` 运行 `bun typecheck` 与包级 `oxlint`；运行 `openspec validate provider-context-window-caps --strict`，确认全部通过。
- [x] 2.4 按 `AGENTS.md` 测试节奏执行聚焦测试与全量回归并记录（原归档时漏勾且提前归档；2026-12-25 收尾已补齐全量回归与自动化端到端冒烟，明细见 `## 验收记录`）。

## Implementation Commits

- `8ea3aba19d` `feat(core): 按官方压缩点收紧模型上下文窗口`

### 归档后收尾修复

- `d0b0999a1` `fix(core): 修正 Claude 小输入窗口收紧与 OpenAI cap 容错` —— Claude 声明更小 `limit.input`（如 context=1M、input=400k）时原规则因 `inputWindow<=432k` 跳过 cap，但 fork 水位与压缩预算只读 `limit.context`，触发线远超输入上限；改为 `limit.context` 同步收紧到 `min(原 context, 432k, input+output)`（上游靠 `calculateCeiling` 读 `inputWindow` 规避，fork 不能照搬跳过条件）。同时补齐 design D3 承诺但未实现的容错：`signedIn` 凭据读取失败（含 defect）按未登录降级并保留中断，`ConnectionUpdated` 单次 reload 失败不再终止订阅；同步主 spec 与 3 个新/扩测试。另说明：实现 `methodIDs` 含上游 legacy `chatgpt-token-sharing`（fork 自身只注册 browser/headless，多列不改变识别结果），归档 design D3 文字只写了两项。

## Workflow follow-up

- 实现提交的 message body 记录 `Ported-from: ba07d23b2cced30fb557a273a1b1ea039298d85f` 与 `Ported-from: 2d3a8027410bd3a508c22e4d187d7ed0434d62b9`，footer 记录 `OpenSpec-Change: provider-context-window-caps`。
- 提交计数：`Implementation Commits` 原实现提交 1 条，归档后收尾修复 1 条（共 2 条实现类提交；记录更新自身、合并 `origin/main` 与归档目录移动提交不计入）。
- 本地验收状态：本 change 原先在人工冒烟与全量回归完成前提前归档；2026-12-25 已补齐全部本地推送前 CI 等价门禁、全量回归与自动化端到端冒烟（用户委托代理完成全部收尾，自动化冒烟覆盖代替人工点击冒烟），主 specs 已同步且 `openspec validate --specs --strict` 121/121 全绿、本 change 通过 `validate --archived`。明细见 `## 验收记录`。
- 唯一外部遗留（需用户本人 GitHub 凭据）：推送 `main` 到远端并确认远端 CI `generate` / `typecheck` / `test` 全绿。本机 `gh` token 已失效（HTTP 401 且 refresh 失败）、无 SSH 私钥与 git HTTPS 凭据，且 `github.com` DNS 污染到不可达 IP；本地已 merge 最新 `origin/main`（含 `v0.1.15` 版本号提交）且未 rebase，已登记提交 hash 全部保持有效。直接运行 `powershell -NoProfile -ExecutionPolicy Bypass -File "$env:USERPROFILE\opennovel-finish-push.ps1"` 可自动经本机 Clash 系统代理（默认 `127.0.0.1:7897`，无需修改 hosts）完成网页登录（失败可粘贴 PAT）与推送，并轮询远端 CI 至全绿。

## 验收记录

- 工具链与环境：Bun `1.3.14`（对齐根 `packageManager`），按 CI Windows `setup-bun` 参数以 `--linker hoisted --frozen-lockfile` 干净重装依赖（`bun.lock` 与 HEAD 零差异）。本机无 Python/MSVC 编译链，`tree-sitter-powershell` 无预编译包但在全仓源码/测试中零引用，故安装阶段用 `--ignore-scripts` 跳过原生脚本编译；实际运行依赖（含 `rg.exe` 本地二进制）已验证可用。
- 全量 typecheck（同 CI `typecheck.yml`）：仓库根 `bun turbo typecheck --concurrency=1` → **31 successful / 31 total，exit 0**（零缓存命中全新执行）。
- 生成物门（同 CI `generate.yml` 与 `client` `check:generated`）：`packages/client` 运行 `bun run check:generated` exit 0；根运行 `bun ./script/generate.ts` exit 0，`packages/client/src/generated`、`packages/client/src/generated-effect` 与 `packages/sdk` 下 44 个生成文件的 clean-filter git blob hash 与 `HEAD` **0 差异**。
- HttpApi exerciser（coverage 模式）：在 `packages/opennovel` 运行 `bun run script/httpapi-exercise.ts --mode coverage --fail-on-missing --fail-on-skip` → `pass=348 fail=0 skip=0 missing=0`（`extra=9` 为脚本自带 `fallback.notFound` 探针），exit 0。`auth`/`effect` 两模式 CI 仅 Linux 运行（`test.yml` 注明 bun-pty FFI 在 Windows 失败）。
- `node-runtime` CI job：3 个 `bun build --target=node` bundle 条件校验（含 `setReturnArrays`、不含 `bun:sqlite`）+ `node --test`（Node v24.24.0）→ **9 pass / 0 fail**。
- 全量单测（受影响包反向依赖闭包从各包目录串行真跑，非缓存回放，`OPENNOVEL_TEST_SKIP_HEADLESS_BROWSER=true` 同 CI Windows；经 `turbo test --dry=json` 核实 CI `turbo test` 仅含 7 个测试包任务）：
  - CI 7 个测试任务包：`app` unit **1091 pass / 0 fail**（134 文件）+ browser **47 pass / 0 fail**（13 文件）；`client` **16/16**；`core` **1527 pass / 0 fail**（1541 用例、188 文件全跑）；`novel-store` **375/375**；`session-ui` **102/102**；`ui` **12/12**；`opennovel` **148 个测试文件全部覆盖**。
  - `opennovel` 内部 3 条曾失败用例归因（均非本次 diff 引入）：
    1. `workspace.test.ts` 的 `sync history sends...` 与 `SSE sync events...`：零并发单文件复跑仍失败，同机 A/B 对照在基线 `98f19a3775`（已查证远端 `generate`/`typecheck`/`test` CI 全绿）与当前 `main` 上均为 `0 pass / 2 fail` 且签名一致；本次 diff 未改动 workspace 同步代码或 `session.next.updated.1` schema。
    2. `httpapi-sdk.test.ts` `matches generated SDK prompt streaming through fake LLM`：分片内本机轮询窗口超时，当前 `main` 零并发单独复跑通过（1 pass / 0 fail，exit 0；本机单条耗时约 11.2s）。
  - 额外超 CI 任务清单执行：`schema` 42/42、`llm` 320 pass / 0 fail、`server` 250/250、`protocol` 2/2 全绿；`plugin`（18 pass / 2 fail）与 `sdk-next`（1 pass / 4 fail）经同机基线 `98f19a3775` A/B 对照失败数与错误签名完全相同（既有失败，且均不在 CI `turbo test` 任务列表中，按「不修改无关测试」规则未改动）。
- OpenSpec 校验：主 spec `session-context-compaction` 通过 `openspec validate session-context-compaction --type spec --strict`；全仓 `openspec validate --specs --strict` **121 passed / 0 failed**（4 个历史 spec 占位 Purpose / 超长需求告警已在独立提交清理）；本归档 change 通过 `openspec validate --archived`（2026-12-25 三个归档 change 均通过）。
