import { NextRequest, NextResponse } from "next/server";
import { problemJson } from "@/lib/smm/api-helpers";
import {
  processDueScheduledPosts,
  verifyQStashOrCronAuth,
} from "@/lib/smm/social/publish-dispatcher";

const INSTANCE = "/api/v1/cron/publish-due";

async function handleCronSweep(request: NextRequest, rawBody?: string) {
  if (!verifyQStashOrCronAuth(request, rawBody)) {
    return problemJson({
      status: 401,
      code: "ERR-4010",
      title: "Unauthorized Cron Invocation",
      detail:
        "Provide a valid CRON_SECRET Bearer token or signed Upstash-Signature header.",
      instance: INSTANCE,
      headers: { "Cache-Control": "no-store" },
    });
  }

  try {
    const limitParam = Number.parseInt(
      request.nextUrl.searchParams.get("limit") ?? "20",
      10
    );
    const limit = Number.isFinite(limitParam) ? limitParam : 20;
    const summary = await processDueScheduledPosts({ limit });
    return NextResponse.json(summary, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Scheduled Publish Worker Failed",
      detail: "Unable to process due scheduled posts right now.",
      instance: INSTANCE,
      headers: { "Cache-Control": "no-store" },
    });
  }
}

export async function GET(request: NextRequest) {
  return handleCronSweep(request);
}

export async function POST(request: NextRequest) {
  const rawBody = await request.text().catch(() => "");
  return handleCronSweep(request, rawBody);
}
