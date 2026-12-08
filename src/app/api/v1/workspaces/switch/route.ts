import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma, withTenantRls } from "@/lib/prisma";
import {
  checkRateLimit,
  checkSmmModuleAccess,
  problemJson,
} from "@/lib/smm/api-helpers";
import {
  isBearerAuthRequest,
  normalizeRole,
  requireWorkspaceAuth,
  setSessionCookie,
  signSessionToken,
  verifyPassword,
} from "@/lib/smm/auth";

const switchWorkspaceSchema = z
  .object({
    workspaceId: z.string().trim().min(1).optional(),
    workspaceSlug: z.string().trim().min(1).optional(),
    password: z.string().min(1).max(128).optional(),
  })
  .refine((data) => Boolean(data.workspaceId || data.workspaceSlug), {
    message: "Provide either workspaceId or workspaceSlug",
  });

export async function POST(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    instance: "/api/v1/workspaces/switch",
  });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = switchWorkspaceSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Workspace Switch Request",
      detail: "Provide a target workspaceId or workspaceSlug.",
      instance: "/api/v1/workspaces/switch",
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const targetWorkspace = await prisma.workspace.findFirst({
    where: parsed.data.workspaceId
      ? { id: parsed.data.workspaceId }
      : { slug: parsed.data.workspaceSlug },
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
    },
  });

  if (!targetWorkspace) {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Workspace Not Found",
      detail: "The requested target workspace does not exist.",
      instance: "/api/v1/workspaces/switch",
    });
  }

  const entitlement = await checkSmmModuleAccess(targetWorkspace.id);
  if (!entitlement.allowed) {
    return problemJson({
      status: 403,
      code: "ERR-4030",
      title: "Workspace Access Denied",
      detail:
        entitlement.reason ??
        "The target workspace is not currently active.",
      instance: "/api/v1/workspaces/switch",
    });
  }

  const membership = await withTenantRls(targetWorkspace.id, (tx) =>
    tx.workspaceUser.findFirst({
      where: {
        tenantId: targetWorkspace.id,
        email: auth.session.email.toLowerCase(),
        isActive: true,
      },
      select: {
        id: true,
        email: true,
        passwordHash: true,
        firstName: true,
        lastName: true,
        roleName: true,
      },
    })
  );

  if (!membership) {
    return problemJson({
      status: 403,
      code: "ERR-4030",
      title: "Workspace Membership Required",
      detail:
        "You do not have an active membership in the requested workspace.",
      instance: "/api/v1/workspaces/switch",
    });
  }

  const isAlreadyAuthorized = auth.session.authorized_tenants.includes(
    targetWorkspace.id
  );
  let nextAuthorizedTenants = auth.session.authorized_tenants;

  if (!isAlreadyAuthorized) {
    if (!parsed.data.password) {
      return problemJson({
        status: 403,
        code: "ERR-4030",
        title: "Workspace Switch Not Authorized",
        detail:
          "This workspace is not authorized for your current session. Verify your workspace password to switch.",
        instance: "/api/v1/workspaces/switch",
      });
    }

    const normalizedEmail = auth.session.email.trim().toLowerCase();
    const ip =
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "127.0.0.1";

    const targetRl = checkRateLimit({
      key: `smm-ws-switch-stepup:target:${targetWorkspace.id}:${normalizedEmail}`,
      maxRequests: 10,
      windowMs: 60_000,
    });
    const callerRl = checkRateLimit({
      key: `smm-ws-switch-stepup:caller:${auth.session.sub}:${ip}`,
      maxRequests: 10,
      windowMs: 60_000,
    });

    if (!targetRl.allowed || !callerRl.allowed) {
      const retryAfterSeconds = !targetRl.allowed && !callerRl.allowed
        ? Math.max(targetRl.retryAfterSeconds, callerRl.retryAfterSeconds)
        : !targetRl.allowed
          ? targetRl.retryAfterSeconds
          : callerRl.retryAfterSeconds;

      return problemJson({
        status: 429,
        code: "ERR-4290",
        title: "Too Many Workspace Switch Attempts",
        detail:
          "Rate limit exceeded for workspace password verification. Please wait before trying again.",
        instance: "/api/v1/workspaces/switch",
        headers: { "Retry-After": String(retryAfterSeconds) },
      });
    }

    if (!verifyPassword(parsed.data.password, membership.passwordHash)) {
      return problemJson({
        status: 403,
        code: "ERR-4030",
        title: "Workspace Switch Not Authorized",
        detail:
          "This workspace is not authorized for your current session. Verify your workspace password to switch.",
        instance: "/api/v1/workspaces/switch",
      });
    }
    nextAuthorizedTenants = Array.from(
      new Set([...auth.session.authorized_tenants, targetWorkspace.id])
    );
  }

  const role = normalizeRole(membership.roleName);
  const fullName = `${membership.firstName} ${membership.lastName}`.trim();

  const token = signSessionToken({
    sub: membership.id,
    email: membership.email,
    name: fullName,
    role,
    tenant_id: targetWorkspace.id,
    authorized_tenants: nextAuthorizedTenants,
  });

  const isBearer = isBearerAuthRequest(request);
  const res = NextResponse.json(
    {
      ...(isBearer ? { token } : {}),
      workspace: {
        id: targetWorkspace.id,
        name: targetWorkspace.name,
        slug: targetWorkspace.slug,
      },
      user: {
        id: membership.id,
        email: membership.email,
        name: fullName,
        role,
        tenant_id: targetWorkspace.id,
      },
    },
    {
      headers: { "X-Tenant-ID": targetWorkspace.id },
    }
  );

  setSessionCookie(res, token, request);
  return res;
}
