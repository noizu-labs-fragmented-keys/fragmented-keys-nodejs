/**
 * FK-TCK conformance shim (spec/tck/PROTOCOL.md, fk-tck/1) over the FK/2 API.
 * A test-only program: one JSON request per stdin line, one JSON reply per
 * stdout line. Run with `node dist/shim.js` or `bin/fk-shim`.
 */
import { createInterface } from "node:readline";
import {
  DEFAULT_VERSION_TTL_S,
  Fk2Cache,
  Fk2Context,
  Fk2Error,
  type Fk2ErrorCode,
  type Fk2Handler,
  type Fk2Inspectable,
  Fk2Key,
  Fk2MemoryHandler,
  Fk2RedisHandler,
  Fk2Ring,
  Fk2Tag,
  type Fk2TagSpec,
  type SetEntry,
  type Ttl,
} from "./fk2/index";

/** A JSON number that does not fit a JS safe integer, kept as source text. */
class RawNumber {
  constructor(readonly source: string) {}
}

type Params = Record<string, unknown>;

class Failure extends Error {
  constructor(
    readonly code: Fk2ErrorCode | "unsupported",
    message: string,
  ) {
    super(message);
  }
}

const bad = (m: string): never => {
  throw new Failure("bad_request", m);
};

/** Handler decorator: call counting and fault injection (spec 14.4, TCK stats). */
class ShimHandler implements Fk2Handler {
  down = false;
  stats: Record<string, number> = {};
  close: () => void = () => {};

  constructor(
    readonly name: string,
    readonly inner: Fk2Handler & Fk2Inspectable,
  ) {}

  groupName(): string {
    return this.name;
  }

  private _enter(op: string): void {
    this.stats[op] = (this.stats[op] ?? 0) + 1;
    if (this.down) throw new Fk2Error("backend_unavailable", `handler ${this.name} is down`);
  }

  async get(key: string) {
    this._enter("get");
    return this.inner.get(key);
  }
  async set(key: string, value: string, ttl?: Ttl) {
    this._enter("set");
    return this.inner.set(key, value, ttl);
  }
  async getMulti(keys: string[]) {
    this._enter("get_multi");
    return this.inner.getMulti(keys);
  }
  async setNx(key: string, value: string, ttl?: Ttl) {
    this._enter("set_nx");
    return this.inner.setNx(key, value, ttl);
  }
  async incr(key: string, ttl?: Ttl) {
    this._enter("incr");
    return this.inner.incr(key, ttl);
  }
  async setMulti(entries: SetEntry[]) {
    this._enter("set_multi");
    return this.inner.setMulti(entries);
  }
  rawGet(key: string) {
    return this.inner.rawGet(key);
  }
  rawSet(key: string, value: string) {
    return this.inner.rawSet(key, value);
  }
  rawTtl(key: string) {
    return this.inner.rawTtl(key);
  }
}

const ctx = new Fk2Context();
let clockMs: number | null = null;
let stores = new Map<string, ShimHandler>();
let tags = new Map<string, Fk2Tag>();
let keys = new Map<string, Fk2Key>();
let rings = new Map<string, Fk2Ring>();

function defineMemory(name: string): void {
  const h = new ShimHandler(name, new Fk2MemoryHandler(name, () => ctx.now()));
  stores.set(name, h);
  ctx.setHandler(name, h);
}

function reset(): void {
  for (const s of stores.values()) s.close();
  clockMs = null;
  ctx.reset();
  ctx.now = () => (clockMs === null ? Date.now() : clockMs);
  stores = new Map();
  tags = new Map();
  keys = new Map();
  rings = new Map();
  defineMemory("default");
}

// ---- parameter helpers ----

const has = (p: Params, k: string) => p[k] !== undefined && p[k] !== null;

function str(p: Params, k: string): string {
  const v = p[k];
  if (typeof v !== "string") bad(`${k} must be a string`);
  return v as string;
}
const optStr = (p: Params, k: string) => (has(p, k) ? str(p, k) : undefined);

