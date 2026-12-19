import {
  CRASH_STATUSES,
  DEFAULT_LIST_LIMIT,
  FEEDBACK_TYPES,
  MAX_APP_VERSION,
  MAX_CONTEXT_JSON,
  MAX_DEVICE_INFO_JSON,
  MAX_ERROR_NAME,
  MAX_FEEDBACK_TYPE,
  MAX_FIX_COMMIT,
  MAX_FIX_PR_URL,
  MAX_LIST_LIMIT,
  MAX_MESSAGE,
  MAX_NOTES,
  MAX_STACK_TRACE,
  MAX_USER_ID,
  PLATFORMS,
  type CrashStatus,
  type FeedbackType,
  type Platform,
} from "./limits";

export type ValidatedCrash = {
  platform: Platform;
  app_version: string;
  error_name: string;
  message: string | null;
  stack_trace: string | null;
  user_id: string | null;
  device_info: string | null;
  context: string | null;
  feedback_type: FeedbackType | null;
  fingerprint: string;
};

export type ValidatedPatch = {
  status?: CrashStatus;
  fix_commit?: string | null;
  fix_pr_url?: string | null;
  notes?: string | null;
};

export class ValidationError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
  ) {
    super(message);
    this.name = "ValidationError";
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function boundedString(
  value: unknown,
  field: string,
  max: number,
  required: boolean,
): string | null {
  if (value === undefined || value === null) {
    if (required) throw new ValidationError(`Missing required field: ${field}`);
    return null;
  }
  if (typeof value !== "string") {
    throw new ValidationError(`${field} must be a string`);
  }
  if (value.length > max) {
    throw new ValidationError(`${field} exceeds ${max} characters`);
  }
  const trimmed = value.trim();
  if (required && trimmed.length === 0) {
    throw new ValidationError(`${field} must not be empty`);
  }
  return trimmed.length === 0 ? null : value;
}

function jsonColumn(
  value: unknown,
  field: string,
  max: number,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") {
    if (value.length > max) {
      throw new ValidationError(`${field} exceeds ${max} characters`);
    }
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new ValidationError(`${field} must be valid JSON`);
    }
    if (!isPlainObject(parsed) && !Array.isArray(parsed)) {
      throw new ValidationError(`${field} JSON must be an object or array`);
    }
    return trimmed;
  }
  if (!isPlainObject(value) && !Array.isArray(value)) {
    throw new ValidationError(`${field} must be an object, array, or JSON string`);
  }
  let encoded: string;
  try {
    encoded = JSON.stringify(value);
  } catch {
    throw new ValidationError(`${field} could not be serialized`);
  }
  if (encoded.length > max) {
    throw new ValidationError(`${field} exceeds ${max} characters`);
  }
  return encoded;
}

function parsePlatform(value: unknown): Platform {
  if (typeof value !== "string" || !PLATFORMS.includes(value as Platform)) {
    throw new ValidationError("platform must be 'ios' or 'backend'");
  }
  return value as Platform;
}

function parseFeedbackType(value: unknown): FeedbackType | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") {
    throw new ValidationError("feedback_type must be a string");
  }
  if (value.length > MAX_FEEDBACK_TYPE) {
    throw new ValidationError(`feedback_type exceeds ${MAX_FEEDBACK_TYPE} characters`);
  }
  if (!FEEDBACK_TYPES.includes(value as FeedbackType)) {
    throw new ValidationError("feedback_type is not an allowed value");
  }
  return value as FeedbackType;
}

export function isKSCrashPayload(body: Record<string, unknown>): boolean {
  const crash = body.crash;
  return isPlainObject(crash) && (isPlainObject(body.system) || isPlainObject(body.report));
}

function nestedString(obj: Record<string, unknown> | null, path: string[]): string | undefined {
  let current: unknown = obj;
  for (const key of path) {
    if (!isPlainObject(current)) return undefined;
    current = current[key];
  }
  return typeof current === "string" ? current : undefined;
}

function mapKSCrash(body: Record<string, unknown>): Record<string, unknown> {
  const crash = isPlainObject(body.crash) ? body.crash : null;
  const system = isPlainObject(body.system) ? body.system : null;
  const report = isPlainObject(body.report) ? body.report : null;
  const error = crash && isPlainObject(crash.error) ? crash.error : null;

  const errorName =
    nestedString(error, ["type"]) ||
    nestedString(error, ["mach", "exception_name"]) ||
    nestedString(error, ["nsexception", "name"]) ||
    "KSCrash";

  const message =
    nestedString(error, ["reason"]) ||
    nestedString(error, ["nsexception", "reason"]) ||
    null;

  let stackTrace: string | null = null;
  if (crash && crash.threads !== undefined) {
    try {
      stackTrace = JSON.stringify(crash.threads);
    } catch {
      stackTrace = null;
    }
  }

  const appVersion =
    nestedString(system, ["CFBundleShortVersionString"]) ||
    nestedString(system, ["app_short_version"]) ||
    nestedString(report, ["version"]) ||
    "unknown";

  return {
    platform: "ios",
    app_version: appVersion,
    error_name: errorName,
    message,
    stack_trace: stackTrace,
    user_id: null,
    device_info: system,
    context: {
      source: "kscrash",
      report_id: nestedString(report, ["id"]) ?? null,
    },
  };
}

