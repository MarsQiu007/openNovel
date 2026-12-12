/**
 * 独立 `tool_insight` 插件工具（任务 3.4）：用户主动记录、补充反馈与重新整理入口。
 *
 * 用户反馈与正文例外是不同输入字段：普通反馈经白名单脱敏截断后保存，正文片段
 * 只能经 `content_exception` 字段显式提交（本地保留授权），不能把正文塞进反馈
 * 绕过白名单。新一次发生使用独立 ULID；补充既有问题沿用被补充的发生实例 ID，
 * 只有 `new_occurrence` 明确为 true 才创建新实例——补充反馈不增加出现次数。
 *
 * 动作分发（自然语言入口经 /evaluate 模板映射到这里）：
 * - record：记录一个新问题（无工具失败也可以，覆盖体验/流程问题）
 * - supplement：向既有问题追加反馈证据（按指纹定位，沿用原发生实例）
 * - reorganize：把既有问题全部证据放回 pending，交后台整理重新生成假设段落
 * - prepare_retest：构造确定性复测案例并写案例文档（只预览，不确认不执行）
 * - run_retest：系统确认后按 1–20 次在隔离临时项目中自动复测（编排引擎见 retest.ts）
 * - record_manual_result：人工验证结论留痕（只展示，不计自动通过）
 *
 * 开关未启用时显式拒绝，不静默落盘。全部写入走跨进程锁与既有非阻断纪律。
 */
import { Schema } from "effect"
import { appendEvidenceUnderLock } from "./evidence-store.js"
import {
  createContentException,
  createUlid,
  deriveEvidenceID,
  redactSummary,
  type ToolInsightEvidence,
} from "./evidence.js"
import { openToolInsightGate } from "./gate.js"
import { issueFingerprint, type ToolInsightFingerprintInput } from "./issue-doc.js"
import { ingestEvidenceIssue, readIssueMeta, requestReorganize } from "./issue-store.js"
import type { ToolInsightRetest } from "./retest.js"
import { previewFailedRecovery } from "./recovery.js"
import { listSignals, toUpgradedEvidenceFields, type ToolInsightSignal } from "./signal-store.js"
import type { ToolInsightOwnership } from "./ownership.js"
import type { FileDomain } from "../v2/effect/file.js"
import { defineTool } from "../v2/effect/tool.js"

/** 用户报告类问题的稳定指纹：无工具、用户报告场景；反馈文本不进入指纹 */
const USER_REPORT_FACTS = { tool: "", scenario: "user_report", errorCategory: "user_report" } as const

/** 信号升级的稳定事实：目标范围/类别进指纹，原文、Session 与时间不进指纹 */
function signalIssueFacts(signal: ToolInsightSignal): ToolInsightFingerprintInput {
  return {
    tool: "",
    scenario: `user_report_${signal.targetScope}_${signal.feedbackCategory}`,
    errorCategory: signal.feedbackCategory,
    fact: signal.targetScope,
  }
}

