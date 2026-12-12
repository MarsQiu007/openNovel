import { Schema, SchemaGetter } from "effect"

const DecimalIntegerString = Schema.String.check(
  Schema.isPattern(/^-?\d+$/),
  Schema.makeFilter((value) => Number.isSafeInteger(Number(value)) || "超出安全整数范围"),
).pipe(
  Schema.decodeTo(Schema.Int, {
    decode: SchemaGetter.transform((value) => Number(value)),
    encode: SchemaGetter.transform((value) => String(value)),
  }),
)

/**
 * 白名单整数字段输入（structured-writing-tool-inputs D5）：
 * 仅接受整数或十进制整数字符串，拒绝小数、科学计数法、数组、对象与混合文本。
 * 仅用于明确登记的只读 limit 与 arcs.chapter_order，禁止用于 ID、句柄或拆章游标。
 */
export const IntegerInput = Schema.Union([Schema.Int, DecimalIntegerString])
