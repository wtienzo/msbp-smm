import crypto from "node:crypto";
import { cookies } from "next/headers";
import type { NextRequest, NextResponse } from "next/server";
import { resolveLoginTenantIds, withTenantRls } from "@/lib/prisma";
import { checkSmmModuleAccess, problemJson } from "./api-helpers";

export const SESSION_COOKIE_NAME = "smm_session";
export const SMM_ROLES = ["workspace_admin", "marketer", "viewer"] as const;
export type SmmRole = (typeof SMM_ROLES)[number];

export interface SmmSessionClaims {
  sid: string;
  sub: string;
  email: string;
  name: string;
  role: SmmRole;
  tenant_id: string;
  iat: number;
  exp: number;
}

export interface UserWorkspaceMembership {
  id: string;
  name: string;
  slug: string;
  role: SmmRole;
  brandVoice: string;
  timezone: string;
  status: string;
}

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

function getSigningSecret(): string {
  return (
    process.env.SMM_AUTH_SECRET ||
    process.env.MSBP_AUTH_SECRET ||
    "smm-dev-signing-secret-change-in-production-32chars"
  );
}

/**
 * Demo credentials are hidden in production unless NEXT_PUBLIC_DEMO_MODE="true".
 */
export function isDemoModeEnabled(): boolean {
  return (
    process.env.NODE_ENV !== "production" ||
    process.env.NEXT_PUBLIC_DEMO_MODE === "true"
  );
}

export function isValidRole(value: string): value is SmmRole {
  return (SMM_ROLES as readonly string[]).includes(value);
}

export function normalizeRole(value: string): SmmRole {
  return isValidRole(value) ? value : "viewer";
}

/**
 * Hashes a plaintext password using Node's built-in scrypt with a 16-byte random salt.
 * Format: scrypt$<16-byte-hex-salt>$<64-byte-hex-derived>
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

/**
 * Constant-time password verification against scrypt$<salt>$<derived> hashes.
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.startsWith("scrypt$")) return false;
  const parts = storedHash.split("$");
  if (parts.length !== 3) return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex || !/^[0-9a-f]+$/i.test(expectedHex)) return false;

  const expected = Buffer.from(expectedHex, "hex");
  if (expected.length !== 64) return false;

  const derived = crypto.scryptSync(password, salt, 64);
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Generates a high-entropy one-time temporary password for admin-created teammates.
 */
export function generateTemporaryPassword(): string {
  return `${crypto.randomBytes(12).toString("base64url")}!9Aa`;
}

/**
 * Signs an HMAC-SHA256 compact JWT with a fresh session ID (sid) to prevent session fixation.
 */
export function signSessionToken(
  payload: Omit<SmmSessionClaims, "sid" | "iat" | "exp">
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const claims: SmmSessionClaims = {
    ...payload,
    sid: crypto.randomUUID(),
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS,
  };
  const headerB64 = Buffer.from(
    JSON.stringify({ alg: "HS256", typ: "JWT" })
  ).toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const sig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(`${headerB64}.${payloadB64}`)
    .digest("base64url");
  return `${headerB64}.${payloadB64}.${sig}`;
}

/**
 * Verifies an HMAC-SHA256 smm_session token with timingSafeEqual and expiration check.
 */
export function verifySessionToken(
  token: string | null | undefined
): SmmSessionClaims | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  const expectedSig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(`${headerB64}.${payloadB64}`)
    .digest("base64url");

  const sigBuf = Buffer.from(sigB64);
  const expBuf = Buffer.from(expectedSig);
  if (
    sigBuf.length !== expBuf.length ||
    !crypto.timingSafeEqual(sigBuf, expBuf)
  ) {
    return null;
  }

  try {
    const claims = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8")
    ) as Partial<SmmSessionClaims>;

    if (
      typeof claims.sid !== "string" ||
      typeof claims.sub !== "string" ||
      typeof claims.email !== "string" ||
      typeof claims.name !== "string" ||
      typeof claims.tenant_id !== "string" ||
      typeof claims.role !== "string" ||
      !isValidRole(claims.role) ||
      typeof claims.iat !== "number" ||
      typeof claims.exp !== "number"
    ) {
      return null;
    }

    if (claims.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }

    return claims as SmmSessionClaims;
  } catch {
    return null;
  }
}

/**
 * Determines whether the Secure cookie flag should be set.
 * Enforces Secure in production / HTTPS while allowing local loopback HTTP E2E runs.
 */
export function isSecureRequest(request?: NextRequest): boolean {
  if (!request) return process.env.NODE_ENV === "production";
  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  if (forwardedProto) {
    return forwardedProto === "https";
  }
  if (request.nextUrl.protocol === "https:") {
    return true;
  }
  const hostname = request.nextUrl.hostname;
  if (hostname === "localhost" || hostname === "127.0.0.1") {
    return false;
  }
  return process.env.NODE_ENV === "production";
}

