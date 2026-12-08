import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma, withTenantRls } from "@/lib/prisma";
import {
  isPrismaUniqueConstraintError,
  problemJson,
  seedDefaultTrendCategories,
  slugify,
} from "@/lib/smm/api-helpers";
import {
  isBearerAuthRequest,
  listAuthorizedWorkspaces,
  requireWorkspaceAuth,
  setSessionCookie,
  signSessionToken,
} from "@/lib/smm/auth";

const BRAND_VOICES = [
  "Educational",
  "Bold",
  "Witty",
  "Direct",
  "Storytelling",
] as const;

const createWorkspaceSchema = z.object({
  name: z.string().trim().min(2, "Workspace name must be at least 2 characters").max(100),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      "Slug may only contain lowercase letters, numbers, and hyphens"
    )
    .max(64)
    .optional(),
  brandVoice: z.enum(BRAND_VOICES).optional().default("Direct"),
  brandContext: z.string().trim().max(2000).optional().default(""),
  targetAudience: z.string().trim().max(500).optional().default(""),
  timezone: z.string().trim().min(1).max(64).optional().default("America/New_York"),
});

export async function GET(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    instance: "/api/v1/workspaces",
  });
  if (!auth.ok) return auth.response;

  const workspaces = await listAuthorizedWorkspaces(
    auth.session.email,
    auth.session.authorized_tenants
  );

  return NextResponse.json(
    {
      activeTenantId: auth.tenantId,
      workspaces,
    },
    {
      headers: { "X-Tenant-ID": auth.tenantId },
    }
  );
}

export async function POST(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin"],
    instance: "/api/v1/workspaces",
  });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = createWorkspaceSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Workspace Payload",
      detail: "Check the workspace fields and try again.",
      instance: "/api/v1/workspaces",
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const resolvedSlug = parsed.data.slug || slugify(parsed.data.name);
  if (!resolvedSlug) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Workspace Slug",
      detail: "Provide a valid workspace name or explicit URL slug.",
      instance: "/api/v1/workspaces",
      validationErrors: [
        { field: "slug", reason: "Could not derive a valid slug from name" },
      ],
    });
  }

  const existingSlug = await prisma.workspace.findUnique({
    where: { slug: resolvedSlug },
    select: { id: true },
  });
  if (existingSlug) {
    return problemJson({
      status: 409,
      code: "ERR-4090",
      title: "Workspace Slug Already Exists",
      detail: `A workspace with slug "${resolvedSlug}" already exists.`,
      instance: "/api/v1/workspaces",
    });
  }

  // Carry over creator's password hash & profile from current workspace so they can
  // immediately switch and authenticate into the newly created workspace.
  const creatorRecord = await withTenantRls(auth.tenantId, (tx) =>
    tx.workspaceUser.findFirst({
      where: {
        id: auth.session.sub,
        tenantId: auth.tenantId,
        isActive: true,
      },
      select: {
        passwordHash: true,
        firstName: true,
        lastName: true,
      },
    })
  );

  if (!creatorRecord || !creatorRecord.passwordHash) {
    return problemJson({
      status: 401,
      code: "ERR-4010",
      title: "Creator Account Not Active",
      detail:
        "Your active workspace user record could not be verified. Please sign in again.",
      instance: "/api/v1/workspaces",
    });
  }

  let created: {
    workspace: {
      id: string;
      name: string;
      slug: string;
      brandVoice: string;
      brandContext: string;
      targetAudience: string;
      timezone: string;
      status: string;
      createdAt: Date;
    };
    categoriesSeeded: number;
    membership: {
      id: string;
      email: string;
      firstName: string;
      lastName: string;
      roleName: string;
      isActive: boolean;
    };
  };

  try {
    created = await prisma.$transaction(
      async (tx) => {
        const newWorkspace = await tx.workspace.create({
          data: {
            name: parsed.data.name,
            slug: resolvedSlug,
            brandVoice: parsed.data.brandVoice,
            brandContext: parsed.data.brandContext,
            targetAudience: parsed.data.targetAudience,
            timezone: parsed.data.timezone,
            status: "active",
          },
          select: {
            id: true,
            name: true,
            slug: true,
            brandVoice: true,
            brandContext: true,
            targetAudience: true,
            timezone: true,
            status: true,
            createdAt: true,
          },
        });

        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${newWorkspace.id}, true)`;

        const categoriesSeeded = await seedDefaultTrendCategories(
          tx,
          newWorkspace.id
        );
        const membership = await tx.workspaceUser.create({
          data: {
            tenantId: newWorkspace.id,
            email: auth.session.email.toLowerCase(),
            passwordHash: creatorRecord.passwordHash,
            firstName: creatorRecord.firstName,
            lastName: creatorRecord.lastName,
            roleName: "workspace_admin",
            isActive: true,
          },
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            roleName: true,
            isActive: true,
          },
        });

        return {
          workspace: newWorkspace,
          categoriesSeeded,
          membership,
        };
      },
      { maxWait: 5000, timeout: 15000 }
    );
  } catch (error) {
    if (isPrismaUniqueConstraintError(error)) {
      return problemJson({
        status: 409,
        code: "ERR-4090",
        title: "Workspace Slug Already Exists",
        detail: `A workspace with slug "${resolvedSlug}" already exists.`,
        instance: "/api/v1/workspaces",
      });
    }
    throw error;
  }

  const updatedAuthorizedTenants = Array.from(
    new Set([...auth.session.authorized_tenants, created.workspace.id])
  );
  const refreshedToken = signSessionToken({
    sub: auth.session.sub,
    email: auth.session.email,
    name: auth.session.name,
    role: auth.session.role,
    tenant_id: auth.tenantId,
    authorized_tenants: updatedAuthorizedTenants,
  });

  const isBearer = isBearerAuthRequest(request);
  const res = NextResponse.json(
    {
      workspace: created.workspace,
      categoriesSeeded: created.categoriesSeeded,
      membership: created.membership,
      ...(isBearer ? { token: refreshedToken } : {}),
    },
    {
      status: 201,
      headers: { "X-Tenant-ID": created.workspace.id },
    }
  );

  setSessionCookie(res, refreshedToken, request);
  return res;
}
