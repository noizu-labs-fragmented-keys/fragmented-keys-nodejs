import type Redis from "ioredis";
import { Fk2Error } from "./errors";
import {
  type Fk2Handler,
  type Fk2Inspectable,
  type SetEntry,
  type Ttl,
  validateTtl,
} from "./handler";

/**
 * Atomic INCR plus TTL change in one Lua script, returning the new value as a
 * STRING. Lua numbers are doubles, so returning the INCR integer reply would
 * lose precision above 2^53; reading the value back with GET keeps all 64 bits.
 * ARGV[1] = "keep" | "px" | "none", ARGV[2] = milliseconds (for "px").
 * A non-integer value or an overflow makes INCR raise, which aborts the script
 * (nothing changes) and surfaces as a ReplyError.
 */
const INCR_LUA = `
redis.call('INCR', KEYS[1])
if ARGV[1] == 'px' then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
elseif ARGV[1] == 'none' then
  redis.call('PERSIST', KEYS[1])
end
return redis.call('GET', KEYS[1])
`;

function expiryArgs(ttl: Ttl | undefined): (string | number)[] {
  validateTtl(ttl);
  return ttl === undefined || ttl === "none" ? [] : ["PX", ttl * 1000];
}

function wrap(err: unknown): Fk2Error {
  if (err instanceof Fk2Error) return err;
  const e = err as { name?: string; message?: string };
  const message = e?.message ?? String(err);
  if (e?.name === "ReplyError" && /integer|overflow/i.test(message)) {
    return new Fk2Error("not_integer", message);
  }
  return new Fk2Error("backend_unavailable", message);
}

/**
 * FK/2 Redis handler over an ioredis client. Choices: `SET [NX] PX` for
 * conditional/expiring writes, `MGET` for bulk reads, `MULTI` for setMulti and
 * the Lua script above for increment-with-TTL.
 */
export class Fk2RedisHandler implements Fk2Handler, Fk2Inspectable {
  constructor(
    private readonly _client: Redis,
    private readonly _group = "default",
  ) {}

  groupName(): string {
    return this._group;
  }

  private async _run<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      throw wrap(err);
    }
  }

  get(key: string): Promise<string | null> {
    return this._run(() => this._client.get(key));
  }

  async set(key: string, value: string, ttl?: Ttl): Promise<void> {
    const args = expiryArgs(ttl);
    await this._run(() => this._client.set(key, value, ...(args as [])));
  }

  getMulti(keys: string[]): Promise<Map<string, string>> {
    return this._run(async () => {
      const out = new Map<string, string>();
      if (keys.length === 0) return out;
      const values = await this._client.mget(...keys);
      keys.forEach((k, i) => {
        const v = values[i];
        if (v !== null && v !== undefined) out.set(k, v);
      });
      return out;
    });
  }

  async setNx(key: string, value: string, ttl?: Ttl): Promise<boolean> {
    const args = expiryArgs(ttl);
    const r = await this._run(() => this._client.set(key, value, ...(args as []), "NX"));
    return r !== null;
  }

  async incr(key: string, ttl?: Ttl): Promise<bigint> {
    validateTtl(ttl);
    const mode = ttl === undefined ? "keep" : ttl === "none" ? "none" : "px";
    const ms = typeof ttl === "number" ? ttl * 1000 : 0;
    const r = await this._run(() => this._client.eval(INCR_LUA, 1, key, mode, ms));
    return BigInt(String(r));
  }

  async setMulti(entries: SetEntry[]): Promise<void> {
    await this._run(async () => {
      const m = this._client.multi();
      for (const e of entries) m.set(e.key, e.value, ...(expiryArgs(e.ttl) as []));
      const res = await m.exec();
      for (const [err] of res ?? []) if (err) throw err;
    });
  }

  rawGet(key: string): Promise<string | null> {
    return this._client.get(key);
  }

  async rawSet(key: string, value: string): Promise<void> {
    await this._client.set(key, value);
  }

  async rawTtl(key: string): Promise<number | null> {
    const n = await this._client.pttl(key);
    return n >= 0 ? n : null;
  }
}
