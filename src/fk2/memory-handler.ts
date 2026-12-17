import { Fk2Error } from "./errors";
import {
  type Fk2Handler,
  type Fk2Inspectable,
  type SetEntry,
  type Ttl,
  validateTtl,
} from "./handler";
import { parseVersion } from "./text";

interface Entry {
  value: string;
  /** Unix ms expiry, or 0 for none. */
  exp: number;
}

const INT64_MAX = 9223372036854775807n;

/**
 * In-process FK/2 handler with an injectable clock (used for TTL expiry).
 * Every operation runs synchronously inside its async wrapper, so each is
 * atomic with respect to the others (spec 15.4).
 */
export class Fk2MemoryHandler implements Fk2Handler, Fk2Inspectable {
  private readonly _data = new Map<string, Entry>();
  private readonly _group: string;
  private _now: () => number;

  constructor(group = "default", now: () => number = Date.now) {
    this._group = group;
    this._now = now;
  }

  /** Replace the clock (the conformance shim points this at its fake clock). */
  setClock(now: () => number): void {
    this._now = now;
  }

  groupName(): string {
    return this._group;
  }

  private _live(key: string): Entry | undefined {
    const e = this._data.get(key);
    if (e && e.exp !== 0 && this._now() >= e.exp) {
      this._data.delete(key);
      return undefined;
    }
    return e;
  }

  private _expiry(ttl: Ttl | undefined): number {
    validateTtl(ttl);
    return ttl === undefined || ttl === "none" ? 0 : this._now() + ttl * 1000;
  }

  async get(key: string): Promise<string | null> {
    return this._live(key)?.value ?? null;
  }

  async set(key: string, value: string, ttl?: Ttl): Promise<void> {
    this._data.set(key, { value, exp: this._expiry(ttl) });
  }

  async getMulti(keys: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const k of keys) {
      const e = this._live(k);
      if (e) out.set(k, e.value);
    }
    return out;
  }

  async setNx(key: string, value: string, ttl?: Ttl): Promise<boolean> {
    if (this._live(key)) return false;
    this._data.set(key, { value, exp: this._expiry(ttl) });
    return true;
  }

  async incr(key: string, ttl?: Ttl): Promise<bigint> {
    validateTtl(ttl);
    const e = this._live(key);
    let cur = 0n;
    if (e) {
      const v = parseVersion(e.value);
      if (v === null || v === INT64_MAX) {
        throw new Fk2Error("not_integer", "value is not an integer or out of range");
      }
      cur = v;
    }
    const next = cur + 1n;
    let exp = e?.exp ?? 0;
    if (ttl !== undefined) exp = this._expiry(ttl);
    this._data.set(key, { value: next.toString(), exp });
    return next;
  }

  async setMulti(entries: SetEntry[]): Promise<void> {
    for (const e of entries) this._data.set(e.key, { value: e.value, exp: this._expiry(e.ttl) });
  }

  clear(): void {
    this._data.clear();
  }

  async rawGet(key: string): Promise<string | null> {
    return this._live(key)?.value ?? null;
  }

  async rawSet(key: string, value: string): Promise<void> {
    this._data.set(key, { value, exp: 0 });
  }

  async rawTtl(key: string): Promise<number | null> {
    const e = this._live(key);
    return !e || e.exp === 0 ? null : e.exp - this._now();
  }
}
