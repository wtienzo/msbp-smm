/**
 * Route access classification and post-login redirect sanitization for MSBP-SMM.
 * Every workspace page is protected by default unless explicitly allowlisted here.
 */
export const PUBLIC_EXACT_PATHS = [
  "/login",
  "/api/v1/auth/login",
  "/api/v1/auth/logout",
  "/api/v1/cron/daily-refresh",
  "/favicon.ico",
  "/robots.txt",
  "/sitemap.xml",
] as const;

export const PUBLIC_PREFIXES = ["/_next/static/", "/_next/image/"] as const;

const STATIC_ASSET_PATTERN =
  /\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|woff|woff2|ttf|map)$/i;

export function isPublicPath(pathname: string): boolean {
  if (
    (PUBLIC_EXACT_PATHS as readonly string[]).includes(pathname) ||
    pathname.startsWith("/login/")
  ) {
    return true;
  }

  if (PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    return true;
  }

  if (STATIC_ASSET_PATTERN.test(pathname)) {
    return true;
  }

  return false;
}

export function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

/**
 * Sanitizes post-login redirect targets to internal relative paths only,
 * preventing open-redirect vulnerabilities and /login redirect loops.
 */
export function sanitizeNextPath(next: string | null | undefined): string {
  if (!next) return "/";
  const trimmed = next.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\")
  ) {
    return "/";
  }
  if (
    trimmed === "/login" ||
    trimmed.startsWith("/login?") ||
    trimmed.startsWith("/login/")
  ) {
    return "/";
  }
  return trimmed;
}
