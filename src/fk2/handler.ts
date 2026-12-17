/** A TTL argument in seconds, or "none" for no expiry. */
export type Ttl = number | "none";

export interface SetEntry {
  key: string;
  value: string;
  ttl?: Ttl;
}

/**
 * FK/2 handler contract (spec 13.1). Values are strings. `ttl` absent on
 * set/setNx/setMulti means no expiry; on `incr` it means "leave the TTL alone".
 */
export interface Fk2Handler {
  groupName(): string;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttl?: Ttl): Promise<void>;
  /** Map of the keys that exist; absent keys omitted. One round trip. */
  getMulti(keys: string[]): Promise<Map<string, string>>;
  /** Write only if absent. Atomic. Returns whether it wrote. */
  setNx(key: string, value: string, ttl?: Ttl): Promise<boolean>;
  /**
   * Atomically add 1 to the int64 at `key` (missing = 0) and return the new
   * value. Rejects with Fk2Error("not_integer") for a non-canonical value or on
   * overflow. `ttl` absent keeps the TTL, a number sets it, "none" removes it,
   * in the same atomic step.
   */
  incr(key: string, ttl?: Ttl): Promise<bigint>;
  /** Write several entries in one round trip (metadata level). */
  setMulti(entries: SetEntry[]): Promise<void>;
}

/** Test inspection operations (not subject to fault injection or counting). */
export interface Fk2Inspectable {
  rawGet(key: string): Promise<string | null>;
  rawSet(key: string, value: string): Promise<void>;
  /** Remaining TTL in ms, or null when absent or without TTL. */
  rawTtl(key: string): Promise<number | null>;
}

export function validateTtl(ttl: Ttl | undefined): void {
  if (ttl === undefined || ttl === "none") return;
  if (!Number.isSafeInteger(ttl) || ttl < 0) {
    throw new TypeError(`ttl must be a non-negative integer or "none", got ${String(ttl)}`);
  }
}
