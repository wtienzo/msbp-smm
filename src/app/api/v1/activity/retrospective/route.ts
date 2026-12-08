import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { checkRateLimit, problemJson } from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import { generateWeeklyRetrospective } from "@/lib/smm/analytics";
import {
  AiQuotaExceededError,
  getWorkspaceAiQuotaStatus,
} from "@/lib/smm/post-studio";

const INSTANCE = "/api/v1/activity/retrospective";

const retrospectiveRequestSchema = z
  .object({
    days: z.number().int().min(7).max(90).optional().default(14),
  })
  .optional();

export async function POST(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance: INSTANCE,
  });
  if (!auth.ok) return auth.response;

  const rate = checkRateLimit({
    key: `activity-retrospective:${auth.tenantId}`,
    maxRequests: 15,
    windowMs: 60_000,
  });
  if (!rate.allowed) {
    return problemJson({
      status: 429,
      code: "ERR-4290",
      title: "Too Many Retrospective Requests",
      detail:
        "You have requested too many AI retrospectives in the last minute. Please wait and try again.",
      instance: INSTANCE,
      headers: { "Retry-After": String(rate.retryAfterSeconds) },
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
          instance: INSTANCE,
        });
      }
    }
  }

  const parsed = retrospectiveRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Retrospective Options",
      detail: "Provide a valid review window between 7 and 90 days.",
      instance: INSTANCE,
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  try {
    const result = await generateWeeklyRetrospective(auth.tenantId, {
      days: parsed.data?.days ?? 14,
    });
    const aiQuota = await getWorkspaceAiQuotaStatus(auth.tenantId);

    return NextResponse.json(
      {
        ...result,
        aiQuota,
      },
      {
        status: 200,
        headers: { "X-Tenant-ID": auth.tenantId },
      }
    );
  } catch (error) {
    if (error instanceof AiQuotaExceededError) {
      return problemJson({
        status: 429,
        code: "ERR-4291",
        title: "Monthly AI Quota Exceeded",
        detail: error.message,
        instance: INSTANCE,
        headers: {
          "X-AI-Quota-Limit": String(error.limit),
          "X-AI-Quota-Used": String(error.used),
          "X-AI-Quota-Reset": error.resetAt,
        },
      });
    }

    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Weekly Retrospective Failed",
      detail: "Unable to generate the AI weekly retrospective right now.",
      instance: INSTANCE,
    });
  }
}
