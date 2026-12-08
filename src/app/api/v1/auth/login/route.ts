import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolveLoginTenantIds, withTenantRls } from "@/lib/prisma";
import { checkRateLimit, problemJson } from "@/lib/smm/api-helpers";
import {
  normalizeRole,
  setSessionCookie,
  signSessionToken,
  verifyPassword,
} from "@/lib/smm/auth";

const loginSchema = z.object({
  email: z.string().trim().email("Provide a valid email address"),
  password: z
    .string()
    .min(1, "Password is required")
    .max(128, "Password must be at most 128 characters"),
  workspaceSlug: z.string().trim().min(1).optional(),
});

interface VerifiedMembership {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  roleName: string;
  tenantId: string;
  workspace: {
    id: string;
    slug: string;
    name: string;
    status: string;
  };
}

export async function POST(request: NextRequest) {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "127.0.0.1";
  const rl = checkRateLimit({
    key: `smm-auth-login:${ip}`,
    maxRequests: 30,
    windowMs: 60_000,
  });

  if (!rl.allowed) {
    return problemJson({
      status: 429,
      code: "ERR-4290",
      title: "Too Many Login Attempts",
      detail: "Rate limit exceeded. Please wait before trying again.",
      instance: "/api/v1/auth/login",
      headers: { "Retry-After": String(rl.retryAfterSeconds) },
    });
  }

  const body = await request.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Credentials Format",
      detail: "Provide both email and password.",
      instance: "/api/v1/auth/login",
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const normalizedEmail = parsed.data.email.toLowerCase();
  const emailRl = checkRateLimit({
    key: `smm-auth-login:email:${normalizedEmail}`,
    maxRequests: 15,
    windowMs: 60_000,
  });

  if (!emailRl.allowed) {
    return problemJson({
      status: 429,
      code: "ERR-4290",
      title: "Too Many Login Attempts",
      detail:
        "Rate limit exceeded for this account. Please wait before trying again.",
      instance: "/api/v1/auth/login",
      headers: { "Retry-After": String(emailRl.retryAfterSeconds) },
    });
  }

  const candidateTenantIds = await resolveLoginTenantIds(normalizedEmail);

  const matchedMemberships: VerifiedMembership[] = [];

  for (const candidateTenantId of candidateTenantIds) {
    const found = await withTenantRls(candidateTenantId, (tx) =>
      tx.workspaceUser.findFirst({
        where: {
          tenantId: candidateTenantId,
          email: normalizedEmail,
          isActive: true,
        },
        select: {
          id: true,
          email: true,
          passwordHash: true,
          firstName: true,
          lastName: true,
          roleName: true,
          tenantId: true,
          workspace: {
            select: {
              id: true,
              slug: true,
              name: true,
              status: true,
            },
          },
        },
      })
    );

    if (
      found &&
      found.workspace.status === "active" &&
      verifyPassword(parsed.data.password, found.passwordHash)
    ) {
      matchedMemberships.push({
        id: found.id,
        email: found.email,
        firstName: found.firstName,
        lastName: found.lastName,
        roleName: found.roleName,
        tenantId: found.tenantId,
        workspace: found.workspace,
      });
    }
  }

  if (matchedMemberships.length === 0) {
    return problemJson({
      status: 401,
      code: "ERR-4010",
      title: "Invalid Email or Password",
      detail: "Check your credentials and try again.",
      instance: "/api/v1/auth/login",
    });
  }

  let selected: VerifiedMembership | undefined;

  if (parsed.data.workspaceSlug) {
    selected = matchedMemberships.find(
      (m) => m.workspace.slug === parsed.data.workspaceSlug
    );
    if (!selected) {
      return problemJson({
        status: 403,
        code: "ERR-4030",
        title: "Workspace Access Denied",
        detail: "Your account does not have active access to the requested workspace.",
        instance: "/api/v1/auth/login",
      });
    }
  } else if (matchedMemberships.length > 1) {
    const sortedWorkspaces = matchedMemberships
      .map((m) => ({
        id: m.workspace.id,
        slug: m.workspace.slug,
        name: m.workspace.name,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    return NextResponse.json({
      requiresWorkspaceSelection: true,
      workspaces: sortedWorkspaces,
    });
  } else {
    selected = matchedMemberships[0];
  }

  const role = normalizeRole(selected.roleName);
  const fullName = `${selected.firstName} ${selected.lastName}`.trim();
  const authorizedTenants = Array.from(
    new Set(matchedMemberships.map((m) => m.tenantId))
  );

  const token = signSessionToken({
    sub: selected.id,
    email: selected.email,
    name: fullName,
    role,
    tenant_id: selected.tenantId,
    authorized_tenants: authorizedTenants,
  });

  const res = NextResponse.json({
    requiresWorkspaceSelection: false,
    token,
    user: {
      id: selected.id,
      email: selected.email,
      name: fullName,
      role,
      tenant_id: selected.tenantId,
      workspace_slug: selected.workspace.slug,
      workspace_name: selected.workspace.name,
    },
  });

  setSessionCookie(res, token, request);
  return res;
}
