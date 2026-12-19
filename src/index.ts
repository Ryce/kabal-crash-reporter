/**
 * Kabal Crash Reporter — Cloudflare Worker
 *
 * Ingests crash reports from iOS / backend and stores them in D1.
 * Crash payloads are untrusted user content: they are stored, never executed,
 * and must never be fed into an LLM / auto-PR pipeline.
 */

import { matchesSecret, headerValue } from "./auth";
import { MAX_BODY_BYTES } from "./limits";
import {
  parseCrashBody,
  parseCrashId,
  parseListQuery,
  parsePatchBody,
  ValidationError,
} from "./validate";

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
} as const;

const INGEST_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-API-Key",
  "Access-Control-Max-Age": "86400",
} as const;

function json(data: unknown, status = 200, extra: HeadersInit = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...extra },
  });
}

function ingestCorsJson(data: unknown, status = 200): Response {
  return json(data, status, INGEST_CORS);
}

function logEvent(fields: Record<string, unknown>): void {
  console.log(JSON.stringify(fields));
}

function clientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") || "unknown";
}

function requireIngestAuthEnabled(env: Env): boolean {
  return String(env.REQUIRE_INGEST_AUTH).toLowerCase() !== "false";
}

async function requireIngestAuth(
  request: Request,
  env: Env,
): Promise<Response | null> {
  if (!requireIngestAuthEnabled(env)) return null;
  const provided = headerValue(request, "X-API-Key");
  const ok = await matchesSecret(provided, env.API_SECRET);
  if (!ok) {
    return ingestCorsJson({ error: "Unauthorized" }, 401);
  }
  return null;
}

async function requireAdminAuth(
  request: Request,
  env: Env,
): Promise<Response | null> {
  const expected = env.ADMIN_API_SECRET || env.API_SECRET;
  const provided =
    headerValue(request, "X-Admin-Key") || headerValue(request, "X-API-Key");
  const ok = await matchesSecret(provided, expected);
  if (!ok) {
    return json({ error: "Unauthorized" }, 401);
  }
  return null;
}

function contentTypeIsJson(request: Request): boolean {
  const value = request.headers.get("Content-Type") ?? "";
  return value.toLowerCase().includes("application/json");
}

async function readJsonObject(
  request: Request,
): Promise<unknown> {
  const declared = request.headers.get("Content-Length");
  if (declared !== null) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
      throw new ValidationError("Payload too large", 413);
    }
  }

  if (!contentTypeIsJson(request)) {
    throw new ValidationError("Content-Type must be application/json");
  }

  const buffer = await request.arrayBuffer();
  if (buffer.byteLength > MAX_BODY_BYTES) {
    throw new ValidationError("Payload too large", 413);
  }
  if (buffer.byteLength === 0) {
    throw new ValidationError("Empty body");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(buffer));
  } catch {
    throw new ValidationError("Invalid JSON");
  }
  return parsed;
}

