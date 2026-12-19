# Kabal Crash Reporter

Crash ingest Worker + iOS SDK for Kabal. Crash payloads are **untrusted user content** — they are stored in D1, never executed, and must never be piped into an LLM or auto-PR agent.

## Architecture

```
iOS app / backend  --POST /crashes-->  Cloudflare Worker  -->  D1 (kabal-crashes)
                                          ^
admin / triage     --GET/PATCH + admin key--+
```

There is **no** autonomous “analyze and fix” cron in this repository. Do not add one.

## API

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| POST | `/crashes` | `X-API-Key: API_SECRET` | Ingest. JSON schema + 256 KiB limit |
| GET | `/crashes` | `X-Admin-Key` | List (`status`, `platform`, `limit`) |
| GET | `/crashes/new` | `X-Admin-Key` | `status=new`, max 50 |
| PATCH | `/crashes/:id` | `X-Admin-Key` | `status`, `fix_commit`, `fix_pr_url`, `notes` |
| GET | `/health` | none | Liveness only |

`GET /crashes` is **not** public. That was a bug in the previous Worker.

## iOS compatibility (v1.3.1)

**Backwards-compatible without an SDK change**

- Same URL: `POST /crashes`
- Same JSON fields: `platform`, `app_version`, `error_name`, `message`, `stack_trace`, `user_id`, `device_info`, `context`
- `device_info` as an object **or** a JSON string (the SDK stringifies it)
- Empty strings for optional fields stored as null
- KSCrash native reports (`crash` + `system`/`report`) are accepted and mapped to the same columns

**Requires app configuration, not an SDK rewrite**

- `POST /crashes` requires `X-API-Key`. The v1.3.1 SDK already sends this when `Config.apiKey` is set. If TestMaxx does not pass `apiKey`, either set it in the app **or** temporarily deploy with `REQUIRE_INGEST_AUTH=false` (residual risk; turn it back on).

**Would need an iOS update**

- Making ingest auth mandatory in the SDK (`apiKey` non-optional)
- Sending a separate admin key from the client (the client should never have the admin key)
- Changing field names or moving off `/crashes`

`setUserId` now preserves `apiKey` (it previously dropped it, so later reports could lose ingest auth).

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars
npx wrangler types
npm run typecheck
npm test
npm run build
```

## Redeploy to the Rzy LLC Cloudflare account

Account: **Rzy LLC** (`ad071e2ea724c6a2d1847c0010640b3e`)  
Existing D1: **kabal-crashes** (`d79cefb1-8c42-4658-9a46-cc9685c8804b`)  
The Worker script is currently **deleted** (clients get HTTP 404).

1. Make this GitHub repository **private**.
2. Rotate Cloudflare deploy tokens if they may have leaked.
3. From this directory, authenticated as a member of Rzy LLC:

```bash
npx wrangler secret put API_SECRET
npx wrangler secret put ADMIN_API_SECRET
npx wrangler d1 execute kabal-crashes --remote --file=schema.sql
npx wrangler deploy
```

`schema.sql` uses `IF NOT EXISTS` and will not drop the existing 50 crash rows. The live table already has `feedback_type` and `fingerprint` columns.

4. Confirm:

```bash
curl -sS https://kabal-crash-reporter.hamon-riazy.workers.dev/health
curl -sS -X POST https://kabal-crash-reporter.hamon-riazy.workers.dev/crashes \
  -H 'Content-Type: application/json' \
  -H "X-API-Key: $API_SECRET" \
  -d '{"platform":"ios","app_version":"1.3.1","error_name":"deploy_smoke"}'
```

Unauthorized `GET /crashes` must return 401.

Optional: restore the custom domain with a `routes` entry for `crash.getkabal.com` (zone `getkabal.com` is on this account) after the workers.dev smoke test.

## License

Private — Ryce / Rzy LLC.
