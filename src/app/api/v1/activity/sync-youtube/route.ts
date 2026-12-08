import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit, problemJson } from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import { syncYouTubePostMetrics } from "@/lib/smm/analytics";

const INSTANCE = "/api/v1/activity/sync-youtube";

export async function POST(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance: INSTANCE,
  });
  if (!auth.ok) return auth.response;

  const rate = checkRateLimit({
    key: `activity-sync-youtube:${auth.tenantId}`,
    maxRequests: 10,
    windowMs: 60_000,
  });
  if (!rate.allowed) {
    return problemJson({
      status: 429,
      code: "ERR-4290",
      title: "Too Many YouTube Sync Requests",
      detail:
        "YouTube statistics sync rate limit reached for this workspace. Please wait and try again.",
      instance: INSTANCE,
      headers: { "Retry-After": String(rate.retryAfterSeconds) },
    });
  }

  try {
    const result = await syncYouTubePostMetrics(auth.tenantId);

    return NextResponse.json(result, {
      status: 200,
      headers: { "X-Tenant-ID": auth.tenantId },
    });
  } catch {
    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "YouTube Sync Failed",
      detail: "Unable to sync YouTube Shorts statistics right now.",
      instance: INSTANCE,
    });
  }
}
