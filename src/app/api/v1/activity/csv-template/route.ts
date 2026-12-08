import { NextRequest, NextResponse } from "next/server";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import { buildSmmCsvTemplate } from "@/lib/smm/analytics";

const INSTANCE = "/api/v1/activity/csv-template";

export async function GET(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, { instance: INSTANCE });
  if (!auth.ok) return auth.response;

  const csvBody = buildSmmCsvTemplate();

  return new NextResponse(csvBody, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="smm-metrics-template.csv"',
      "Cache-Control": "no-store",
      "X-Tenant-ID": auth.tenantId,
    },
  });
}