function int(p: Params, k: string): number {
  const v = p[k];
  if (typeof v !== "number" || !Number.isSafeInteger(v)) bad(`${k} must be an integer`);
  return v as number;
}

function parseTtl(v: unknown): Ttl {
  if (v === "none") return "none";
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return v;
  return bad('ttl must be a non-negative integer or "none"');
}
const optTtl = (p: Params, k: string) => (has(p, k) ? parseTtl(p[k]) : undefined);

/** A version parameter: JSON integer or canonical string (protocol section 1). */
function optVersion(p: Params, k: string): bigint | string | undefined {
  if (!has(p, k)) return undefined;
  const v = p[k];
  if (typeof v === "string") return v;
  if (v instanceof RawNumber) return v.source;
  if (typeof v === "number" && Number.isSafeInteger(v)) return BigInt(v);
  throw new Failure("invalid_input", `${k} is not a version`);
}

function strs(p: Params, k: string): string[] {
  const v = p[k];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string"))
    bad(`${k} must be an array of strings`);
  return v as string[];
}

function store(p: Params): ShimHandler {
  const name = optStr(p, "handler") ?? "default";
  const s = stores.get(name);
  if (!s) throw new Failure("unknown_ref", `no handler "${name}"`);
  return s;
}

function tagRef(p: Params, k: string): Fk2Tag {
  const t = tags.get(str(p, k));
  if (!t) throw new Failure("unknown_ref", `no tag "${str(p, k)}"`);
  return t;
}

function keyRef(name: string): Fk2Key {
  const k = keys.get(name);
  if (!k) throw new Failure("unknown_ref", `no key "${name}"`);
  return k;
}

async function useRedis(p: Params): Promise<void> {
  const name = optStr(p, "name") ?? "default";
  const flush = has(p, "flush") ? p.flush : true;
  if (typeof flush !== "boolean") bad("flush must be a boolean");
  const addr = str(p, "addr");
  const i = addr.lastIndexOf(":");
  const { default: Redis } = await import("ioredis");
  const client = new Redis({
    host: addr.slice(0, i),
    port: Number(addr.slice(i + 1)),
    db: int(p, "db"),
    lazyConnect: true,
    retryStrategy: () => null,
    maxRetriesPerRequest: 1,
  });
  try {
    await client.connect();
    if (flush) await client.flushdb();
  } catch (e) {
    client.disconnect();
    throw new Fk2Error("backend_unavailable", (e as Error).message);
  }
  stores.get(name)?.close();
  const h = new ShimHandler(name, new Fk2RedisHandler(client, name));
  h.close = () => client.disconnect();
  stores.set(name, h);
  ctx.setHandler(name, h);
}

function tagOpts(p: Params) {
  return { ctx, prefix: optStr(p, "prefix"), handler: optStr(p, "handler") };
}

