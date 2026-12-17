import { createHash } from "node:crypto";
import { Fk2Context } from "./context";
import { Fk2Error } from "./errors";
import type { Fk2Handler } from "./handler";
import { Fk2Tag } from "./tag";
import { checkText, compareBytes, enc } from "./text";

export interface ResolvedTag {
  tag: Fk2Tag;
  version: bigint;
}

export interface Fk2KeyOptions {
  group?: string;
  tags?: Fk2Tag[];
  ctx?: Fk2Context;
  /** Ring default prefix: applied to the implicit epoch tag at resolution (spec 11.6). */
  ringPrefix?: string;
}

/** Spec 6: canonical sort by raw UTF-8 bytes and de-duplication. */
export function canonicalTags(tags: Fk2Tag[]): Fk2Tag[] {
  const sorted = [...tags].sort(
    (a, b) =>
      compareBytes(a.name, b.name) ||
      compareBytes(a.instance, b.instance) ||
      compareBytes(a.prefix, b.prefix),
  );
  const out: Fk2Tag[] = [];
  for (const t of sorted) {
    const p = out[out.length - 1];
    if (p && p.name === t.name && p.instance === t.instance && p.prefix === t.prefix) {
      if (p.constant !== t.constant || (p.constant && p.constantVersion !== t.constantVersion)) {
        throw new Fk2Error("conflict", `tag ${t.name}/${t.instance} has conflicting definitions`);
      }
      continue;
    }
    out.push(t);
  }
  return out;
}

/** An FK/2 key: name, group id and a set of tags (spec 8). */
export class Fk2Key {
  readonly name: string;
  readonly group: string;
  readonly ctx: Fk2Context;
  private readonly _tags: Fk2Tag[];
  private readonly _ringPrefix: string | undefined;

  constructor(name: string, opts: Fk2KeyOptions = {}) {
    this.name = name;
    this.group = opts.group ?? "";
    this.ctx = opts.ctx ?? Fk2Context.default;
    this._tags = [...(opts.tags ?? [])];
    this._ringPrefix = opts.ringPrefix;
  }

  addTag(tag: Fk2Tag): void {
    this._tags.push(tag);
  }

  /** Spec 12: the implicit epoch tag is added at resolution time. */
  private _withEpoch(): Fk2Tag[] {
    if (this._tags.some((t) => t.name === "epoch" && t.instance === "global")) return this._tags;
    const epoch = Fk2Tag.constant("epoch", "global", {
      ctx: this.ctx,
      prefix: this._ringPrefix ?? this.ctx.prefix,
      version: this.ctx.epoch,
    });
    return [...this._tags, epoch];
  }

  /** Resolve every tag version: one get_multi per handler group (spec 13.6). */
  async resolve(): Promise<ResolvedTag[]> {
    if (this.name === "") throw new Fk2Error("invalid_input", "key name must not be empty");
    checkText(this.name, this.group);
    const tags = canonicalTags(this._withEpoch());

    const groups = new Map<string, { handler: Fk2Handler; tags: Fk2Tag[] }>();
    for (const t of tags) {
      if (t.constant) continue;
      const h = t.handler();
      const g = groups.get(h.groupName());
      if (g) g.tags.push(t);
      else groups.set(h.groupName(), { handler: h, tags: [t] });
    }
    const found = new Map<Fk2Tag, bigint>();
    for (const { handler, tags: gt } of groups.values()) {
      const got = await handler.getMulti(gt.map((t) => t.versionKey()));
      for (const t of gt) {
        const raw = got.get(t.versionKey());
        if (raw === undefined) continue;
        const v = /^(?:0|-?[1-9][0-9]*)$/.test(raw) ? BigInt(raw) : null;
        if (v !== null && v >= -(2n ** 63n) && v < 2n ** 63n) found.set(t, v);
      }
    }
    const out: ResolvedTag[] = [];
    for (const t of tags) {
      const version = t.constant ? t.constantVersion : (found.get(t) ?? (await t.version()));
      out.push({ tag: t, version });
    }
    return out;
  }

  /** Spec 8: the composite string (resolves versions from storage). */
  async raw(): Promise<string> {
    return compositeString(this.name, this.group, await this.resolve());
  }

  /** Spec 9: lowercase-hex MD5 of the composite string. */
  async digest(): Promise<string> {
    return createHash("md5")
      .update(await this.raw(), "utf8")
      .digest("hex");
  }

  /** Spec 10: vtags and surrogate keys, canonical order. */
  async vtags(): Promise<{ vtags: string[]; surrogateKeys: string[] }> {
    const rs = await this.resolve();
    return {
      vtags: rs.map((r) => `${r.tag.name}:${r.tag.instance}@v${r.version}`),
      surrogateKeys: rs.map((r) => `${r.tag.name}:${r.tag.instance}`),
    };
  }
}

export function compositeString(name: string, group: string, rs: ResolvedTag[]): string {
  let s = `fk2:${enc(name)}_${enc(group)}`;
  for (const r of rs) s += `:t${r.tag.rendered()}:v${r.version}`;
  return s;
}
