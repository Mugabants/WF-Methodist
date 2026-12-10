// Configuration: Worker variables and secrets (wrangler.jsonc "vars", `wrangler secret put`).
// Tests may override values at runtime (only when APP_ENV=testing).

export interface Env {
  APP: DurableObjectNamespace;
  FILES: R2Bucket;
  ASSETS: Fetcher;
  [key: string]: unknown;
}

let env: Record<string, unknown> = {};
const overrides = new Map<string, string | null>();

export const Config = {
  init(e: Record<string, unknown>): void {
    env = e;
  },

  get(key: string, def: string | null = null): string | null {
    if (overrides.has(key)) {
      const v = overrides.get(key)!;
      return v === null ? def : v;
    }
    const v = env[key];
    return typeof v === 'string' ? v : def;
  },

  /** Test-only: set (string) or unset (null) a value until reset. */
  override(key: string, value: string | null): void {
    overrides.set(key, value);
  },

  clearOverrides(): void {
    overrides.clear();
  },

  isTesting(): boolean {
    return Config.get('APP_ENV') === 'testing';
  },

  currency(): string {
    return Config.get('APP_CURRENCY', 'USD')!;
  },

  tz(): string {
    return Config.get('APP_TIMEZONE', 'Africa/Harare')!;
  },
};
