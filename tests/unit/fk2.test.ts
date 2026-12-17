import { beforeEach, describe, expect, it } from "vitest";
import {
  Fk2Cache,
  Fk2Context,
  Fk2Error,
  Fk2Key,
  Fk2MemoryHandler,
  Fk2Ring,
  Fk2Tag,
  enc,
  seed,
} from "../../src/fk2/index";

const DEC_17 = Date.parse("2026-12-17T00:00:00Z");

describe("FK/2", () => {
  let ctx: Fk2Context;
  let now: number;

  beforeEach(() => {
    ctx = new Fk2Context();
    now = DEC_17;
    ctx.now = () => now;
    ctx.setHandler("default", new Fk2MemoryHandler("default", () => ctx.now()));
  });

  it("seeds from the fixed FK epoch (x10)", () => {
    expect(seed(DEC_17)).toBe(302400000000n);
  });

  it("percent-encodes only %, _ and : with uppercase hex, single pass", () => {
    expect(enc("a_b:c%5F é")).toBe("a%5Fb%3Ac%255F é");
  });

  it("matches the spec appendix C worked example", async () => {
    const env = Fk2Tag.constant("env", "prod", { ctx });
    const user = Fk2Tag.standard("user", "42", { ctx });
    const key = new Fk2Key("profile", { ctx, tags: [user, env] });
    expect(await key.raw()).toBe(
      "fk2:profile_:tenv_prod_:v1:tepoch_global_:v1:tuser_42_:v302400000000",
    );
    expect(await key.digest()).toBe("25538f7461ea5b51602de97ce5d219ca");
  });

  it("is independent of tag order and collapses duplicates; conflicts throw", async () => {
    const a = Fk2Tag.constant("a", "1", { ctx });
    const b = Fk2Tag.constant("b", "1", { ctx });
    const k1 = await new Fk2Key("k", { ctx, tags: [a, b, a] }).digest();
    const k2 = await new Fk2Key("k", { ctx, tags: [b, a] }).digest();
    expect(k1).toBe(k2);
    const a2 = Fk2Tag.constant("a", "1", { ctx, version: 2 });
    await expect(new Fk2Key("k", { ctx, tags: [a, a2] }).raw()).rejects.toMatchObject({
      code: "conflict",
    });
  });

  it("sorts by UTF-8 bytes, not UTF-16 code units", async () => {
    const hi = Fk2Tag.constant("\u{1F600}", "", { ctx }); // F0 9F ... in UTF-8, D83D in UTF-16
    const bmp = Fk2Tag.constant("～", "", { ctx }); // EF BD 9E in UTF-8
    const raw = await new Fk2Key("k", { ctx, tags: [hi, bmp] }).raw();
    expect(raw.indexOf("～")).toBeLessThan(raw.indexOf("\u{1F600}"));
  });

  it("rejects unpaired surrogates and empty names", () => {
    expect(() => Fk2Tag.standard("\ud800", "", { ctx })).toThrow(Fk2Error);
    expect(() => Fk2Tag.standard("", "", { ctx })).toThrow(Fk2Error);
  });

  it("reads the implicit epoch version and prefix at resolution time", async () => {
    const key = new Fk2Key("k", { ctx });
    expect(await key.raw()).toBe("fk2:k_:tepoch_global_:v1");
    ctx.epoch = 7n;
    ctx.prefix = "P";
    expect(await key.raw()).toBe("fk2:k_:tepoch_global_P:v7");
  });

  it("increments atomically, concurrently, from the seed", async () => {
    const t = Fk2Tag.standard("user", "42", { ctx });
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        for (let i = 0; i < 50; i++) await t.increment();
      }),
    );
    expect(await t.version()).toBe(302400000400n);
  });

  it("applies the TTL policy and the public per-call override", async () => {
    const h = ctx.handler() as Fk2MemoryHandler;
    ctx.ttlKinds.set("zebra", "none");
    const user = Fk2Tag.standard("user", "1", { ctx });
    const zebra = Fk2Tag.standard("zebra", "1", { ctx });
    await user.increment();
    await zebra.increment();
    expect(await h.rawTtl(user.versionKey())).toBe(21 * 24 * 3600 * 1000);
    expect(await h.rawTtl(zebra.versionKey())).toBeNull();
    await user.increment({ ttl: 60 });
    expect(await h.rawTtl(user.versionKey())).toBe(60_000);
    await user.reset({ ttl: "none" });
    expect(await h.rawTtl(user.versionKey())).toBeNull();
  });

  it("re-seeds an expired version key above the old value", async () => {
    const t = Fk2Tag.standard("user", "1", { ctx });
    const v0 = await t.increment({ ttl: 1 });
    now += 5000;
    expect(await t.version()).toBeGreaterThan(v0);
  });

  it("treats legacy float versions as absent and overwrites them", async () => {
    const h = ctx.handler() as Fk2MemoryHandler;
    const t = Fk2Tag.standard("user", "1", { ctx });
    await h.rawSet(t.versionKey(), "1748000000000.2002");
    expect(await t.version()).toBe(302400000000n);
    expect(await h.rawGet(t.versionKey())).toBe("302400000000");
  });

  it("fails with overflow at int64 max and does not change the value", async () => {
    const h = ctx.handler() as Fk2MemoryHandler;
    const t = Fk2Tag.standard("user", "1", { ctx });
    await h.rawSet(t.versionKey(), "9223372036854775807");
    await expect(t.increment()).rejects.toMatchObject({ code: "overflow" });
    expect(await h.rawGet(t.versionKey())).toBe("9223372036854775807");
  });

  it("reset never lowers a version", async () => {
    const h = ctx.handler() as Fk2MemoryHandler;
    const t = Fk2Tag.standard("user", "1", { ctx });
    await h.rawSet(t.versionKey(), "999999999999999");
    expect(await t.reset()).toBe(1000000000000000n);
  });

  it("issues one get_multi per handler group and none for constants", async () => {
    let calls = 0;
    const h = ctx.handler() as Fk2MemoryHandler;
    const orig = h.getMulti.bind(h);
    h.getMulti = async (k) => {
      calls++;
      return orig(k);
    };
    await new Fk2Key("k", { ctx, tags: [Fk2Tag.constant("c", "1", { ctx })] }).digest();
    expect(calls).toBe(0);
    const tags = [1, 2, 3].map((i) => Fk2Tag.standard("t", String(i), { ctx }));
    await new Fk2Key("k", { ctx, tags }).digest();
    expect(calls).toBe(1);
  });

  it("backend failure surfaces, never a partial digest", async () => {
    const h = ctx.handler() as Fk2MemoryHandler;
    h.getMulti = async () => {
      throw new Fk2Error("backend_unavailable", "down");
    };
    const key = new Fk2Key("k", { ctx, tags: [Fk2Tag.standard("t", "1", { ctx })] });
    await expect(key.digest()).rejects.toMatchObject({ code: "backend_unavailable" });
  });

  it("renders vtags and surrogate keys in canonical order", async () => {
    const key = new Fk2Key("k", {
      ctx,
      tags: [Fk2Tag.standard("user", "42", { ctx }), Fk2Tag.constant("env", "prod", { ctx })],
    });
    expect(await key.vtags()).toEqual({
      vtags: ["env:prod@v1", "epoch:global@v1", "user:42@v302400000000"],
      surrogateKeys: ["env:prod", "epoch:global", "user:42"],
    });
  });

  it("ring-built keys equal ad hoc keys; ring prefix applies to the epoch", async () => {
    const ring = new Fk2Ring({
      ctx,
      name: "profile",
      defaults: { prefix: "GNP" },
      tags: [{ name: "user" }, { name: "env", kind: "constant", instance: "prod" }],
    });
    const viaRing = await ring.key("", { user: "42" }).raw();
    const adhoc = await new Fk2Key("profile", {
      ctx,
      ringPrefix: "GNP",
      tags: [
        Fk2Tag.standard("user", "42", { ctx, prefix: "GNP" }),
        Fk2Tag.constant("env", "prod", { ctx, prefix: "GNP" }),
      ],
    }).raw();
    expect(viaRing).toBe(adhoc);
    expect(() => ring.key("", {})).toThrow(/no instance/);
    expect(() => new Fk2Ring({ ctx, name: "x", tags: [{ name: "a" }, { name: "a" }] })).toThrow(
      Fk2Error,
    );
  });

  it("writes the compact sidecar next to the value and tolerates bad sidecars", async () => {
    const h = ctx.handler() as Fk2MemoryHandler;
    const cache = new Fk2Cache({ ctx });
    const key = new Fk2Key("k", { ctx });
    const { digest } = await cache.put(key, "v", { ttl: 60, originRequestId: 'r"\n' });
    expect(await h.rawGet(`${digest}:meta`)).toBe(
      '{"stored_at":"2026-12-17T00:00:00Z","origin_request_id":"r\\"\\u000a","ttl_s":60}',
    );
    expect((await cache.get([key]))[0]).toEqual({
      value: "v",
      meta: { stored_at: "2026-12-17T00:00:00Z", origin_request_id: 'r"\n', ttl_s: 60 },
    });
    await h.rawSet(`${digest}:meta`, "not json");
    expect((await cache.get([key]))[0]).toEqual({ value: "v", meta: null });
    await h.rawSet(digest, "v2");
    await h.set(`${digest}:meta`, "{}");
    expect((await cache.get([key]))[0]?.meta).toBeNull();
  });
});
