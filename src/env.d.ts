/**
 * Secret bindings configured via `wrangler secret put` in production or
 * `.dev.vars` locally. Augmented here so typechecking succeeds even when
 * `.dev.vars` is absent and `wrangler types` omits them from the gitignored
 * `worker-configuration.d.ts`.
 *
 * Kept non-optional (`string`) to match what `wrangler types` emits when
 * `.dev.vars` is present (e.g. in CI), avoiding declaration-merging conflicts.
 * Runtime auth still fails closed via `matchesSecret` when a secret is unset
 * or empty.
 */
interface Env {
  API_SECRET: string;
  ADMIN_API_SECRET: string;
}

declare namespace Cloudflare {
  interface Env {
    API_SECRET: string;
    ADMIN_API_SECRET: string;
  }
}