export async function fingerprintFor(input: {
  platform: string;
  error_name: string;
  stack_trace: string | null;
}): Promise<string> {
  const basis = `${input.platform}|${input.error_name}|${(input.stack_trace ?? "").slice(0, 2048)}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(basis));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function parseCrashBody(raw: unknown): Promise<ValidatedCrash> {
  if (!isPlainObject(raw)) {
    throw new ValidationError("JSON body must be an object");
  }

  const source = isKSCrashPayload(raw) ? mapKSCrash(raw) : raw;

  const platform = parsePlatform(source.platform);
  const appVersion = boundedString(source.app_version, "app_version", MAX_APP_VERSION, true);
  const errorName = boundedString(source.error_name, "error_name", MAX_ERROR_NAME, true);
  if (!appVersion || !errorName) {
    throw new ValidationError("Missing required fields: platform, app_version, error_name");
  }

  const contextObj = isPlainObject(source.context) ? source.context : null;
  const feedbackType = parseFeedbackType(
    source.feedback_type ?? contextObj?.feedback_type,
  );

  const message = boundedString(source.message, "message", MAX_MESSAGE, false);
  const stackTrace = boundedString(source.stack_trace, "stack_trace", MAX_STACK_TRACE, false);
  const userId = boundedString(source.user_id, "user_id", MAX_USER_ID, false);
  const deviceInfo = jsonColumn(source.device_info, "device_info", MAX_DEVICE_INFO_JSON);
  const context = jsonColumn(source.context, "context", MAX_CONTEXT_JSON);

  const crash: ValidatedCrash = {
    platform,
    app_version: appVersion,
    error_name: errorName,
    message,
    stack_trace: stackTrace,
    user_id: userId,
    device_info: deviceInfo,
    context,
    feedback_type: feedbackType,
    fingerprint: "",
  };
  crash.fingerprint = await fingerprintFor(crash);
  return crash;
}

export function parsePatchBody(raw: unknown): ValidatedPatch {
  if (!isPlainObject(raw)) {
    throw new ValidationError("JSON body must be an object");
  }

  const patch: ValidatedPatch = {};

  if (raw.status !== undefined) {
    if (typeof raw.status !== "string" || !CRASH_STATUSES.includes(raw.status as CrashStatus)) {
      throw new ValidationError("status is not an allowed value");
    }
    patch.status = raw.status as CrashStatus;
  }

  if (raw.fix_commit !== undefined) {
    patch.fix_commit = boundedString(raw.fix_commit, "fix_commit", MAX_FIX_COMMIT, false);
  }
  if (raw.fix_pr_url !== undefined) {
    const url = boundedString(raw.fix_pr_url, "fix_pr_url", MAX_FIX_PR_URL, false);
    if (url && !/^https:\/\//i.test(url)) {
      throw new ValidationError("fix_pr_url must be an https URL");
    }
    patch.fix_pr_url = url;
  }
  if (raw.notes !== undefined) {
    patch.notes = boundedString(raw.notes, "notes", MAX_NOTES, false);
  }

  if (
    patch.status === undefined &&
    patch.fix_commit === undefined &&
    patch.fix_pr_url === undefined &&
    patch.notes === undefined
  ) {
    throw new ValidationError("No fields to update");
  }

  return patch;
}

export function parseCrashId(pathname: string): number | null {
  const match = /^\/crashes\/(\d+)$/.exec(pathname);
  if (!match) return null;
  const id = Number(match[1]);
  if (!Number.isInteger(id) || id < 1) return null;
  return id;
}

export function parseListQuery(url: URL): {
  status: CrashStatus | null;
  platform: Platform | null;
  limit: number;
} {
  const statusParam = url.searchParams.get("status");
  const platformParam = url.searchParams.get("platform");
  const limitParam = url.searchParams.get("limit");

  let status: CrashStatus | null = null;
  if (statusParam !== null && statusParam !== "") {
    if (!CRASH_STATUSES.includes(statusParam as CrashStatus)) {
      throw new ValidationError("status is not an allowed value");
    }
    status = statusParam as CrashStatus;
  }

  let platform: Platform | null = null;
  if (platformParam !== null && platformParam !== "") {
    if (!PLATFORMS.includes(platformParam as Platform)) {
      throw new ValidationError("platform must be 'ios' or 'backend'");
    }
    platform = platformParam as Platform;
  }

  let limit = DEFAULT_LIST_LIMIT;
  if (limitParam !== null && limitParam !== "") {
    const parsed = Number(limitParam);
    if (!Number.isInteger(parsed) || parsed < 1) {
      throw new ValidationError("limit must be a positive integer");
    }
    limit = Math.min(parsed, MAX_LIST_LIMIT);
  }

  return { status, platform, limit };
}
