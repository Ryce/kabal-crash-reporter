# Security

This repository receives **untrusted crash payloads** from client devices. Treat every field (`error_name`, `message`, `stack_trace`, `context`, `device_info`, user-generated feedback) as attacker-controlled text.

## Do not

- Run GitHub Actions with `pull_request_target`, write tokens, or secrets available to fork PRs.
- Feed crash rows, issue text, or PR bodies into an LLM that can open PRs, deploy, or run shell commands (OpenClaw / Cursor / cron auto-fixers included).
- Commit API keys, Cloudflare tokens, App Store Connect keys, or `.dev.vars`.
- Leave `GET /crashes` unauthenticated.

## Ingest vs admin

| Secret | Header | Endpoints |
| --- | --- | --- |
| `API_SECRET` | `X-API-Key` | `POST /crashes` |
| `ADMIN_API_SECRET` | `X-Admin-Key` (or `X-API-Key`) | `GET /crashes`, `GET /crashes/new`, `PATCH /crashes/:id` |

If `ADMIN_API_SECRET` is unset, admin endpoints fall back to `API_SECRET`. Use two different values in production so a leaked iOS ingest key cannot read the database.

## Making the repository private

Recommended. This repo was public when a prompt-injection PR attack was attempted. Crash rows can contain user identifiers and stack traces. Private + branch protection + no auto-merge agents.

## Rotating credentials before redeploy

Rotate anything that may have been in git history, chat logs, or the previous Worker:

1. `API_SECRET` / `ADMIN_API_SECRET` (new Worker secrets)
2. Cloudflare API tokens used to deploy this Worker
3. App Store Connect / R2 keys if they were ever pasted into the README (history contains empty “remove credentials” commits; assume leakage)

D1 itself has no password; access is via Cloudflare account + the Worker binding. Restrict who can bind `kabal-crashes`.