async function enforceIngestRateLimit(
  request: Request,
  env: Env,
): Promise<Response | null> {
  const { success } = await env.INGEST_RATE_LIMITER.limit({
    key: `ingest:${clientIp(request)}`,
  });
  if (!success) {
    return ingestCorsJson({ error: "Rate limit exceeded" }, 429);
  }
  return null;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: { ...INGEST_CORS, ...JSON_HEADERS } });
      }

      const url = new URL(request.url);
      const path = url.pathname.replace(/\/+$/, "") || "/";

      if (path === "/health") {
        return json({ status: "ok" });
      }

      if (request.method === "POST" && path === "/crashes") {
        const rateLimited = await enforceIngestRateLimit(request, env);
        if (rateLimited) return rateLimited;
        const authError = await requireIngestAuth(request, env);
        if (authError) return authError;
        return await handleCrashSubmit(request, env);
      }

      if (request.method === "GET" && path === "/crashes") {
        const authError = await requireAdminAuth(request, env);
        if (authError) return authError;
        return await handleCrashList(url, env);
      }

      if (request.method === "GET" && path === "/crashes/new") {
        const authError = await requireAdminAuth(request, env);
        if (authError) return authError;
        return await handleNewCrashes(env);
      }

      if (request.method === "PATCH") {
        const id = parseCrashId(path);
        if (id === null) {
          return json({ error: "Not Found" }, 404);
        }
        const authError = await requireAdminAuth(request, env);
        if (authError) return authError;
        return await handleCrashUpdate(request, env, id);
      }

      return json({ error: "Not Found" }, 404, path === "/crashes" ? INGEST_CORS : {});
    } catch (error) {
      if (error instanceof ValidationError) {
        return ingestCorsJson({ error: error.message }, error.status);
      }
      logEvent({
        message: "unhandled error",
        error: error instanceof Error ? error.message : "unknown",
      });
      return json({ error: "Internal server error" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;

async function handleCrashSubmit(request: Request, env: Env): Promise<Response> {
  const raw = await readJsonObject(request);
  const body = await parseCrashBody(raw);
  const timestamp = Math.floor(Date.now() / 1000);

  const result = await env.DB.prepare(
    `INSERT INTO crashes (
      platform, app_version, error_name, message, stack_trace, user_id,
      device_info, context, timestamp, feedback_type, fingerprint
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      body.platform,
      body.app_version,
      body.error_name,
      body.message,
      body.stack_trace,
      body.user_id,
      body.device_info,
      body.context,
      timestamp,
      body.feedback_type,
      body.fingerprint,
    )
    .run();

  logEvent({
    message: "crash ingested",
    id: result.meta.last_row_id,
    platform: body.platform,
    error_name_len: body.error_name.length,
    payload_fingerprint: body.fingerprint.slice(0, 12),
  });

  return ingestCorsJson({ success: true, id: result.meta.last_row_id }, 201);
}

async function handleCrashList(url: URL, env: Env): Promise<Response> {
  const { status, platform, limit } = parseListQuery(url);
  const conditions: string[] = [];
  const bindings: (string | number)[] = [];

  if (status) {
    conditions.push("status = ?");
    bindings.push(status);
  }
  if (platform) {
    conditions.push("platform = ?");
    bindings.push(platform);
  }

  let query = "SELECT * FROM crashes";
  if (conditions.length > 0) {
    query += ` WHERE ${conditions.join(" AND ")}`;
  }
  query += " ORDER BY timestamp DESC LIMIT ?";
  bindings.push(limit);

  const result = await env.DB.prepare(query).bind(...bindings).all();
  return json(result.results);
}

async function handleNewCrashes(env: Env): Promise<Response> {
  const result = await env.DB.prepare(
    "SELECT * FROM crashes WHERE status = ? ORDER BY timestamp DESC LIMIT ?",
  )
    .bind("new", 50)
    .all();
  return json(result.results);
}

async function handleCrashUpdate(
  request: Request,
  env: Env,
  id: number,
): Promise<Response> {
  const raw = await readJsonObject(request);
  const patch = parsePatchBody(raw);

  const updates: string[] = [];
  const bindings: (string | number | null)[] = [];

  if (patch.status !== undefined) {
    updates.push("status = ?");
    bindings.push(patch.status);
  }
  if (patch.fix_commit !== undefined) {
    updates.push("fix_commit = ?");
    bindings.push(patch.fix_commit);
  }
  if (patch.fix_pr_url !== undefined) {
    updates.push("fix_pr_url = ?");
    bindings.push(patch.fix_pr_url);
  }
  if (patch.notes !== undefined) {
    updates.push("notes = ?");
    bindings.push(patch.notes);
  }

  updates.push("updated_at = unixepoch()");
  bindings.push(id);

  const result = await env.DB.prepare(
    `UPDATE crashes SET ${updates.join(", ")} WHERE id = ?`,
  )
    .bind(...bindings)
    .run();

  if (result.meta.changes === 0) {
    return json({ error: "Crash not found" }, 404);
  }

  logEvent({ message: "crash updated", id });
  return json({ success: true });
}
