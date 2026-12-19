import {
  env,
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { MAX_BODY_BYTES } from "../src/limits";
import { parseCrashBody, parseListQuery, ValidationError } from "../src/validate";

const INGEST_KEY = "test-ingest-secret";
const ADMIN_KEY = "test-admin-secret";

async function handle(request: Request): Promise<Response> {
  const ctx = createExecutionContext();
  const response = await worker.fetch(request, env);
  await waitOnExecutionContext(ctx);
  return response;
}

function ingestHeaders(extra: Record<string, string> = {}): HeadersInit {
  return {
    "Content-Type": "application/json",
    "X-API-Key": INGEST_KEY,
    ...extra,
  };
}

function validReport(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    platform: "ios",
    app_version: "1.3.1",
    error_name: "NSInvalidArgumentException",
    message: "boom",
    stack_trace: "0x1 foo\n0x2 bar",
    user_id: "user-1",
    device_info: {
      osVersion: "18.2",
      deviceModel: "iPhone 15 Pro",
      appBundleId: "com.kabal.testmaxx",
      isJailbroken: false,
    },
    context: { timestamp: 1 },
    ...overrides,
  };
}

describe("GET /health", () => {
  it("is public", async () => {
    const res = await handle(new Request("https://example.com/health"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });
});

describe("POST /crashes", () => {
  it("rejects missing API key", async () => {
    const res = await handle(
      new Request("https://example.com/crashes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validReport()),
      }),
    );
    expect(res.status).toBe(401);
  });

  it("rejects wrong API key", async () => {
    const res = await handle(
      new Request("https://example.com/crashes", {
        method: "POST",
        headers: ingestHeaders({ "X-API-Key": "nope" }),
        body: JSON.stringify(validReport()),
      }),
    );
    expect(res.status).toBe(401);
  });

  it("accepts a valid iOS report", async () => {
    const res = await handle(
      new Request("https://example.com/crashes", {
        method: "POST",
        headers: ingestHeaders(),
        body: JSON.stringify(validReport()),
      }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { success: boolean; id: number };
    expect(body.success).toBe(true);
    expect(body.id).toBeGreaterThan(0);
  });

  it("accepts device_info as a JSON string (iOS SDK encoding)", async () => {
    const res = await handle(
      new Request("https://example.com/crashes", {
        method: "POST",
        headers: ingestHeaders(),
        body: JSON.stringify(
          validReport({
            device_info: JSON.stringify({ osVersion: "18.2", deviceModel: "iPhone14,2" }),
            user_id: "",
            stack_trace: "",
          }),
        ),
      }),
    );
    expect(res.status).toBe(201);
  });

  it("rejects invalid platform", async () => {
    const res = await handle(
      new Request("https://example.com/crashes", {
        method: "POST",
        headers: ingestHeaders(),
        body: JSON.stringify(validReport({ platform: "android" })),
      }),
    );
    expect(res.status).toBe(400);
  });

  it("rejects non-JSON content type", async () => {
    const res = await handle(
      new Request("https://example.com/crashes", {
        method: "POST",
        headers: { "Content-Type": "text/plain", "X-API-Key": INGEST_KEY },
        body: "not json",
      }),
    );
    expect(res.status).toBe(400);
  });

  it("rejects oversized bodies", async () => {
    const payload = validReport({ message: "x".repeat(MAX_BODY_BYTES) });
    const res = await handle(
      new Request("https://example.com/crashes", {
        method: "POST",
        headers: ingestHeaders(),
        body: JSON.stringify(payload),
      }),
    );
    expect(res.status).toBe(413);
  });

  it("normalizes a KSCrash-shaped payload", async () => {
    const res = await handle(
      new Request("https://example.com/crashes", {
        method: "POST",
        headers: ingestHeaders(),
        body: JSON.stringify({
          report: { id: "abc", version: "1.3.1" },
          system: { CFBundleShortVersionString: "1.3.1", system_name: "iOS" },
          crash: {
            error: { type: "EXC_BAD_ACCESS", reason: "KERN_INVALID_ADDRESS" },
            threads: [{ crashed: true, backtrace: ["0x1"] }],
          },
        }),
      }),
    );
    expect(res.status).toBe(201);
  });
});

describe("GET /crashes admin", () => {
  it("rejects unauthenticated list (was public)", async () => {
    const res = await handle(new Request("https://example.com/crashes"));
    expect(res.status).toBe(401);
  });

  it("rejects ingest key when a separate admin key is configured", async () => {
    const res = await handle(
      new Request("https://example.com/crashes", {
        headers: { "X-API-Key": INGEST_KEY },
      }),
    );
    expect(res.status).toBe(401);
  });

  it("lists crashes with the admin key", async () => {
    await handle(
      new Request("https://example.com/crashes", {
        method: "POST",
        headers: ingestHeaders(),
        body: JSON.stringify(validReport({ error_name: "ListMe" })),
      }),
    );
    const res = await handle(
      new Request("https://example.com/crashes?status=new&platform=ios&limit=10", {
        headers: { "X-Admin-Key": ADMIN_KEY },
      }),
    );
    expect(res.status).toBe(200);
    const rows = (await res.json()) as Array<{ error_name: string }>;
    expect(rows.some((row) => row.error_name === "ListMe")).toBe(true);
  });

  it("does not interpolate query values into SQL", async () => {
    const res = await handle(
      new Request("https://example.com/crashes?status=new%27%20OR%201%3D1%20--", {
        headers: { "X-Admin-Key": ADMIN_KEY },
      }),
    );
    expect(res.status).toBe(400);
  });
});

describe("GET /crashes/new and PATCH", () => {
  it("requires admin auth for /crashes/new", async () => {
    const res = await handle(new Request("https://example.com/crashes/new"));
    expect(res.status).toBe(401);
  });

  it("updates status with a parameterized query", async () => {
    const created = await handle(
      new Request("https://example.com/crashes", {
        method: "POST",
        headers: ingestHeaders(),
        body: JSON.stringify(validReport({ error_name: "PatchMe" })),
      }),
    );
    const { id } = (await created.json()) as { id: number };

    const denied = await handle(
      new Request(`https://example.com/crashes/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "fixed" }),
      }),
    );
    expect(denied.status).toBe(401);

    const invalid = await handle(
      new Request(`https://example.com/crashes/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-Admin-Key": ADMIN_KEY },
        body: JSON.stringify({ status: "totally_pwned" }),
      }),
    );
    expect(invalid.status).toBe(400);

    const ok = await handle(
      new Request(`https://example.com/crashes/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-Admin-Key": ADMIN_KEY },
        body: JSON.stringify({ status: "fixed", notes: "patched" }),
      }),
    );
    expect(ok.status).toBe(200);
  });

  it("rejects PATCH paths that are not a numeric id", async () => {
    const res = await handle(
      new Request("https://example.com/crashes/1/extra", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-Admin-Key": ADMIN_KEY },
        body: JSON.stringify({ status: "fixed" }),
      }),
    );
    expect(res.status).toBe(404);
  });
});

describe("parseCrashBody / parseListQuery", () => {
  it("treats empty optional strings as null (iOS SDK)", async () => {
    const parsed = await parseCrashBody({
      platform: "ios",
      app_version: "1.0.0",
      error_name: "FEEDBACK",
      message: "",
      stack_trace: "",
      user_id: "",
      context: { feedback_type: "bug_report", message: "hi" },
    });
    expect(parsed.message).toBeNull();
    expect(parsed.user_id).toBeNull();
    expect(parsed.feedback_type).toBe("bug_report");
  });

  it("rejects extra-large error_name", async () => {
    await expect(
      parseCrashBody({
        platform: "ios",
        app_version: "1.0.0",
        error_name: "e".repeat(300),
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("whitelists list filters", () => {
    expect(parseListQuery(new URL("https://x/crashes?status=new&limit=2"))).toEqual({
      status: "new",
      platform: null,
      limit: 2,
    });
    expect(() => parseListQuery(new URL("https://x/crashes?status=new;drop%20table"))).toThrow(
      ValidationError,
    );
  });
});
