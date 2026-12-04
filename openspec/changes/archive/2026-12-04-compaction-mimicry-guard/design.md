# Design

## Context

当前压缩计划已经把历史分为送入摘要器的 head 与保留原文的 recent，并计算 recent 首条消息 ID（`keepStartID`）供后台候选快照校验。但完成事件只持久化摘要和序列化 recent 字符串；历史加载又从压缩消息序号开始截断，导致原始 recent 消息虽仍在数据库中，却无法被 runner 重新选中。checkpoint 因此只能把序列化 recent 塞进一条 user 消息。

新设计复用现有 `keepStartID`，不改变 head/recent 分工、摘要输出预算或候选生命周期；仅把尾部计量改为原生体积。公开消息分页直接读取原始消息表，与 runner 的投影分离，因此原生重放不需要改变用户可见时间线。

## Goals / Non-Goals

**Goals:**

- 从 provider 上下文中消除系统生成的文本伪工具调用模板。
- 保留最近原文和工具交互结构，而非一律退化为摘要。
- 兼容旧压缩记录、后台候选、Context Epoch 和统一水位。
- 保持公共消息接口和既有数据可读性。

**Non-Goals:**

- 不保证任意模型在任何上下文中都一定正确调用工具；本变更只消除系统制造的诱导格式。
- 不修改摘要模板、队列熔断、模型选择或 provider 请求重试策略。
- 不回填旧记录的尾部边界，不迁移或重写原始消息。

## Decisions

### 1. 持久化可选尾部起点，而非保存第二份结构化消息

在 `SessionEvent.Compaction.Ended` 与 `SessionMessage.Compaction` 增加可选 `recentStartID`。前台压缩和后台候选应用都写入当前计划的 `keepStartID`；状态转换把它从事件带到消息。

原始 recent 消息已经持久化，保存首条消息 ID 即可按会话与序号重新查询，避免存储重复全文、递归消息 Schema 或额外一致性问题。字段可选，旧事件和旧消息无需迁移；序列化 `recent` 字段继续用于后续摘要输入、导出和既有客户端。

### 2. 尾部预算按原生体积计算，避免大型工具结果穿透

现有 `select` 用截断后的序列化文本估算 recent，大型工具结果、附件和结构化内容会被明显低估。原生重放后，这个估算不再安全。

`select` 为每条候选消息同时保留摘要器序列化文本与 `Token.estimate(JSON.stringify(message))` 原生保守估算；recent 的切分和累计使用后者。`plan.tailTokens` 也改用同一份原生累计值，后台候选的 `tailLimit` 校验因此与前台选择一致。配置的尾部 token 预算不变。

单条消息超过预算时允许 recent 为空，该消息仍由 head 的截断序列化文本送入摘要器。这样宁可短暂只保留摘要，也不能让大型原生结果在压缩后立即造成再次超窗。

### 3. 仅 runner 重组原生尾部，公共消息时间线不变

`SessionHistory.entriesForRunner` 在有效压缩记录带 `recentStartID` 时：

1. 按会话和消息 ID 找到起点序号；起点不存在或不早于压缩消息时视为无效。
2. 查询 `[recentStartSeq, compactionSeq)` 内的原始消息，并应用当前 Context Epoch 对旧 system 消息的排除规则。
3. 保持现有 `[compactionSeq, ...]` 查询结果，将原生 recent 插入压缩消息之后、压缩后新消息之前。

两个序号区间互不重叠，因此不会重复消息。`SessionHistory.load`、`SessionV2.messages` 和公共分页继续走原路径，不暴露 runner 的重组顺序。

原生消息直接复用 `toLLMMessages` 的既有 assistant/tool 转换，不能从序列化文本反向构造工具调用。recent 行与压缩后当前行分组解码：任一 recent 旧消息解码失败时丢弃整个 recent 组并退回仅摘要，当前行仍保持既有严格错误语义，避免旧隐藏消息升级后阻断会话。

原生 recent 恢复后，`plan` 增加无新内容保护：存在最新完成压缩时，必须至少有了一条 `seq` 更大的非 compaction 消息才允许新计划。否则第一次压缩后、原始 continuation 尚未发出前会立即重复压缩；连续 queued 操作也会反复摘要同一批 recent。新用户消息、压缩后 assistant 或新 system 更新都满足新内容条件，不改变正常后续压缩。

### 4. checkpoint 只包含摘要，旧记录安全降级

完成态 compaction 的 checkpoint 改为仅含 `<summary>`，移除 `<recent-context>` 与“serialized record”说明。新记录的 recent 由后续原生消息承担；没有 `recentStartID` 的旧记录或起点解析失败时只提供摘要。

