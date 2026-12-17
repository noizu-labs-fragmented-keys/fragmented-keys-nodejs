import Redis from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Fk2Context, Fk2RedisHandler, Fk2Tag } from "../../src/fk2/index";

// Dedicated db so the test can FLUSHDB. Override with FK_REDIS_PORT.
const port = Number(process.env.FK_REDIS_PORT ?? 6379);

describe("Fk2RedisHandler", () => {
  const redis = new Redis({ host: "localhost", port, db: 14, lazyConnect: true });
  const ctx = new Fk2Context();
  const handler = new Fk2RedisHandler(redis);

  beforeAll(async () => {
    await redis.connect();
    await redis.flushdb();
    ctx.setHandler("default", handler);
  });
  afterAll(async () => {
    await redis.flushdb();
    redis.disconnect();
  });

  it("incr is atomic, sets and clears the TTL, keeps all 64 bits", async () => {
    await handler.set("c", "9223372036854775806");
    expect(await handler.incr("c", 100)).toBe(9223372036854775807n);
    expect(await handler.rawTtl("c")).toBeGreaterThan(0);
    await expect(handler.incr("c")).rejects.toMatchObject({ code: "not_integer" });
    await handler.incr("fresh", "none");
    expect(await handler.rawTtl("fresh")).toBeNull();
  });

  it("setNx, getMulti and setMulti", async () => {
    expect(await handler.setNx("nx", "1", 60)).toBe(true);
    expect(await handler.setNx("nx", "2", 60)).toBe(false);
    await handler.setMulti([
      { key: "m1", value: "a", ttl: 30 },
      { key: "m2", value: "b" },
    ]);
    expect([...(await handler.getMulti(["m1", "m2", "nope"]))]).toEqual([
      ["m1", "a"],
      ["m2", "b"],
    ]);
  });

  it("tags bump concurrently without losing increments", async () => {
    const t = Fk2Tag.standard("user", "1", { ctx });
    const start = await t.version();
    await Promise.all(Array.from({ length: 20 }, () => t.increment()));
    expect(await t.version()).toBe(start + 20n);
  });
});