async function handle(op: string, p: Params): Promise<unknown> {
  const vs = (v: bigint) => v.toString();
  switch (op) {
    case "hello":
      return {
        implementation: "fragmented-keys-nodejs",
        version: "0.3.0",
        protocol: "fk-tck/1",
        profiles: { fk2: ["core", "storage", "metadata"] },
        stores: ["memory", "redis"],
      };
    case "reset":
      reset();
      return null;
    case "bye":
      return null;
    case "profile.set":
      if (str(p, "profile") !== "fk2") throw new Failure("unsupported", `profile ${p.profile}`);
      return null;
    case "clock.set":
      if (has(p, "ms")) clockMs = Math.floor(int(p, "ms"));
      else {
        const t = Date.parse(str(p, "iso"));
        if (Number.isNaN(t)) bad("bad iso time");
        clockMs = t;
      }
      return null;
    case "config.set": {
      if (has(p, "prefix")) ctx.prefix = str(p, "prefix");
      if (has(p, "epoch")) ctx.epoch = BigInt(int(p, "epoch"));
      if (has(p, "version_ttl_default")) ctx.ttlDefault = parseTtl(p.version_ttl_default);
      if (typeof p.version_ttl_kinds === "object" && p.version_ttl_kinds !== null) {
        ctx.ttlKinds = new Map(
          Object.entries(p.version_ttl_kinds as Params).map(([k, v]) => [k, parseTtl(v)]),
        );
      }
      return null;
    }

    case "store.use":
      if (str(p, "kind") === "memory") defineMemory(optStr(p, "name") ?? "default");
      else if (str(p, "kind") === "redis") await useRedis(p);
      else throw new Failure("unsupported", `store kind ${p.kind}`);
      return null;
    case "store.set":
      await store(p).set(str(p, "key"), str(p, "value"), optTtl(p, "ttl_s"));
      return null;
    case "store.get":
      return store(p).get(str(p, "key"));
    case "store.get_multi":
      return Object.fromEntries(await store(p).getMulti(strs(p, "keys")));
    case "store.set_nx":
      return store(p).setNx(str(p, "key"), str(p, "value"), optTtl(p, "ttl_s"));
    case "store.incr":
      return vs(await store(p).incr(str(p, "key"), optTtl(p, "ttl_s")));
    case "store.raw_get":
      return store(p).rawGet(str(p, "key"));
    case "store.raw_set":
      await store(p).rawSet(str(p, "key"), str(p, "value"));
      return null;
    case "store.raw_ttl":
      return store(p).rawTtl(str(p, "key"));
    case "store.stats": {
      const s = store(p).stats;
      return Object.fromEntries(
        ["get", "set", "set_nx", "incr", "get_multi", "set_multi"].map((k) => [k, s[k] ?? 0]),
      );
    }
    case "store.stats_reset":
      for (const s of has(p, "handler") ? [store(p)] : stores.values()) s.stats = {};
      return null;
    case "store.fault":
      store(p).down = p.down === true;
      return null;

    case "tag.standard":
    case "tag.constant":
    case "tag.epoch": {
      let t: Fk2Tag;
      if (op === "tag.standard")
        t = Fk2Tag.standard(str(p, "name"), optStr(p, "instance") ?? "", tagOpts(p));
      else {
        const version =
          op === "tag.epoch" ? (optVersion(p, "version") ?? ctx.epoch) : optVersion(p, "version");
        const name = op === "tag.epoch" ? "epoch" : str(p, "name");
        const instance = op === "tag.epoch" ? "global" : (optStr(p, "instance") ?? "");
        t = Fk2Tag.constant(name, instance, { ...tagOpts(p), version });
      }
      tags.set(str(p, "ref"), t);
      return { rendered: t.rendered() };
    }
    case "tag.version":
      return vs(await tagRef(p, "tag").version());
    case "tag.increment":
      return vs(await tagRef(p, "tag").increment({ ttl: optTtl(p, "ttl") }));
    case "tag.reset":
      return vs(await tagRef(p, "tag").reset({ ttl: optTtl(p, "ttl") }));
    case "tag.seed":
      return vs(await tagRef(p, "tag").seed(optStr(p, "plant")));
    case "tag.increment_parallel": {
      const t = tagRef(p, "tag");
      const times = int(p, "times");
      await Promise.all(
        Array.from({ length: int(p, "workers") }, async () => {
          for (let i = 0; i < times; i++) await t.increment();
        }),
      );
      return null;
    }
    case "tag.version_parallel": {
      const t = tagRef(p, "tag");
      const vers = await Promise.all(Array.from({ length: int(p, "workers") }, () => t.version()));
      return { distinct: new Set(vers).size };
    }

    case "key.new": {
      const ts = strs(p, "tags").map((r) => {
        const t = tags.get(r);
        if (!t) throw new Failure("unknown_ref", `no tag "${r}"`);
        return t;
      });
      keys.set(
        str(p, "ref"),
        new Fk2Key(str(p, "name"), { ctx, group: optStr(p, "group") ?? "", tags: ts }),
      );
      return {};
    }
    case "key.raw":
      return keyRef(str(p, "key")).raw();
    case "key.digest":
      return keyRef(str(p, "key")).digest();
    case "key.vtags": {
      const r = await keyRef(str(p, "key")).vtags();
      return { vtags: r.vtags, surrogate_keys: r.surrogateKeys };
    }

    case "ring.define": {
      const d = (p.defaults ?? {}) as Params;
      const specs = ((p.tags ?? []) as Params[]).map(
        (s): Fk2TagSpec => ({
          name: str(s, "name"),
          kind: (optStr(s, "kind") ?? "standard") as "standard" | "constant",
          instance: optStr(s, "instance"),
          version: optVersion(s, "version"),
          prefix: optStr(s, "prefix"),
          handler: optStr(s, "handler"),
        }),
      );
      rings.set(
        str(p, "ring"),
        new Fk2Ring({
          name: str(p, "name"),
          tags: specs,
          defaults: { prefix: optStr(d, "prefix"), handler: optStr(d, "handler") },
          ctx,
        }),
      );
      return {};
    }
    case "ring.key": {
      const ring = rings.get(str(p, "ring"));
      if (!ring) throw new Failure("unknown_ref", `no ring "${str(p, "ring")}"`);
      const inst: Record<string, string> = {};
      for (const [k, v] of Object.entries((p.instances ?? {}) as Params)) {
        if (typeof v === "string") inst[k] = v;
      }
      keys.set(str(p, "ref"), ring.key(optStr(p, "group") ?? "", inst));
      return {};
    }

    case "meta.put": {
      const ttl_s = has(p, "ttl_s") ? int(p, "ttl_s") : undefined;
      const cache = new Fk2Cache({ ctx, handler: store(p) });
      return cache.put(keyRef(str(p, "key")), str(p, "value"), {
        ttl: ttl_s,
        originRequestId: str(p, "origin_request_id"),
      });
    }
    case "meta.get": {
      const cache = new Fk2Cache({ ctx, handler: store(p) });
      return cache.get(strs(p, "keys").map(keyRef));
    }
  }
  throw new Failure("unsupported", `unknown op "${op}"`);
}

