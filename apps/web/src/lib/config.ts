const DEFAULT_API_BASE_URL = "http://localhost:4000";

/**
 * Returns the configured API base URL without a trailing slash.
 */
export function getApiBaseUrl(
  env: Record<string, string | undefined> = process.env,
): string {
  const raw = env.NEXT_PUBLIC_API_URL?.trim();
  const baseUrl = raw && raw.length > 0 ? raw : DEFAULT_API_BASE_URL;
  return baseUrl.replace(/\/+$/, "");
}
