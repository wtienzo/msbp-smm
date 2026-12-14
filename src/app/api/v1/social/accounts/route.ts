import { NextRequest, NextResponse } from "next/server";
import { problemJson } from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import { listWorkspaceSocialAccounts } from "@/lib/smm/social/oauth-providers";

const INSTANCE = "/api/v1/social/accounts";

export async function GET(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, { instance: INSTANCE });
  if (!auth.ok) return auth.response;

  try {
    const accounts = await listWorkspaceSocialAccounts(auth.tenantId);
    return NextResponse.json(
      { accounts },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Unable to Load Connected Accounts",
      detail: "Failed to load social account connection status for this workspace.",
      instance: INSTANCE,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
