// PostgreSQL jsonb cannot represent NUL or an unpaired UTF-16 surrogate.
// Unicode mode preserves valid supplementary characters.
export function isStorableText(value) {
  return typeof value === "string" && !/[\0\uD800-\uDFFF]/u.test(value);
}
