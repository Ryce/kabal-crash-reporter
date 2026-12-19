/**
 * Constant-time secret comparison. Hash first so length cannot leak via
 * timingSafeEqual throwing on mismatched sizes.
 */
export async function secretsMatch(
  provided: string,
  expected: string,
): Promise<boolean> {
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(left, right);
}

export function headerValue(request: Request, name: string): string {
  return request.headers.get(name)?.trim() ?? "";
}

export async function matchesSecret(
  provided: string,
  expected: string | undefined,
): Promise<boolean> {
  if (!provided || !expected) return false;
  return secretsMatch(provided, expected);
}