export function createToolInsightTool(deps: {
  configDir: string
  /** 与采集器共享的会话归属解析；未传入时仅保留旧测试的当前目录行为 */
  resolveOwnership?: ToolInsightOwnership["resolve"]
  file: Pick<FileDomain, "withLock">
  /** 落盘摄取成功后的整理信号：record/supplement/reorganize 都会触发后台归因队列 */
  enqueue: (fingerprint: string, sessionID?: string) => void
  /** 隔离复测编排引擎（任务 5.2-5.4）：prepare_retest/run_retest/record_manual_result 委托给它 */
  retest: ToolInsightRetest
  /** 一次确认后的失败恢复批次（缺省时 resume_failed 动作报告不可用） */
  resumeFailed?: (input?: { fingerprints?: readonly string[] }) => Promise<{
    items: Array<{ fingerprint: string; status: "organized" | "failed" | "skipped"; reason?: string }>
  }>
}) {
  return defineTool({
    description:
      "记录、补充或重新整理工具改进问题（工具改进日志）。action=record 记录新问题：无报错的繁琐操作、理解偏差、写作之外的交互问题都可以，feedback 描述用户目标与实际体验；正文片段必须用 content_exception 字段单独提交（显式同意本地保留），不能混入 feedback。action=supplement 按 fingerprint 向既有问题补充反馈，沿用原发生实例不增加出现次数，只有明确报告新一次发生时才传 new_occurrence=true。action=reorganize 按 fingerprint 触发重新整理：每次都必须经原会话系统确认，本次仅创建一次后台整理和模型请求，不形成永久授权；确认后全部证据重新生成原因假设与改进建议。action=resume_failed 恢复失败归因：可选 fingerprints 指定失败指纹集合（缺省为全部失败项），先预览数量与最大模型请求数（每项最多 2 次尝试），经当次系统确认后串行恢复，仅继续剩余 pending 证据，不重跑已整理证据。action=prepare_retest 按 fingerprint 准备确定性复测案例（只写案例文档预览，不确认不执行）。action=run_retest 按 fingerprint 在隔离临时项目中自动复测：runs 为 1–20 整数、fix_version 非空，执行前须经用户系统确认，未确认不执行任何事。action=record_manual_result 按 fingerprint 留痕人工验证结论（passed 与 fix_version 必填）。action=list_signals 只展示负反馈信号 ID、时间、目标范围、反馈类别和升级状态，不展示提示原文或附件；action=upgrade_signal 必须由用户确认后调用，把已确认信号升级为 user_report，同一信号只升级一次。signals.jsonl 不保存完整对话原文、正文、附件或敏感信息，升级反馈仍走脱敏截断和正文授权规则。全部动作都不修改任何写作数据。",
    args: Schema.Struct({
      action: Schema.Literals([
        "record",
        "supplement",
        "reorganize",
        "resume_failed",
        "prepare_retest",
        "run_retest",
        "record_manual_result",
        "list_signals",
        "upgrade_signal",
      ]).annotate({
        description:
          "record=记录新问题/supplement=补充既有问题/reorganize=重新整理既有问题/prepare_retest=准备复测案例/run_retest=确认后隔离复测/record_manual_result=人工结果留痕/list_signals=查看负反馈信号/upgrade_signal=确认后升级信号",
      }),
      feedback: Schema.optional(
        Schema.String.annotate({ description: "普通反馈文本（会被脱敏截断保存）；正文片段禁止放这里" }),
      ),
      content_exception: Schema.optional(
        Schema.String.annotate({
          description: "必要正文片段，独立于普通反馈的字段：显式同意本地保留该片段；模型使用需另行授权",
        }),
      ),
      fingerprint: Schema.optional(
        Schema.String.annotate({
          description: "supplement/reorganize/复测类动作所需的问题指纹（index.md 或问题文档可查）",
        }),
      ),
      new_occurrence: Schema.optional(
        Schema.Boolean.annotate({
          description: "supplement 专用：仅当明确是又一次新发生时才传 true（会新增出现次数）",
        }),
      ),
      runs: Schema.optional(Schema.Number.annotate({ description: "run_retest 专用：1–20 的整数运行次数" })),
      fix_version: Schema.optional(
        Schema.String.annotate({ description: "run_retest/record_manual_result 专用：非空修复版本" }),
      ),
      passed: Schema.optional(Schema.Boolean.annotate({ description: "record_manual_result 专用：人工验证是否通过" })),
      fingerprints: Schema.optional(
        Schema.Array(Schema.String).annotate({ description: "resume_failed 专用：要恢复的失败问题指纹列表；缺省为全部失败项" }),
      ),
      signal_ids: Schema.optional(
        Schema.Array(Schema.String).annotate({ description: "upgrade_signal 专用：已确认的负反馈信号 ID 列表" }),
      ),
      detail: Schema.optional(
        Schema.String.annotate({ description: "record_manual_result 专用：人工验证说明（会脱敏截断保存）" }),
      ),
    }),
    async execute(args, ctx) {
      if (
        args.action !== "record" &&
        args.action !== "list_signals" &&
        args.action !== "upgrade_signal" &&
        args.action !== "resume_failed" &&
        args.fingerprint === undefined
      ) {
        return {
          title: "tool_insight",
          output: `action=${args.action} 需要提供 fingerprint（可在问题索引 index.md 查到）。`,
        }
      }
      const ownership =
        deps.resolveOwnership === undefined
          ? { projectID: ctx.directory, directory: ctx.directory }
          : await deps.resolveOwnership(ctx.sessionID)
      if (ownership === undefined) {
        return { title: "tool_insight", output: "无法确认当前会话的项目归属：本次未记录任何内容。" }
      }
      const opened = openToolInsightGate({
        configDir: deps.configDir,
        projectDirectory: ownership.directory,
        projectID: ownership.projectID,
        warnOnce: (message) => console.warn(`[tool-insight] ${message}`),
      })
      if (opened === undefined) {
        return {
          title: "tool_insight",
          output: "工具改进日志未启用：请在设置中开启后使用。本次未记录任何内容。",
        }
      }
      const paths = opened.paths
      const file = deps.file
      const ts = Date.now()

      if (args.action === "resume_failed") {
        if (deps.resumeFailed === undefined) {
          return { title: "tool_insight", output: "当前宿主未装配失败恢复能力，本次未修改任何状态。" }
        }
        const requested = args.fingerprints === undefined ? undefined : [...new Set(args.fingerprints)]
        if (requested !== undefined && requested.some((fp) => !/^[0-9a-f]{16}$/.test(fp))) {
          return { title: "tool_insight", output: "fingerprints 含非法指纹格式：本次未修改任何状态。" }
        }
        const preview = previewFailedRecovery(paths, requested)
        if (preview.totalFingerprints === 0) {
          return { title: "tool_insight", output: "当前没有可恢复的失败归因任务。", metadata: { action: "resume_failed", total: 0 } }
        }
        const targets = preview.targets.map((target) => target.fingerprint)
        const confirmed =
          (await ctx.confirmReorganize?.({
            fingerprint: targets[0]!,
            fingerprints: targets,
            maxRequests: preview.maxModelRequests,
          })) === true
        if (!confirmed) {
          return {
            title: "tool_insight",
            output: `失败恢复未确认：${preview.totalFingerprints} 个目标（最多 ${preview.maxModelRequests} 次模型请求）均未修改，pending、整理代次与原始证据保持不变。`,
          }
        }
        const report = await deps.resumeFailed({ fingerprints: targets })
        const lines = report.items.map(
          (item) => `- ${item.fingerprint}：${item.status === "organized" ? "已整理" : item.status === "failed" ? `仍失败（${item.reason ?? "未知原因"}）` : `已跳过（${item.reason ?? "无需恢复"}）`}`,
        )
        return {
          title: "tool_insight",
          output: [`失败恢复批次完成：共 ${report.items.length} 项，原始证据与已整理历史保持不变。`, ...lines].join("\n"),
          metadata: { action: "resume_failed", items: report.items },
        }
      }

      if (args.action === "list_signals") {
        const entries = listSignals(paths)
        const body =
          entries.length === 0
            ? "当前没有负反馈信号。"
            : entries
                .map(
                  (signal) =>
                    `- ${signal.id}（${new Date(signal.ts).toISOString()}，${signal.targetScope}/${signal.feedbackCategory}，${signal.upgraded ? "已升级" : "待确认"}）`,
                )
                .join("\n")
        return { title: "tool_insight", output: body, metadata: { action: "list_signals", total: entries.length } }
      }

      if (args.action === "upgrade_signal") {
        const requested = [...new Set(args.signal_ids ?? [])]
        if (requested.length === 0) {
          return { title: "tool_insight", output: "请提供 signal_ids；先使用 list_signals 查看待确认信号。" }
        }
        const signals = listSignals(paths)
        const selected = signals.filter((signal) => requested.includes(signal.id))
        if (selected.length !== requested.length) {
          return { title: "tool_insight", output: "部分信号不存在：本次未升级任何信号。" }
        }
        if (selected.some((signal) => signal.upgraded)) {
          return { title: "tool_insight", output: "所选信号中已有已升级项：本次整体跳过，未重复记录。" }
        }
        const feedback = args.feedback === undefined ? {} : { userFeedback: redactSummary(args.feedback) }
        const records = selected.map((signal): ToolInsightEvidence => {
          const facts = signalIssueFacts(signal)
          const fingerprintHash = issueFingerprint(facts)
          return {
            id: deriveEvidenceID({
              projectID: opened.projectID,
              eventID: `signal-upgrade:${signal.id}`,
              kind: "user_report",
            }),
            ts: Date.now(),
            kind: "user_report",
            projectID: opened.projectID,
            sessionID: ctx.sessionID,
            trigger: "user",
            occurrenceID: signal.occurrenceID,
            fields: {
              ...feedback,
              ...toUpgradedEvidenceFields(signal),
              fingerprint: fingerprintHash,
              issue: facts,
            },
          }
        })
        const appended = await appendEvidenceUnderLock(file, paths, records, { dedupe: true })
        if (!appended.appended) {
          return {
            title: "tool_insight",
            output:
              appended.reason === "duplicate"
                ? "所选信号已被升级：本次整体跳过，未重复记录。"
                : `信号升级落盘未完成（${appended.reason}），本次未记录。`,
          }
        }
        let ingestNote = ""
        for (const [index, signal] of selected.entries()) {
          const record = records[index]!
          const facts = signalIssueFacts(signal)
          const ingested = await ingestEvidenceIssue(file, paths, {
            fingerprint: issueFingerprint(facts),
            evidenceID: record.id,
            occurrenceID: signal.occurrenceID,
            evidenceKind: "user_report",
            occurredAt: record.ts,
            facts,
          })
          if (!ingested.documented) ingestNote = `问题文档未更新（${ingested.reason}），证据本身已保存。`
        }
        const primary = selected[0]
        const fingerprint = issueFingerprint(signalIssueFacts(primary!))
        deps.enqueue(fingerprint, ctx.sessionID)
        return {
          title: "tool_insight",
          output: `已升级 ${selected.length} 条信号并创建用户报告问题。\n证据 ${records.map((record) => record.id).join("、")} 已保存。${ingestNote}`,
          metadata: {
            action: "upgrade_signal",
            fingerprint,
            signal_ids: selected.map((signal) => signal.id),
            evidence_ids: records.map((record) => record.id),
          },
        }
      }

      if (args.action === "prepare_retest" || args.action === "run_retest") {
        const outcome =
          args.action === "prepare_retest"
            ? await deps.retest.prepareRetest({ fingerprint: args.fingerprint! })
            : await deps.retest.runRetest({
                fingerprint: args.fingerprint!,
                runs: args.runs,
                fixVersion: args.fix_version ?? "",
                confirm: ctx.confirm,
                sessionID: ctx.sessionID,
              })
        return {
          title: "tool_insight",
          output: outcome.message,
          ...(outcome.metadata === undefined ? {} : { metadata: outcome.metadata }),
        }
      }

      if (args.action === "record_manual_result") {
        const outcome = await deps.retest.recordManual({
          fingerprint: args.fingerprint!,
          passed: args.passed === true,
          fixVersion: args.fix_version ?? "",
          detail: args.detail,
        })
        return {
          title: "tool_insight",
          output: outcome.message,
          ...(outcome.metadata === undefined ? {} : { metadata: outcome.metadata }),
        }
      }

      if (args.action === "reorganize") {
        const confirmed = (await ctx.confirmReorganize?.({ fingerprint: args.fingerprint! })) === true
        if (!confirmed) {
          return {
            title: "tool_insight",
            output: `重新整理未确认：问题 ${args.fingerprint} 的整理代次、状态、pending、失败原因与后台队列均未修改。`,
          }
        }
        const result = await requestReorganize(file, paths, { fingerprint: args.fingerprint! })
        if (!result.queued) {
          return {
            title: "tool_insight",
            output: `重新整理未完成（${result.reason === "missing" ? "问题不存在" : result.reason}），未做任何修改。`,
          }
        }
        deps.enqueue(args.fingerprint!, ctx.sessionID)
        return {
          title: "tool_insight",
          output: `问题 ${args.fingerprint} 已回到待整理状态：全部证据将在后台重新生成原因假设与改进建议，原有内容保留到新结论写入为止。`,
          metadata: { fingerprint: args.fingerprint, action: "reorganize" },
        }
      }

      if (args.feedback === undefined && args.content_exception === undefined) {
        return {
          title: "tool_insight",
          output: "请至少提供 feedback（普通反馈）或 content_exception（明确同意本地保留的正文片段）之一。",
        }
      }

      // 定位发生实例：record 恒新 ULID；supplement 默认沿用文档最后一个发生实例
      let fingerprintHash = issueFingerprint(USER_REPORT_FACTS)
      let occurrenceID = `oci_${createUlid(ts)}`
      if (args.action === "supplement") {
        const meta = readIssueMeta(paths, args.fingerprint!)
        if (meta.error !== undefined) {
          return {
            title: "tool_insight",
            output: `问题 ${args.fingerprint} ${meta.error === "missing" ? "不存在" : "文档损坏"}，无法补充；请确认指纹后重试或用 record 记录新问题。`,
          }
        }
        fingerprintHash = args.fingerprint!
        if (args.new_occurrence !== true) {
          const last = meta.meta.occurrence_ids[meta.meta.occurrence_ids.length - 1]
          if (last !== undefined) occurrenceID = last
        }
      }

      const records: ToolInsightEvidence[] = []
      // 文档归属键：启动对账按它把用户证据摄取回问题文档
      const issueRef = { fingerprint: fingerprintHash, issue: { ...USER_REPORT_FACTS } }
      if (args.feedback !== undefined) {
        records.push({
          id: deriveEvidenceID({
            projectID: opened.projectID,
            eventID: `user:${ts}:${occurrenceID}:feedback`,
            kind: "user_report",
          }),
          ts,
          kind: "user_report",
          projectID: opened.projectID,
          sessionID: ctx.sessionID,
          trigger: "user",
          occurrenceID,
          fields: { userFeedback: redactSummary(args.feedback), ...issueRef },
        })
      }
      // 正文例外独立证据：显式提交字段才会保存片段本体（本地保留授权）
      if (args.content_exception !== undefined) {
        const exception = createContentException({ text: args.content_exception, retainedAt: ts })
        records.push({
          id: deriveEvidenceID({
            projectID: opened.projectID,
            eventID: `user:${ts}:${occurrenceID}:exception`,
            kind: "content_exception",
          }),
          ts,
          kind: "content_exception",
          projectID: opened.projectID,
          sessionID: ctx.sessionID,
          trigger: "user",
          occurrenceID,
          fields: {
            exceptionID: exception.id,
            length: exception.length,
            retainedAt: exception.retainedAt,
            shareWarning: exception.shareWarning,
            text: exception.text,
            // 模型使用授权持久化于此：签发后回写，整理/复测构造器按用途与指纹匹配
            grants: exception.grants,
            ...issueRef,
          },
        })
      }

      const appended = await appendEvidenceUnderLock(file, paths, records)
      if (!appended.appended) {
        return {
          title: "tool_insight",
          output: `证据落盘未完成（${appended.reason}），本次未记录；日志目录或文件锁可能不可用，请稍后重试。`,
        }
      }
      const primary = records[0]
      let ingestNote = ""
      if (primary !== undefined) {
        const ingested = await ingestEvidenceIssue(file, paths, {
          fingerprint: fingerprintHash,
          evidenceID: primary.id,
          occurrenceID,
          evidenceKind: primary.kind,
          occurredAt: ts,
          facts:
            args.action === "supplement" && args.new_occurrence !== true
              ? { ...USER_REPORT_FACTS, fact: "supplement" }
              : USER_REPORT_FACTS,
        })
        ingestNote = ingested.documented
          ? ingested.newOccurrence
            ? `问题文档已更新（出现次数 +1，指纹 ${fingerprintHash}）。`
            : `反馈已追加到既有问题（指纹 ${fingerprintHash}），出现次数不变。`
          : `问题文档未更新（${ingested.reason}），证据本身已保存。`
      }
      deps.enqueue(fingerprintHash, ctx.sessionID)
      const summary =
        args.action === "record"
          ? "已记录为新的一次发生。"
          : args.new_occurrence === true
            ? "已按新一次发生记录。"
            : "已作为补充反馈追加，沿用原发生实例。"
      return {
        title: "tool_insight",
        output: `${summary}${ingestNote}\n证据 ${records.map((record) => record.id).join("、")} 已保存到本地日志（${paths.root}）。`,
        metadata: {
          action: args.action,
          occurrence_id: occurrenceID,
          fingerprint: fingerprintHash,
          evidence_ids: records.map((record) => record.id),
        },
      }
    },
  })
}
