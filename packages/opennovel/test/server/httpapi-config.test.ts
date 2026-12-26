import { afterEach, describe, expect } from "bun:test"
import path from "path"
import { Server } from "../../src/server/server"
import { Effect, Fiber } from "effect"
import { Global } from "@opennovel-ai/core/global"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdir } from "../fixture/fixture"
import { it } from "../lib/effect"
import { waitGlobalBusEvent } from "./global-bus"

function app() {
  return Server.Default().app
}

function waitDisposed(directory: string) {
  return waitGlobalBusEvent({
    message: "timed out waiting for instance disposal",
    predicate: (event) => event.payload.type === "server.instance.disposed" && event.directory === directory,
  })
}

const tmpdirEffect = (options: Parameters<typeof tmpdir>[0]) =>
  Effect.acquireRelease(
    Effect.promise(() => tmpdir(options)),
    (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
  )

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

describe("config HttpApi", () => {
  it.live(
    "serves config update through the default server app",
    Effect.gen(function* () {
      const tmp = yield* tmpdirEffect({ config: { formatter: false, lsp: false } })
      const disposed = yield* waitDisposed(tmp.path).pipe(Effect.forkScoped({ startImmediately: true }))

      const response = yield* Effect.promise(() =>
        Promise.resolve(
          app().request("/config", {
            method: "PATCH",
            headers: {
              "content-type": "application/json",
              "x-opennovel-directory": tmp.path,
            },
            body: JSON.stringify({ username: "patched-user", formatter: false, lsp: false }),
          }),
        ),
      )

      expect(response.status).toBe(200)
      expect(yield* Effect.promise(() => response.json())).toMatchObject({
        username: "patched-user",
        formatter: false,
        lsp: false,
      })
      yield* Fiber.join(disposed)
      expect(yield* Effect.promise(() => Bun.file(path.join(tmp.path, "config.json")).json())).toMatchObject({
        username: "patched-user",
        formatter: false,
        lsp: false,
      })
    }),
  )

  it.live(
    "serves config with active provider model status",
    Effect.gen(function* () {
      const tmp = yield* tmpdirEffect({
        config: {
          formatter: false,
          lsp: false,
          provider: {
            omniroute: {
              models: {
                "gpt-4o": {
                  status: "active",
                },
              },
            },
          },
        },
      })

      const response = yield* Effect.promise(() =>
        Promise.resolve(
          app().request("/config", {
            headers: {
              "x-opennovel-directory": tmp.path,
            },
          }),
        ),
      )

      expect(response.status).toBe(200)
      expect(yield* Effect.promise(() => response.json())).toMatchObject({
        provider: {
          omniroute: {
            models: {
              "gpt-4o": {
                status: "active",
              },
            },
          },
        },
      })
    }),
  )

  it.live(
    "PATCH /config 传 null 删除配置键且响应 JSON 省略该键而非回显 null",
    Effect.gen(function* () {
      const tmp = yield* tmpdirEffect({ config: { formatter: false, lsp: false } })
      yield* Effect.promise(() =>
        Bun.write(path.join(tmp.path, "config.json"), JSON.stringify({ shell: "bash", formatter: false, lsp: false })),
      )
      const disposed = yield* waitDisposed(tmp.path).pipe(Effect.forkScoped({ startImmediately: true }))

      const response = yield* Effect.promise(() =>
        Promise.resolve(
          app().request("/config", {
            method: "PATCH",
            headers: {
              "content-type": "application/json",
              "x-opennovel-directory": tmp.path,
            },
            body: JSON.stringify({ shell: null, username: "patched-user" }),
          }),
        ),
      )

      expect(response.status).toBe(200)
      const body = yield* Effect.promise(() => response.json())
      expect(body).toEqual({ username: "patched-user" })

      yield* Fiber.join(disposed)
      const written = yield* Effect.promise(() => Bun.file(path.join(tmp.path, "config.json")).json())
      expect(written).not.toHaveProperty("shell")
      expect(written).toMatchObject({ username: "patched-user", formatter: false, lsp: false })
    }),
  )

  it.live(
    "PATCH /global/config 传 null 删除全局配置键且响应与后续 GET 均省略该键",
    Effect.gen(function* () {
      const tmp = yield* tmpdirEffect({ config: { formatter: false, lsp: false } })
      const runWithIsolatedGlobal = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            const previous = Global.Path.config
            ;(Global.Path as { config: string }).config = tmp.path
            return previous
          }),
          () => effect,
          (previous) =>
            Effect.gen(function* () {
              ;(Global.Path as { config: string }).config = previous
              yield* Effect.promise(() => disposeAllInstances())
            }),
        )

      yield* runWithIsolatedGlobal(
        Effect.gen(function* () {
          const jsoncFile = path.join(tmp.path, "opennovel.jsonc")
          yield* Effect.promise(() =>
            Bun.write(
              jsoncFile,
              '{\n  "shell": "bash",\n  "model": "test/model"\n}\n',
            ),
          )

          const second = yield* Effect.promise(() =>
            Promise.resolve(
              app().request("/global/config", {
                method: "PATCH",
                headers: {
                  "content-type": "application/json",
                  "x-opennovel-directory": tmp.path,
                },
                body: JSON.stringify({ shell: null }),
              }),
            ),
          )
          expect(second.status).toBe(200)
          const body = yield* Effect.promise(() => second.json())
          expect(body).not.toHaveProperty("shell")
          expect(JSON.stringify(body)).not.toContain('"shell":null')
          expect(body).toMatchObject({ model: "test/model" })

          const jsoncText = yield* Effect.promise(() => Bun.file(jsoncFile).text())
          expect(JSON.parse(jsoncText)).toEqual({
            $schema: "https://opennovel.ai/config.json",
            model: "test/model",
          })

          const fetched = yield* Effect.promise(() =>
            Promise.resolve(
              app().request("/global/config", {
                headers: { "x-opennovel-directory": tmp.path },
              }),
            ),
          )
          expect(fetched.status).toBe(200)
          const fetchedBody = yield* Effect.promise(() => fetched.json())
          expect(fetchedBody).not.toHaveProperty("shell")
          expect(JSON.stringify(fetchedBody)).not.toContain('"shell":null')
        }),
      )
    }),
  )
})
