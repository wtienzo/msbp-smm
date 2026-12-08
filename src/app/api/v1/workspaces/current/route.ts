import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { problemJson } from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";

const BRAND_VOICES = [
  "Educational",
  "Bold",
  "Witty",
  "Direct",
  "Storytelling",
] as const;

const updateWorkspaceSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    brandVoice: z.enum(BRAND_VOICES).optional(),
    brandContext: z.string().trim().max(2000).optional(),
    targetAudience: z.string().trim().max(500).optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Provide at least one field to update",
  });

export async function GET(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    instance: "/api/v1/workspaces/current",
  });
  if (!auth.ok) return auth.response;

  const workspace = await prisma.workspace.findUnique({
    where: { id: auth.tenantId },
    select: {
      id: true,
      name: true,
      slug: true,
      brandVoice: true,
      brandContext: true,
      targetAudience: true,
      timezone: true,
      storageUsedBytes: true,
      storageQuotaBytes: true,
      status: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  if (!workspace) {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Workspace Not Found",
      detail: "The active workspace could not be found.",
      instance: "/api/v1/workspaces/current",
    });
  }

  return NextResponse.json(
    {
      workspace,
      role: auth.session.role,
    },
    {
      headers: { "X-Tenant-ID": auth.tenantId },
    }
  );
}

export async function PATCH(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin"],
    instance: "/api/v1/workspaces/current",
  });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = updateWorkspaceSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Workspace Update",
      detail: "Provide valid fields to update workspace settings.",
      instance: "/api/v1/workspaces/current",
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const updated = await prisma.workspace.update({
    where: { id: auth.tenantId },
    data: parsed.data,
    select: {
      id: true,
      name: true,
      slug: true,
      brandVoice: true,
      brandContext: true,
      targetAudience: true,
      timezone: true,
      storageUsedBytes: true,
      storageQuotaBytes: true,
      status: true,
      updatedAt: true,
    },
  });

  return NextResponse.json(
    { workspace: updated },
    {
      headers: { "X-Tenant-ID": auth.tenantId },
    }
  );
}
