import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/smm/auth";
import { isApiPath, isPublicPath } from "@/lib/smm/route-access";

/**
 * Next.js 16 Proxy guard (Node.js runtime) for MSBP-SMM workspace routes.
 * Redirects unauthenticated page visits to /login while allowing public auth,
 * cron, and static asset paths. API routes handle auth via requireWorkspaceAuth()
 * so they return RFC 7807 401/403 JSON instead of HTML redirects.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (isPublicPath(pathname) || isApiPath(pathname)) {
    return NextResponse.next();
  }

  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const session = verifySessionToken(token);

  if (!session) {
    const loginUrl = new URL("/login", request.url);
    const requestedPath = `${pathname}${search}`;
    if (requestedPath && requestedPath !== "/") {
      loginUrl.searchParams.set("next", requestedPath);
    }
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
