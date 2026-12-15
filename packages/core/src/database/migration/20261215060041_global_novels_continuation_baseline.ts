import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261215060041_global_novels_continuation_baseline",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`novels\` ADD \`continuation_baseline_at\` integer;`)
    })
  },
} satisfies DatabaseMigration.Migration
