import { NextRequest, NextResponse } from "next/server";
import { problemJson } from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import { syncConnectedPlatformMetrics } from "@/lib/smm/social/metrics-sync";

const INSTANCE = "/api/v1/activity/sync-connected";

export async function POST(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance: INSTANCE,
  });
  if (!auth.ok) return auth.response;

  try {
    const result = await syncConnectedPlatformMetrics(auth.tenantId);
    return NextResponse.json(result, {
      status: 200,
      headers: {
        "X-Tenant-ID": auth.tenantId,
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Connected Platform Sync Failed",
      detail: "Unable to sync analytics from connected social accounts right now.",
      instance: INSTANCE,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
