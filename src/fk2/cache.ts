import { Fk2Context, type HandlerRef } from "./context";
import type { Ttl } from "./handler";
import type { Fk2Key } from "./key";
import { checkText } from "./text";

/** Spec 16 sidecar members. */
export interface Fk2Meta {
  stored_at: string;
  origin_request_id: string;
  ttl_s: number | null;
}

export interface PutOptions {
  /** Seconds, or "none"/absent for no expiry. Applied to value and sidecar. */
  ttl?: Ttl;
  originRequestId: string;
}

/** Spec 16.2 string escaping: `"`, `\`, controls as \u00xx (lowercase hex). */
function jsonString(s: string): string {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0) as number;
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (c < 0x20) out += `\\u${c.toString(16).padStart(4, "0")}`;
    else out += ch;
  }
  return `${out}"`;
}

/** Spec 16.2 compact sidecar JSON, members in the mandated order. */
export function encodeMeta(m: Fk2Meta): string {
  return `{"stored_at":${jsonString(m.stored_at)},"origin_request_id":${jsonString(
    m.origin_request_id,
  )},"ttl_s":${m.ttl_s === null ? "null" : String(m.ttl_s)}}`;
}

/** Spec 16.5: unusable sidecars are "metadata absent" (null). */
export function decodeMeta(raw: string | undefined): Fk2Meta | null {
  if (raw === undefined || raw === "") return null;
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof m !== "object" || m === null || Array.isArray(m)) return null;
  const o = m as Record<string, unknown>;
  const ttl = o.ttl_s;
  if (typeof o.stored_at !== "string" || typeof o.origin_request_id !== "string") return null;
  if (!("ttl_s" in o) || !(ttl === null || typeof ttl === "number")) return null;
  return o as unknown as Fk2Meta;
}

export function isoSeconds(ms: number): string {
  return `${new Date(Math.floor(ms)).toISOString().slice(0, 19)}Z`;
}

/**
 * Value + sidecar storage over one handler (spec 16). Unlike the FK/1
 * `CacheEntry` value wrapper (which serialises metadata INTO the cached
 * value), FK/2 leaves the value bytes untouched and stores a separate
 * `<digest>:meta` entry written and read in one round trip.
 */
export class Fk2Cache {
  private readonly _ctx: Fk2Context;
  private readonly _handler: HandlerRef;

  constructor(opts: { ctx?: Fk2Context; handler?: HandlerRef } = {}) {
    this._ctx = opts.ctx ?? Fk2Context.default;
    this._handler = opts.handler ?? "default";
  }

  async put(key: Fk2Key, value: string, opts: PutOptions): Promise<{ digest: string }> {
    checkText(opts.originRequestId);
    const digest = await key.digest();
    const ttl = opts.ttl === undefined ? "none" : opts.ttl;
    const meta = encodeMeta({
      stored_at: isoSeconds(this._ctx.now()),
      origin_request_id: opts.originRequestId,
      ttl_s: ttl === "none" ? null : ttl,
    });
    await this._ctx.handler(this._handler).setMulti([
      { key: digest, value, ttl },
      { key: `${digest}:meta`, value: meta, ttl },
    ]);
    return { digest };
  }

  /** One get_multi for all values and sidecars (16.4). */
  async get(keys: Fk2Key[]): Promise<{ value: string | null; meta: Fk2Meta | null }[]> {
    const digests: string[] = [];
    for (const k of keys) digests.push(await k.digest());
    const got = await this._ctx
      .handler(this._handler)
      .getMulti(digests.flatMap((d) => [d, `${d}:meta`]));
    return digests.map((d) => {
      const value = got.get(d);
      if (value === undefined) return { value: null, meta: null };
      return { value, meta: decodeMeta(got.get(`${d}:meta`)) };
    });
  }
}
