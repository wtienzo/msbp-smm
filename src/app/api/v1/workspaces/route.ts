import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma, withTenantRls } from "@/lib/prisma";
import {
  problemJson,
  seedDefaultTrendCategories,
  slugify,
} from "@/lib/smm/api-helpers";
import {
  listWorkspacesForEmail,
  requireWorkspaceAuth,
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

  const workspaces = await listWorkspacesForEmail(auth.session.email);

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
        tenantId: auth.tenantId,
        email: auth.session.email.toLowerCase(),
        isActive: true,
      },
      select: {
        passwordHash: true,
        firstName: true,
        lastName: true,
      },
    })
  );

  const fallbackNameParts = auth.session.name.trim().split(/\s+/);
  const firstName = creatorRecord?.firstName || fallbackNameParts[0] || "Workspace";
  const lastName =
    creatorRecord?.lastName || fallbackNameParts.slice(1).join(" ") || "Admin";
  const passwordHash = creatorRecord?.passwordHash ?? "";

  const newWorkspace = await prisma.workspace.create({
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

  const { categoriesSeeded, membership } = await withTenantRls(
    newWorkspace.id,
    async (tx) => {
      const seededCount = await seedDefaultTrendCategories(tx, newWorkspace.id);
      const createdMember = await tx.workspaceUser.create({
        data: {
          tenantId: newWorkspace.id,
          email: auth.session.email.toLowerCase(),
          passwordHash,
          firstName,
          lastName,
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
      return { categoriesSeeded: seededCount, membership: createdMember };
    }
  );

  return NextResponse.json(
    {
      workspace: newWorkspace,
      categoriesSeeded,
      membership,
    },
    {
      status: 201,
      headers: { "X-Tenant-ID": newWorkspace.id },
    }
  );
}
