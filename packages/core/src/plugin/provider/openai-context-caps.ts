import { Cause, Effect, Stream } from "effect"
import { Credential } from "../../credential"
import { EventV2 } from "../../event"
import { Integration } from "../../integration"
import { inputWindow } from "../../model"
import { ProviderV2 } from "../../provider"
import { define } from "../internal"

const integrationID = Integration.ID.make("openai")
const providerID = ProviderV2.ID.make("openai")
const methodIDs = new Set(["chatgpt-browser", "chatgpt-headless", "chatgpt-token-sharing"])
const legacyInput = 272_000
const currentInput = 500_000
const gpt = /(^|[/.])gpt-/
const solTerra = /^gpt-\d+(?:\.\d+)?-(sol|terra)\b/

type CapModel = {
  readonly id: string
  readonly family?: string
  readonly api: { readonly id: string }
  readonly cost: ReadonlyArray<{
    readonly input: number
    readonly output: number
    readonly cache: { readonly read: number; readonly write: number }
    readonly tier?: { readonly size: number }
  }>
}

function standardInput(model: CapModel) {
  if (!/^gpt(?:-|$)/.test(model.family ?? "") && !gpt.test(model.id) && !gpt.test(model.api.id)) return undefined
  const base = model.cost.find((cost) => !cost.tier)
  if (!base) return undefined
  let input = Infinity
  for (const cost of model.cost) {
    if (!cost.tier || cost.tier.size <= 0) continue
    if (
      cost.input <= base.input &&
      cost.output <= base.output &&
      cost.cache.read <= base.cache.read &&
      cost.cache.write <= base.cache.write
    )
      continue
    input = Math.min(input, cost.tier.size)
  }
  return input === Infinity ? undefined : input
}

function cap(apiID: string) {
  const match = apiID.match(/^gpt-(\d+)(?:\.(\d+))?/)
  if (!match) return currentInput
  if (apiID.includes("-astra")) return legacyInput
  const major = Number(match[1])
  const minor = Number(match[2] ?? 0)
  return major > 6 || (major === 6 && minor >= 1) ? currentInput : legacyInput
}

export const OpenAIContextCapsPlugin = define({
  id: "openai-context-caps",
  effect: Effect.fn(function* (ctx) {
    const credentials = yield* Credential.Service
    const events = yield* EventV2.Service
    const signedIn = Effect.fn("OpenAIContextCapsPlugin.signedIn")(function* () {
      const connection = yield* ctx.integration.connection.active(integrationID)
      if (connection?.type !== "credential") return false
      const stored = yield* credentials.get(Credential.ID.make(connection.id))
      return stored?.value.type === "oauth" && methodIDs.has(stored.value.methodID)
    })

    yield* ctx.catalog.transform(
      Effect.fn(function* (evt) {
        const authenticated = yield* signedIn().pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning("OpenAI context cap credential read failed; treating as signed out", { cause }).pipe(
                  Effect.as(false),
                ),
          ),
        )
        for (const item of evt.provider.list()) {
          const openai = item.provider.id === providerID
          for (const model of item.models.values()) {
            const apiID = model.api.id
            const codex = openai && (authenticated || solTerra.test(apiID))
            const input = codex ? cap(apiID) : standardInput(model)
            if (input === undefined) continue
            const current = inputWindow(model.limit)
            if (current === undefined || current <= input) continue
            evt.model.update(item.provider.id, model.id, (draft) => {
              draft.limit = {
                ...draft.limit,
                input,
                context: Math.min(draft.limit.context || Infinity, input + draft.limit.output),
              }
            })
          }
        }
      }),
    )

    yield* events.subscribe(Integration.Event.ConnectionUpdated).pipe(
      Stream.filter((event) => event.data.integrationID === integrationID),
      Stream.runForEach(() =>
        ctx.catalog
          .reload()
          .pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logWarning("OpenAI context cap catalog reload failed", { cause }),
            ),
          ),
      ),
      Effect.forkScoped({ startImmediately: true }),
    )
  }),
})
