import { Fk2Context, type HandlerRef } from "./context";
import { Fk2Error } from "./errors";
import { Fk2Key } from "./key";
import { Fk2Tag } from "./tag";
import { checkText, toVersion } from "./text";

export interface Fk2TagSpec {
  name: string;
  kind?: "standard" | "constant";
  /** Fixed instance. */
  instance?: string;
  /** Constants only. */
  version?: bigint | number | string;
  prefix?: string;
  handler?: HandlerRef;
}

export interface Fk2RingOptions {
  /** Key name the ring builds. */
  name: string;
  tags: Fk2TagSpec[];
  defaults?: { prefix?: string; handler?: HandlerRef };
  ctx?: Fk2Context;
}

/** A named key template (spec 11). */
export class Fk2Ring {
  readonly name: string;
  private readonly _specs: Fk2TagSpec[];
  private readonly _defaults: { prefix?: string; handler?: HandlerRef };
  private readonly _ctx: Fk2Context;

  constructor(opts: Fk2RingOptions) {
    const seen = new Set<string>();
    for (const s of opts.tags) {
      if (s.name === "" || seen.has(s.name)) {
        throw new Fk2Error("invalid_input", "ring tag names must be non-empty and unique");
      }
      seen.add(s.name);
    }
    this.name = opts.name;
    this._specs = opts.tags.map((s) => ({ ...s }));
    this._defaults = { ...opts.defaults };
    this._ctx = opts.ctx ?? Fk2Context.default;
  }

  /** Build a key. Option merge (11.4): spec, ring default, process default, built-in. */
  key(group = "", instances: Record<string, string> = {}): Fk2Key {
    const ctx = this._ctx;
    const tags = this._specs.map((s) => {
      const prefix = s.prefix ?? this._defaults.prefix ?? ctx.prefix;
      const handler = s.handler ?? this._defaults.handler ?? "default";
      const constant = s.kind === "constant";
      let instance: string;
      if (s.instance !== undefined) instance = s.instance;
      else if (Object.hasOwn(instances, s.name)) instance = instances[s.name] as string;
      else if (constant) instance = "";
      else throw new Fk2Error("bad_request", `no instance for tag "${s.name}"`);
      checkText(instance);
      return constant
        ? Fk2Tag.constant(s.name, instance, {
            ctx,
            prefix,
            handler,
            version: s.version === undefined ? 1 : toVersion(s.version),
          })
        : Fk2Tag.standard(s.name, instance, { ctx, prefix, handler });
    });
    return new Fk2Key(this.name, { group, tags, ctx, ringPrefix: this._defaults.prefix });
  }
}
