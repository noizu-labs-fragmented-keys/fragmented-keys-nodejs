# PROJ-LAYOUT.md — fragmented-keys-ts

## Directory Structure

```
fragmented-keys-ts/
├── package.json                        # Multi-export package config (npm/yarn/pnpm/bun)
├── tsconfig.json                       # TypeScript compiler config
├── tsup.config.ts                      # Dual ESM/CJS build, multiple entry points
├── vitest.config.ts                    # Unit test config
├── vitest.integration.config.ts        # Integration test config (Redis required)
├── biome.json                          # Linter/formatter config
├── docker-compose.yml                  # Redis + Sentinel test infrastructure
├── LICENSE                             # MIT
├── README.md                           # Usage docs
├── CLAUDE.md                           # AI assistant context
│
├── docs/
│   ├── PROJ-ARCH.md                    # Architecture overview (this companion)
│   └── PROJ-LAYOUT.md                  # This file
│
├── src/
│   ├── index.ts                        # Core barrel: types, interfaces, Configuration, MemoryHandler
│   ├── promise.ts                      # Promise-style entry: all async classes
│   ├── callback.ts                     # Callback-style entry: Node (err, result) adapters
│   ├── observable.ts                   # Observable-style entry: RxJS adapters
│   ├── sync.ts                         # Sync-style entry: MemoryHandler-only sync classes
│   │
│   ├── interfaces/
│   │   ├── cache-handler.ts            # CacheHandler — async cache backend contract
│   │   ├── cache-handler-sync.ts       # SyncCacheHandler — sync variant
│   │   ├── tag.ts                      # Tag — version management contract
│   │   ├── key.ts                      # Key — composite cache key contract
│   │   ├── key-ring.ts                 # KeyRing — template factory contract
│   │   ├── encryption.ts              # EncryptionStrategy — encrypt/decrypt contract
│   │   └── types.ts                    # Shared: TagType, TagOptions, KeyParam, CacheEntryStatus, etc.
│   │
│   ├── cache-entry/
│   │   └── cache-entry.ts              # CacheEntry<T> wrapper: status, meta, timestamps, type info
│   │
│   ├── cache-handler/
│   │   ├── memory-handler.ts           # In-memory Map (sync + async)
│   │   ├── redis-handler.ts            # ioredis single-instance
│   │   ├── redis-sentinel-handler.ts   # ioredis Sentinel HA
│   │   ├── redis-shard-router.ts       # Routes to shards by tag/key pattern
│   │   └── encrypted-handler.ts        # Decorator: encrypt/decrypt via any handler
│   │
│   ├── configuration.ts               # Static singleton: default handler, global prefix, cache prefix
│   │
│   ├── tag/
│   │   ├── base-tag.ts                 # Abstract: lazy version loading, cache persistence
│   │   ├── standard-tag.ts             # Mutable: increment (+0.1), reset (Date.now())
│   │   └── constant-tag.ts             # Immutable: fixed version, no-op mutations
│   │
│   ├── key/
│   │   └── standard-key.ts             # Composite MD5 from tags, bulk-fetch optimization
│   │
│   ├── key-ring/
│   │   └── fragmented-key-ring.ts      # Factory, 3-tier merging, ES6 Proxy dynamic accessor
│   │
│   ├── adapters/
│   │   ├── callback-adapter.ts         # Promise → Node callback (err, result)
│   │   └── observable-adapter.ts       # Promise → RxJS Observable
│   │
│   └── encryption/
│       ├── aes-256-gcm-strategy.ts     # Built-in AES-256-GCM via node:crypto
│       └── noop-strategy.ts            # Passthrough (no encryption)
│
└── tests/
    ├── setup.ts                        # Global beforeEach: Configuration.reset()
    ├── helpers/
    │   ├── redis-setup.ts              # Docker Redis lifecycle, client factory, flush
    │   └── seed-data.ts                # Populate tags, keys, cache entries for tests
    ├── unit/                           # No external deps required
    │   ├── configuration.test.ts
    │   ├── memory-handler.test.ts
    │   ├── cache-entry.test.ts
    │   ├── standard-tag.test.ts
    │   ├── constant-tag.test.ts
    │   ├── standard-key.test.ts
    │   ├── fragmented-key-ring.test.ts
    │   ├── encrypted-handler.test.ts
    │   ├── redis-shard-router.test.ts
    │   ├── callback-adapter.test.ts
    │   └── observable-adapter.test.ts
    └── integration/                    # Requires Docker Redis
        ├── redis-handler.test.ts
        ├── redis-sentinel.test.ts
        ├── redis-tag.test.ts
        ├── redis-key.test.ts
        ├── redis-key-ring.test.ts
        ├── redis-sharding.test.ts
        └── redis-encrypted.test.ts
```

## Module Dependency Graph

```
index.ts ─────────────────► interfaces/*        (types only, no runtime)
promise.ts ───────────────► tag/*, key/*, key-ring/*, cache-handler/*
callback.ts ──────────────► adapters/callback-adapter ──► promise.ts classes
observable.ts ────────────► adapters/observable-adapter ─► promise.ts classes
sync.ts ──────────────────► tag/*, key/*, key-ring/* (sync variants)

configuration.ts ─────────► interfaces/cache-handler
cache-handler/* ──────────► interfaces/cache-handler, configuration
tag/* ────────────────────► interfaces/tag, cache-handler, configuration
key/* ────────────────────► interfaces/key, tag/*
key-ring/* ───────────────► interfaces/key-ring, tag/*, key/*, cache-handler/*
encrypted-handler ────────► interfaces/encryption, cache-handler
redis-shard-router ───────► cache-handler (composes multiple handlers)
```

## Build Output

```
dist/
├── index.js / index.cjs / index.d.ts / index.d.cts
├── promise.js / promise.cjs / promise.d.ts / promise.d.cts
├── callback.js / callback.cjs / callback.d.ts / callback.d.cts
├── observable.js / observable.cjs / observable.d.ts / observable.d.cts
└── sync.js / sync.cjs / sync.d.ts / sync.d.cts
```