/** JSON.parse keeping unsafe integers as RawNumber (needs V8 reviver context). */
function parseLine(line: string): Params {
  return JSON.parse(line, (_k, v, c?: { source?: string }) =>
    typeof v === "number" &&
    c?.source !== undefined &&
    !Number.isSafeInteger(v) &&
    /^-?\d+$/.test(c.source)
      ? new RawNumber(c.source)
      : v,
  );
}

function fail(id: unknown, code: string, message: string) {
  return { id, ok: false, error: { code, message } };
}

async function main(): Promise<void> {
  reset();
  void DEFAULT_VERSION_TTL_S;
  const rl = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  // Sequential: one outstanding request at a time.
  for await (const line of rl) {
    if (line.trim() === "") continue;
    let req: Params;
    try {
      req = parseLine(line);
    } catch (e) {
      process.stdout.write(`${JSON.stringify(fail(null, "bad_request", (e as Error).message))}\n`);
      continue;
    }
    let resp: unknown;
    try {
      const result = await handle(String(req.op), req);
      resp = { id: req.id, ok: true, result: result === undefined ? null : result };
    } catch (e) {
      if (e instanceof Fk2Error || e instanceof Failure) resp = fail(req.id, e.code, e.message);
      else if (e instanceof TypeError) resp = fail(req.id, "bad_request", e.message);
      else resp = fail(req.id, "internal", (e as Error).message);
    }
    process.stdout.write(`${JSON.stringify(resp)}\n`);
    if (req.op === "bye") break;
  }
  for (const s of stores.values()) s.close();
  process.exit(0);
}

void main();
