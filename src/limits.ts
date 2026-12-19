/** Hard limits for untrusted crash payloads. Tuned above typical iOS reports. */
export const MAX_BODY_BYTES = 256 * 1024;
export const MAX_ERROR_NAME = 256;
export const MAX_APP_VERSION = 64;
export const MAX_MESSAGE = 8 * 1024;
export const MAX_STACK_TRACE = 64 * 1024;
export const MAX_USER_ID = 256;
export const MAX_DEVICE_INFO_JSON = 8 * 1024;
export const MAX_CONTEXT_JSON = 32 * 1024;
export const MAX_FEEDBACK_TYPE = 64;
export const MAX_NOTES = 8 * 1024;
export const MAX_FIX_COMMIT = 64;
export const MAX_FIX_PR_URL = 512;
export const MAX_LIST_LIMIT = 100;
export const DEFAULT_LIST_LIMIT = 50;

export const PLATFORMS = ["ios", "backend"] as const;
export type Platform = (typeof PLATFORMS)[number];

export const CRASH_STATUSES = [
  "new",
  "acknowledged",
  "fixing",
  "fixed",
  "ignored",
] as const;
export type CrashStatus = (typeof CRASH_STATUSES)[number];

export const FEEDBACK_TYPES = [
  "onboarding",
  "settings",
  "bug_report",
  "feature_request",
  "general",
] as const;
export type FeedbackType = (typeof FEEDBACK_TYPES)[number];
