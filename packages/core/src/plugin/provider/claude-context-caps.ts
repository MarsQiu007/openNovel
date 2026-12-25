import { Effect } from "effect"
import { inputWindow } from "../../model"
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
            const window = inputWindow(model.limit)
            if (window === undefined || window <= CAP) continue
            evt.model.update(item.provider.id, model.id, (draft) => {
              draft.limit = { ...draft.limit, context: Math.min(draft.limit.context, CAP) }
            })
          }
        }
      }),
    )
  }),
})
