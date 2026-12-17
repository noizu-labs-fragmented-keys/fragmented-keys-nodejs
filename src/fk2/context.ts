import { Fk2Error } from "./errors";
import type { Fk2Handler, Ttl } from "./handler";
import { Fk2MemoryHandler } from "./memory-handler";

/** Spec 13.8 default version TTL: 21 days. */
export const DEFAULT_VERSION_TTL_S = 21 * 24 * 3600;

export type HandlerRef = string | Fk2Handler;

/**
 * Process-level FK/2 state (spec 4.3, 12.2, 13.8): default prefix, process
 * epoch, version TTL policy, clock and the named handler registry. A context
 * is explicit and instantiable so tests and multiple keyspaces stay isolated;
 * `Fk2Context.default` is the shared process-wide one.
 *
 * Using the FK/2 API (this module) IS the profile switch: FK/1 users keep the
 * existing classes untouched.
 */
export class Fk2Context {
  static readonly default = new Fk2Context();

  prefix = "";
  epoch = 1n;
  /** Default version TTL in seconds, or "none". */
  ttlDefault: Ttl = DEFAULT_VERSION_TTL_S;
  /** Per-kind (raw tag name) TTL table. Static, in-process, O(1) lookup. */
  ttlKinds = new Map<string, Ttl>();
  /** Injectable wall clock in Unix ms. */
  now: () => number = Date.now;

  private _handlers = new Map<string, Fk2Handler>();

  constructor() {
    this.reset();
  }

  /** Restore defaults; `default` becomes a fresh memory handler. */
  reset(): void {
    this.prefix = "";
    this.epoch = 1n;
    this.ttlDefault = DEFAULT_VERSION_TTL_S;
    this.ttlKinds = new Map();
    this.now = Date.now;
    this._handlers = new Map();
    this.setHandler("default", new Fk2MemoryHandler("default", () => this.now()));
  }

  setHandler(name: string, handler: Fk2Handler): void {
    this._handlers.set(name, handler);
  }

  handler(ref: HandlerRef = "default"): Fk2Handler {
    if (typeof ref !== "string") return ref;
    const h = this._handlers.get(ref);
    if (!h) throw new Fk2Error("unknown_ref", `no handler "${ref}"`);
    return h;
  }

  /** Spec 13.8 lookup order: per-kind entry, then the default. */
  ttlFor(kind: string): Ttl {
    return this.ttlKinds.get(kind) ?? this.ttlDefault;
  }
}
