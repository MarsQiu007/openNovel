import { Effect } from "effect"
import { define } from "../internal"

const CAP = 432_000

export const ClaudeContextCapsPlugin = define({
  id: "claude-context-caps",
  effect: Effect.fn(function* (ctx) {
    yield* ctx.catalog.transform(
      Effect.fn(function* (evt) {
        for (const item of evt.provider.list()) {
          for (const model of item.models.values()) {
            if (!model.family?.startsWith("claude")) continue
            // fork 水位与压缩预算只读 limit.context；input 更小时同步收紧 context，避免触发线高于输入上限
            const inputBound =
              model.limit.input === undefined ? model.limit.context : model.limit.input + model.limit.output
            const context = Math.min(model.limit.context, CAP, inputBound)
            if (context === model.limit.context) continue
            evt.model.update(item.provider.id, model.id, (draft) => {
              draft.limit = { ...draft.limit, context }
            })
          }
        }
      }),
    )
  }),
})
