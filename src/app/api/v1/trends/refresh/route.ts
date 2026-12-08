import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { checkRateLimit, problemJson } from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import { refreshWorkspaceTrends } from "@/lib/smm/trend-sources";

const refreshRequestSchema = z
  .object({
    force: z.boolean().optional().default(false),
    categoryId: z.string().trim().min(1).optional(),
  })
  .optional();

export async function POST(request: NextRequest) {
  const instance = "/api/v1/trends/refresh";
  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance,
  });
  if (!auth.ok) return auth.response;

  const rate = checkRateLimit({
    key: `trends-refresh:${auth.tenantId}`,
    maxRequests: 10,
    windowMs: 60_000,
  });
  if (!rate.allowed) {
    return problemJson({
      status: 429,
      code: "ERR-4290",
      title: "Too Many Refresh Requests",
      detail:
        "Trend feed refresh rate limit reached for this workspace. Try again shortly.",
      instance,
      headers: {
        "Retry-After": String(rate.retryAfterSeconds),
      },
    });
  }

  let rawBody: unknown = undefined;
  const contentLength = request.headers.get("content-length");
  if (contentLength !== "0") {
    const text = await request.text().catch(() => "");
    if (text.trim().length > 0) {
      try {
        rawBody = JSON.parse(text);
      } catch {
        return problemJson({
          status: 400,
          code: "ERR-4001",
          title: "Invalid JSON Payload",
          detail: "Request body must be valid JSON.",
          instance,
        });
      }
    }
  }

  const parsed = refreshRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Refresh Options",
      detail: "Provide valid trend refresh parameters.",
      instance,
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  try {
    const summary = await refreshWorkspaceTrends(auth.tenantId, {
      force: parsed.data?.force ?? false,
      categoryId: parsed.data?.categoryId,
    });

    return NextResponse.json(
      { summary },
      {
        status: 200,
        headers: { "X-Tenant-ID": auth.tenantId },
      }
    );
  } catch {
    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Trend Refresh Failed",
      detail: "Unable to refresh workspace trend feeds right now.",
      instance,
    });
  }
}
