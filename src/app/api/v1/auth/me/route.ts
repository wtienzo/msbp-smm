import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { problemJson } from "@/lib/smm/api-helpers";
import {
  listAuthorizedWorkspaces,
  requireWorkspaceAuth,
} from "@/lib/smm/auth";

export async function GET(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    instance: "/api/v1/auth/me",
  });
  if (!auth.ok) return auth.response;

  const workspace = await prisma.workspace.findUnique({
    where: { id: auth.tenantId },
    select: {
      id: true,
      name: true,
      slug: true,
      brandVoice: true,
      timezone: true,
      status: true,
    },
  });

  if (!workspace) {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Workspace Not Found",
      detail: "The active workspace could not be found.",
      instance: "/api/v1/auth/me",
    });
  }

  const workspaces = await listAuthorizedWorkspaces(
    auth.session.email,
    auth.session.authorized_tenants
  );

  return NextResponse.json(
    {
      user: {
        id: auth.session.sub,
        email: auth.session.email,
        name: auth.session.name,
        role: auth.session.role,
        tenant_id: auth.tenantId,
        session_id: auth.session.sid,
      },
      workspace,
      workspaces,
    },
    {
      headers: { "X-Tenant-ID": auth.tenantId },
    }
  );
}
