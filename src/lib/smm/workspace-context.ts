import { redirect } from "next/navigation";
import { prisma, withTenantRls } from "@/lib/prisma";
import { checkSmmModuleAccess } from "./api-helpers";
import {
  getSession,
  listAuthorizedWorkspaces,
  normalizeRole,
  type SmmRole,
  type SmmSessionClaims,
  type UserWorkspaceMembership,
} from "./auth";

export interface ActiveWorkspaceDetail {
  id: string;
  name: string;
  slug: string;
  brandVoice: string;
  brandContext: string;
  targetAudience: string;
  timezone: string;
  storageUsedBytes: number;
  storageQuotaBytes: number;
  status: string;
}

export interface WorkspaceShellContext {
  session: SmmSessionClaims;
  tenantId: string;
  user: {
    id: string;
    email: string;
    name: string;
    firstName: string;
    lastName: string;
    role: SmmRole;
  };
  workspace: ActiveWorkspaceDetail;
  workspaces: UserWorkspaceMembership[];
}

/**
 * Server Component helper that verifies the active smm_session cookie, confirms
 * workspace entitlement and active membership under PostgreSQL 16 RLS, and
 * redirects to /login when unauthenticated.
 */
export async function getWorkspaceContext(): Promise<WorkspaceShellContext> {
  const session = await getSession();
  if (!session) {
    redirect("/login");
  }

  const access = await checkSmmModuleAccess(session.tenant_id);
  if (!access.allowed) {
    redirect("/login");
  }

  const workspace = await prisma.workspace.findUnique({
    where: { id: session.tenant_id },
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
    },
  });

  if (!workspace || workspace.status !== "active") {
    redirect("/login");
  }

  const membership = await withTenantRls(workspace.id, (tx) =>
    tx.workspaceUser.findFirst({
      where: {
        id: session.sub,
        tenantId: workspace.id,
        isActive: true,
      },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        roleName: true,
      },
    })
  );

  if (!membership) {
    redirect("/login");
  }

  const workspaces = await listAuthorizedWorkspaces(
    membership.email,
    session.authorized_tenants
  );
  const effectiveRole = normalizeRole(membership.roleName);
  const fullName =
    `${membership.firstName} ${membership.lastName}`.trim() || session.name;

  return {
    session: {
      ...session,
      role: effectiveRole,
      name: fullName,
    },
    tenantId: workspace.id,
    user: {
      id: membership.id,
      email: membership.email,
      name: fullName,
      firstName: membership.firstName,
      lastName: membership.lastName,
      role: effectiveRole,
    },
    workspace,
    workspaces,
  };
}