export function setSessionCookie(
  response: NextResponse,
  token: string,
  request?: NextRequest
): void {
  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: isSecureRequest(request),
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export function clearSessionCookie(
  response: NextResponse,
  request?: NextRequest
): void {
  response.cookies.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    secure: isSecureRequest(request),
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}

/**
 * Reads authenticated session from Authorization: Bearer header or HttpOnly smm_session cookie.
 */
export async function getSession(
  request?: NextRequest
): Promise<SmmSessionClaims | null> {
  if (request) {
    const authHeader = request.headers.get("authorization");
    if (authHeader?.startsWith("Bearer ")) {
      const token = authHeader.slice(7).trim();
      return verifySessionToken(token);
    }

    const reqCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;
    if (reqCookie) {
      return verifySessionToken(reqCookie);
    }

    return null;
  }

  try {
    const cookieStore = await cookies();
    const cookieToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    if (cookieToken) {
      return verifySessionToken(cookieToken);
    }
  } catch {
    // Non-request context (e.g. CLI verification scripts)
  }

  return null;
}

/**
 * Fail-closed workspace authentication, tenant binding, RBAC, and module entitlement guard
 * for 100% of internal /api/v1/* endpoints.
 */
export async function requireWorkspaceAuth(
  request: NextRequest,
  options?: {
    roles?: SmmRole[];
    instance?: string;
  }
): Promise<
  | { ok: true; session: SmmSessionClaims; tenantId: string }
  | { ok: false; response: NextResponse }
> {
  const instance = options?.instance ?? new URL(request.url).pathname;
  const session = await getSession(request);

  if (!session) {
    return {
      ok: false,
      response: problemJson({
        status: 401,
        code: "ERR-4010",
        title: "Authentication Required",
        detail: "Provide a valid Bearer token or sign in to access this endpoint.",
        instance,
      }),
    };
  }

  // Fail closed when an explicit X-Tenant-ID header mismatches session.tenant_id
  const explicitTenantHeader = request.headers.get("x-tenant-id")?.trim();
  if (explicitTenantHeader && explicitTenantHeader !== session.tenant_id) {
    return {
      ok: false,
      response: problemJson({
        status: 403,
        code: "ERR-4030",
        title: "Cross-Tenant Access Denied",
        detail:
          "The explicit X-Tenant-ID header does not match your authenticated workspace session.",
        instance,
      }),
    };
  }

  // Enforce RBAC role matrix
  if (
    options?.roles &&
    options.roles.length > 0 &&
    !options.roles.includes(session.role)
  ) {
    return {
      ok: false,
      response: problemJson({
        status: 403,
        code: "ERR-4030",
        title: "Insufficient Role Permissions",
        detail: `Role "${session.role}" is not permitted to perform this action.`,
        instance,
      }),
    };
  }

  // MSBP Phase 4 module entitlement seam
  const entitlement = await checkSmmModuleAccess(session.tenant_id);
  if (!entitlement.allowed) {
    return {
      ok: false,
      response: problemJson({
        status: 403,
        code: "ERR-4030",
        title: "Workspace Module Access Denied",
        detail:
          entitlement.reason ??
          "The Social Media Manager module is not active for this workspace.",
        instance,
      }),
    };
  }

  return { ok: true, session, tenantId: session.tenant_id };
}

/**
 * Lists all active workspaces an email belongs to while strictly honoring PostgreSQL 16 RLS.
 */
export async function listWorkspacesForEmail(
  email: string
): Promise<UserWorkspaceMembership[]> {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) return [];

  const candidateTenantIds = await resolveLoginTenantIds(normalizedEmail);
  const memberships: UserWorkspaceMembership[] = [];

  for (const tenantId of candidateTenantIds) {
    const member = await withTenantRls(tenantId, (tx) =>
      tx.workspaceUser.findFirst({
        where: {
          tenantId,
          email: normalizedEmail,
          isActive: true,
        },
        select: {
          roleName: true,
          workspace: {
            select: {
              id: true,
              name: true,
              slug: true,
              brandVoice: true,
              timezone: true,
              status: true,
            },
          },
        },
      })
    );

    if (member && member.workspace.status === "active") {
      memberships.push({
        id: member.workspace.id,
        name: member.workspace.name,
        slug: member.workspace.slug,
        role: normalizeRole(member.roleName),
        brandVoice: member.workspace.brandVoice,
        timezone: member.workspace.timezone,
        status: member.workspace.status,
      });
    }
  }

  memberships.sort((a, b) => a.name.localeCompare(b.name));
  return memberships;
}
