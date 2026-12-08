import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withTenantRls } from "@/lib/prisma";
import { problemJson } from "@/lib/smm/api-helpers";
import { SMM_ROLES, requireWorkspaceAuth } from "@/lib/smm/auth";

const updateUserSchema = z
  .object({
    roleName: z.enum(SMM_ROLES).optional(),
    isActive: z.boolean().optional(),
    firstName: z.string().trim().min(1).max(80).optional(),
    lastName: z.string().trim().min(1).max(80).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Provide at least one field to update",
  });

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/users/${id}`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin"],
    instance,
  });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = updateUserSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid User Update",
      detail: "Provide valid teammate fields to update.",
      instance,
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const outcome = await withTenantRls(auth.tenantId, async (tx) => {
    const target = await tx.workspaceUser.findFirst({
      where: { id, tenantId: auth.tenantId },
      select: {
        id: true,
        roleName: true,
        isActive: true,
      },
    });

    if (!target) {
      return { status: "not_found" as const };
    }

    const removesAdminCapability =
      target.roleName === "workspace_admin" &&
      target.isActive &&
      (parsed.data.isActive === false ||
        (parsed.data.roleName !== undefined &&
          parsed.data.roleName !== "workspace_admin"));

    if (removesAdminCapability) {
      const activeAdminCount = await tx.workspaceUser.count({
        where: {
          tenantId: auth.tenantId,
          roleName: "workspace_admin",
          isActive: true,
        },
      });
      if (activeAdminCount <= 1) {
        return { status: "last_admin" as const };
      }
    }

    const updated = await tx.workspaceUser.update({
      where: { id: target.id },
      data: parsed.data,
      select: {
        id: true,
        tenantId: true,
        email: true,
        firstName: true,
        lastName: true,
        roleName: true,
        isActive: true,
        createdAt: true,
      },
    });

    return { status: "updated" as const, user: updated };
  });

  if (outcome.status === "not_found") {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Teammate Not Found",
      detail: "The specified teammate does not exist in this workspace.",
      instance,
    });
  }

  if (outcome.status === "last_admin") {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Cannot Remove Last Workspace Admin",
      detail:
        "Assign another active workspace administrator before demoting or deactivating this account.",
      instance,
    });
  }

  return NextResponse.json(
    { user: outcome.user },
    {
      headers: { "X-Tenant-ID": auth.tenantId },
    }
  );
}
