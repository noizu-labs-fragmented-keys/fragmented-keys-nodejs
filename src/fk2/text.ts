import { Fk2Error } from "./errors";

/** FK_EPOCH_MS: 2026-01-01T00:00:00Z (spec 5.3). A fixed constant. */
export const FK_EPOCH_MS = 1767225600000n;

const INT64_MIN = -9223372036854775808n;
const INT64_MAX = 9223372036854775807n;
const CANONICAL_VERSION = /^(?:0|-?[1-9][0-9]*)$/;

/** Spec 5.4: seed = (now_ms - FK_EPOCH_MS) * 10, with now_ms floored. */
export function seed(nowMs: number): bigint {
  return (BigInt(Math.floor(nowMs)) - FK_EPOCH_MS) * 10n;
}

/** Spec 13.5: a valid version is canonical base-10 text that fits int64. */
export function parseVersion(text: string): bigint | null {
  if (!CANONICAL_VERSION.test(text)) return null;
  const v = BigInt(text);
  return v >= INT64_MIN && v <= INT64_MAX ? v : null;
}

/**
 * Coerce a caller-supplied version to bigint (number must be a safe integer,
 * string must be canonical int64 text). Throws invalid_input otherwise.
 */
export function toVersion(input: bigint | number | string): bigint {
  let v: bigint | null;
  if (typeof input === "bigint") v = input;
  else if (typeof input === "number") v = Number.isSafeInteger(input) ? BigInt(input) : null;
  else v = parseVersion(input);
  if (v === null || v < INT64_MIN || v > INT64_MAX) {
    throw new Fk2Error("invalid_input", `not a valid int64 version: ${String(input)}`);
  }
  return v;
}

/** Spec 7: percent-encode `%`, `_`, `:` in one pass, uppercase hex. */
export function enc(text: string): string {
  return text.replace(/[%_:]/g, (c) => (c === "%" ? "%25" : c === "_" ? "%5F" : "%3A"));
}

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** Spec 2: free text must be well-formed UTF-8 (no unpaired surrogates). */
export function checkText(...texts: string[]): void {
  for (const t of texts) {
    if (LONE_SURROGATE.test(t)) {
      throw new Fk2Error("invalid_input", "text is not well-formed UTF-8");
    }
  }
}

/** Spec 6.2: unsigned byte-lexicographic comparison of UTF-8 octets. */
export function compareBytes(a: string, b: string): number {
  if (a === b) return 0;
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}
