import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { withCronAdminRls } from "@/lib/prisma";
import { problemJson } from "@/lib/smm/api-helpers";
import { refreshWorkspaceTrends } from "@/lib/smm/trend-sources";

function verifyCronSecret(request: NextRequest): boolean {
  const expectedSecret = process.env.CRON_SECRET?.trim();
  if (!expectedSecret) {
    return false;
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return false;
  }

  const providedSecret = authHeader.slice(7).trim();
  if (!providedSecret) {
    return false;
  }

  const providedBuf = Buffer.from(providedSecret, "utf8");
  const expectedBuf = Buffer.from(expectedSecret, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

export async function GET(request: NextRequest) {
  const instance = "/api/v1/cron/daily-refresh";

  if (!verifyCronSecret(request)) {
    return problemJson({
      status: 401,
      code: "ERR-4010",
      title: "Cron Authentication Required",
      detail: "Provide a valid Authorization Bearer CRON_SECRET token.",
      instance,
    });
  }

  // Read active workspaces in a short cron-admin RLS transaction, then release
  // the transaction before executing external trend fetches per workspace.
  const activeWorkspaces = await withCronAdminRls((tx) =>
    tx.workspace.findMany({
      where: { status: "active" },
      orderBy: { createdAt: "asc" },
      select: { id: true, slug: true },
    })
  );

  const results: Array<{
    tenantId: string;
    slug: string;
    ok: boolean;
    signalsCreated?: number;
    signalsUpdated?: number;
    hashtagsUpdated?: number;
    warnings?: string[];
    error?: string;
  }> = [];

  for (const ws of activeWorkspaces) {
    try {
      const summary = await refreshWorkspaceTrends(ws.id, { force: false });
      results.push({
        tenantId: ws.id,
        slug: ws.slug,
        ok: true,
        signalsCreated: summary.signalsCreated,
        signalsUpdated: summary.signalsUpdated,
        hashtagsUpdated: summary.hashtagsUpdated,
        warnings: summary.warnings,
      });
    } catch {
      results.push({
        tenantId: ws.id,
        slug: ws.slug,
        ok: false,
        error: "Workspace trend refresh encountered an internal error.",
      });
    }
  }

  return NextResponse.json({
    refreshedAt: new Date().toISOString(),
    workspaceCount: activeWorkspaces.length,
    results,
  });
}