这同时覆盖升级前已经产生的危险序列化记录，避免新代码继续注入旧伪格式。代价是旧记录丢失精确尾部细节，但摘要仍保留任务锚点；下一次新压缩会重新建立可原生重放的尾部。

### 5. 压缩是水位锚点硬边界，估算跟随实际投影

`findAnchor` 先记录最新完成态 compaction（含无 status 的旧完成记录）的 `seq`。候选 assistant 只有在 `entry.seq > compactionSeq` 时才可作为压缩后锚点；扫描到完成态 compaction 后停止。这样即使原生 recent 在逻辑数组中位于 checkpoint 之后，也不会凭数组位置误选旧 assistant。queued/running/failed/interrupted 不是历史边界，不得误伤其后的有效锚点。

compaction 的保守估算只计算摘要，不再计算序列化 recent；原生 recent 由各自消息独立估算。没有新锚点时估算完整实际投影，有新锚点时沿用既有后缀估算。

### 6. 摘要器仍可使用序列化记录，但不得进入 runner checkpoint

head/recent 序列化仍是摘要器的输入格式，摘要请求本身禁用工具，保留该格式不会制造可执行行为。后续摘要仍需要 previous recent 文本来维持上下文连续性，因此不删除 `recent` 字段。

runner 与摘要器的边界必须明确：序列化 recent 只用于摘要生成和非 provider 的导出/展示，不再进入正常对话 provider 请求。摘要正文仍按既有模板生成，本变更不增加脆弱的文本清洗或伪调用检测。

## Alternatives Considered

- **仅替换 `[Assistant tool call]` 标签或增加禁止模仿提示**：拒绝。任何普通文本调用模板都可能被模型模仿，且无法覆盖旧记录与不同模型。
- **所有压缩记录都只保留摘要**：拒绝。实现简单但会损失最近原文、精确游标和工具结果，降低长任务连续性；仅作为旧记录和异常数据的安全降级。
- **在压缩消息中保存完整结构化 recent 副本**：拒绝。会重复存储大段消息并引入递归 Schema、同步和导出问题；原始消息尚在，保存边界足够。
- **解析并执行模型输出的文本伪调用**：拒绝。会把幻觉文本变成未授权副作用，且不能修复虚构成功结果。

## Risks / Trade-offs

- **旧记录尾部细节减少**：仅摘要是有意的安全降级，避免继续注入危险格式；新压缩恢复完整原生尾部。
- **历史数组不再严格按 seq 递增**：runner 投影本来就代表逻辑上下文而非数据库存储顺序；水位以完成压缩的 `seq` 区分原生 recent 与后续新消息，不依赖数组位置。公共分页仍严格按 seq。
- **起点或旧消息异常**：所有缺失、跨会话、越界和 recent 解码失败情况统一仅摘要降级，不抛错、不阻断会话；压缩后当前消息的错误处理不变。
- **原生工具结果体积恢复**：recent 总预算仍由现有 `DEFAULT_KEEP_TOKENS` 控制，但切分与候选校验改用原生保守估算；大型消息可完全留给摘要器，原生重放不突破尾部预算。

## Verification Strategy

- 契约测试：可选 `recentStartID` 在前台、后台候选和消息状态转换中完整保留，旧事件无该字段仍可解码。
- 历史测试：摘要 → 原生 recent → 新消息顺序正确，工具调用/结果为结构类型，旧 system 消息被排除，公共消息查询不受影响。
- 预算测试：截断文本相同而原生工具结果显著更大的消息采用原生估算，超预算尾部不为原生重放选中，前后台 `tailTokens` 一致。
- 降级测试：旧记录、缺失起点、跨会话起点、越界起点和 recent 解码失败均仅摘要且不回退到序列化 recent。
- 水位测试：压缩前 usage 失效、摘要和原生 recent 不双算、新 assistant usage 恢复实测锚点、未完成压缩操作不误切锚点。
- 聚焦回归：core 的 compaction/history/runner-message/watermark 测试与 `bun typecheck`；公开 Schema 变更后重新生成 client 与 legacy JS SDK。

## Final Verification

- `packages/core` 相关 11 个测试文件共 164 个测试通过，覆盖 runner 集成、前台/后台压缩、历史重放、公共时间线、恢复与水位。
- `packages/core`、`packages/schema`、`packages/client` 的 `bun typecheck` 均通过。
- 仓库根对全部手写变更 TypeScript 文件运行 oxlint，0 error；warnings 为相关既有测试文件的既有风格问题。
- `packages/client` 与 `packages/sdk/js` 已重新生成，生成 diff 仅包含可选 `recentStartID` 及其派生类型。
- runner 集成测试额外发现并修复了无新消息时重复压缩同一原生尾部的问题；原始 continuation 与连续 queued 操作均恢复正常。
