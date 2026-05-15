export interface SyncCacheHandler {
  groupName(): string;
  get(key: string): string | null;
  set(key: string, value: string, ttl?: number): void;
  getMulti(keys: string[]): Record<string, string>;
}
