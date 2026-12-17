import { Fk2Context, type HandlerRef } from "./context";
import { Fk2Error } from "./errors";
import type { Fk2Handler, Fk2Inspectable, Ttl } from "./handler";
import { checkText, enc, parseVersion, seed, toVersion } from "./text";

export interface Fk2TagOptions {
  /** Explicit prefix; otherwise the context's default, resolved NOW (spec 4.3). */
  prefix?: string;
  handler?: HandlerRef;
  ctx?: Fk2Context;
}

export interface Fk2ConstantTagOptions extends Fk2TagOptions {
  /** int64 version (default 1). */
  version?: bigint | number | string;
}

export interface TtlOverride {
  /** Seconds, or "none". Replaces the policy TTL for this write only (spec 13.8). */
  ttl?: Ttl;
}

/** An FK/2 tag: the triple (name, instance, prefix), standard or constant. */
export class Fk2Tag {
  readonly name: string;
  readonly instance: string;
  readonly prefix: string;
  readonly constant: boolean;
  readonly constantVersion: bigint;
  readonly ctx: Fk2Context;
  private readonly _handlerRef: HandlerRef;

  private constructor(
    name: string,
    instance: string,
    constant: boolean,
    version: bigint,
    opts: Fk2TagOptions,
  ) {
    const ctx = opts.ctx ?? Fk2Context.default;
    if (name === "") throw new Fk2Error("invalid_input", "tag name must not be empty");
    const prefix = opts.prefix ?? ctx.prefix;
    checkText(name, instance, prefix);
    this.name = name;
    this.instance = instance;
    this.prefix = prefix;
    this.constant = constant;
    this.constantVersion = version;
    this.ctx = ctx;
    this._handlerRef = opts.handler ?? "default";
  }

  static standard(name: string, instance = "", opts: Fk2TagOptions = {}): Fk2Tag {
    return new Fk2Tag(name, instance, false, 0n, opts);
  }

  static constant(name: string, instance = "", opts: Fk2ConstantTagOptions = {}): Fk2Tag {
    return new Fk2Tag(name, instance, true, toVersion(opts.version ?? 1), opts);
  }

  /** Spec 4.4: enc(name) "_" enc(instance) "_" enc(prefix). */
  rendered(): string {
    return `${enc(this.name)}_${enc(this.instance)}_${enc(this.prefix)}`;
  }

  /** Spec 13.2. */
  versionKey(): string {
    return `fk2:v:${this.rendered()}`;
  }

  handler(): Fk2Handler {
    return this.ctx.handler(this._handlerRef);
  }

  /** Effective version TTL (spec 13.8), optionally overridden for one write. */
  private _ttl(override?: Ttl): Ttl {
    return override !== undefined ? override : this.ctx.ttlFor(this.name);
  }

  /** Spec 13.3: read; seed if absent; legacy-overwrite if invalid. */
  async version(): Promise<bigint> {
    if (this.constant) return this.constantVersion;
    const h = this.handler();
    const raw = await h.get(this.versionKey());
    if (raw === null) return this.seed();
    const v = parseVersion(raw);
    return v !== null ? v : this._legacyOverwrite(h);
  }

  /**
   * Spec 13.3 step 2: set-if-absent seed, then read back. `plant` (test
   * tooling) first writes a value as a concurrent seeder that won the race.
   */
  async seed(plant?: string): Promise<bigint> {
    if (this.constant) return this.constantVersion;
    const h = this.handler();
    if (plant !== undefined) await rawSetOn(h, this.versionKey(), plant);
    await h.setNx(this.versionKey(), seed(this.ctx.now()).toString(), this._ttl());
    const raw = await h.get(this.versionKey());
    if (raw === null) throw new Fk2Error("internal", "version key vanished after set_nx");
    const v = parseVersion(raw);
    return v !== null ? v : this._legacyOverwrite(h);
  }

  /** Spec 13.5: overwrite an invalid value with a fresh seed (plain set), read back. */
  private async _legacyOverwrite(h: Fk2Handler): Promise<bigint> {
    await h.set(this.versionKey(), seed(this.ctx.now()).toString(), this._ttl());
    const raw = await h.get(this.versionKey());
    const v = raw === null ? null : parseVersion(raw);
    if (v === null) throw new Fk2Error("internal", "version unreadable after legacy overwrite");
    return v;
  }

  /** Spec 13.4: atomic bump; returns the new version. Constants: no change. */
  async increment(opts: TtlOverride = {}): Promise<bigint> {
    if (this.constant) return this.constantVersion;
    const h = this.handler();
    const ttl = this._ttl(opts.ttl);
    await h.setNx(this.versionKey(), seed(this.ctx.now()).toString(), ttl);
    for (let attempt = 0; ; attempt++) {
      try {
        return await h.incr(this.versionKey(), ttl);
      } catch (err) {
        if (!(err instanceof Fk2Error) || err.code !== "not_integer" || attempt > 0) throw err;
        const raw = await h.get(this.versionKey());
        if (raw !== null && parseVersion(raw) !== null) {
          throw new Fk2Error("overflow", "version is at int64 maximum");
        }
        await this._legacyOverwrite(h);
      }
    }
  }

  /** Spec 13.7: move to max(seed, v+1); never lowers a version. */
  async reset(opts: TtlOverride = {}): Promise<bigint> {
    if (this.constant) return this.constantVersion;
    const v = await this.version();
    const h = this.handler();
    const ttl = this._ttl(opts.ttl);
    const s = seed(this.ctx.now());
    if (s > v) {
      await h.set(this.versionKey(), s.toString(), ttl);
      return s;
    }
    return h.incr(this.versionKey(), ttl);
  }
}

async function rawSetOn(h: Fk2Handler, key: string, value: string): Promise<void> {
  const raw = h as Partial<Fk2Inspectable>;
  if (raw.rawSet) await raw.rawSet(key, value);
  else await h.set(key, value);
}
