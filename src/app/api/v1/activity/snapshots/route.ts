import { NextRequest } from "next/server";
import { z } from "zod";
import { withTenantRls } from "@/lib/prisma";
import {
  checkRateLimit,
  handleIdempotency,
  problemJson,
} from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import {
  computeEngagementRate,
  recomputeHashtagEngagementInTx,
} from "@/lib/smm/analytics";
import { publishSmmEvent } from "@/lib/smm/event-bus";

const INSTANCE = "/api/v1/activity/snapshots";
const MAX_PG_INT4 = 2_147_483_647;

const SNAPSHOT_SOURCES = [
  "manual",
  "youtube_api",
  "instagram_api",
  "tiktok_api",
  "csv_import",
] as const;

const createSnapshotSchema = z.object({
  scheduledPostId: z
    .string()
    .trim()
    .min(1, "scheduledPostId is required")
    .max(128),
  views: z.number().int().min(0).max(MAX_PG_INT4),
  likes: z.number().int().min(0).max(MAX_PG_INT4).optional().default(0),
  comments: z.number().int().min(0).max(MAX_PG_INT4).optional().default(0),
  shares: z.number().int().min(0).max(MAX_PG_INT4).optional().default(0),
  saves: z.number().int().min(0).max(MAX_PG_INT4).optional().default(0),
  avgWatchSec: z.number().min(0).max(86_400).nullable().optional(),
  source: z.enum(SNAPSHOT_SOURCES).optional().default("manual"),
  capturedAt: z
    .string()
    .trim()
    .refine(
      (value) => {
        const epoch = Date.parse(value);
        if (Number.isNaN(epoch)) return false;
        const year = new Date(epoch).getUTCFullYear();
        return year >= 2000 && year <= 2100;
      },
      { message: "capturedAt must be a valid ISO-8601 date-time string" }
    )
    .optional(),
  notes: z.string().trim().max(500).optional().default(""),
});

class SnapshotDomainError extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;

  constructor(status: number, code: string, title: string, detail: string) {
    super(detail);
    this.status = status;
    this.code = code;
    this.title = title;
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance: INSTANCE,
  });
  if (!auth.ok) return auth.response;

  const rate = checkRateLimit({
    key: `activity-snapshots:${auth.tenantId}`,
    maxRequests: 60,
    windowMs: 60_000,
  });
  if (!rate.allowed) {
    return problemJson({
      status: 429,
      code: "ERR-4290",
      title: "Too Many Snapshot Requests",
      detail:
        "You have logged too many metric snapshots in the last minute. Please wait and try again.",
      instance: INSTANCE,
      headers: { "Retry-After": String(rate.retryAfterSeconds) },
    });
  }

  const body = await request.json().catch(() => null);
  const parsed = createSnapshotSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Metric Snapshot Payload",
      detail: "Check the metric snapshot fields and try again.",
      instance: INSTANCE,
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const capturedAtDate = parsed.data.capturedAt
    ? new Date(parsed.data.capturedAt)
    : new Date();
  const engagementRate = computeEngagementRate({
    views: parsed.data.views,
    likes: parsed.data.likes,
    comments: parsed.data.comments,
    shares: parsed.data.shares,
    saves: parsed.data.saves,
  });

  try {
    return await handleIdempotency(
      request,
      auth.tenantId,
      async () => {
        const snapshot = await withTenantRls(auth.tenantId, async (tx) => {
          const post = await tx.scheduledPost.findFirst({
            where: {
              id: parsed.data.scheduledPostId,
              tenantId: auth.tenantId,
            },
            select: {
              id: true,
              platform: true,
              status: true,
            },
          });

          if (!post) {
            throw new SnapshotDomainError(
              404,
              "ERR-4040",
              "Scheduled Post Not Found",
              "The specified scheduled post does not exist in this workspace."
            );
          }

          const created = await tx.postMetricSnapshot.create({
            data: {
              tenantId: auth.tenantId,
              scheduledPostId: post.id,
              platform: post.platform,
              source: parsed.data.source,
              views: parsed.data.views,
              likes: parsed.data.likes,
              comments: parsed.data.comments,
              shares: parsed.data.shares,
              saves: parsed.data.saves,
              avgWatchSec: parsed.data.avgWatchSec ?? null,
              engagementRate,
              notes: parsed.data.notes,
              capturedAt: capturedAtDate,
            },
          });

          await recomputeHashtagEngagementInTx(tx, auth.tenantId);

          return created;
        });

        await publishSmmEvent({
          tenantId: auth.tenantId,
          eventType: "smm.metrics.synced.v1",
          payload: {
            source: snapshot.source,
            scheduledPostId: snapshot.scheduledPostId,
            snapshotId: snapshot.id,
            views: snapshot.views,
            engagementRate: snapshot.engagementRate,
          },
        });

        return {
          status: 201,
          body: {
            snapshot: {
              id: snapshot.id,
              tenantId: snapshot.tenantId,
              scheduledPostId: snapshot.scheduledPostId,
              platform: snapshot.platform,
              source: snapshot.source,
              views: snapshot.views,
              likes: snapshot.likes,
              comments: snapshot.comments,
              shares: snapshot.shares,
              saves: snapshot.saves,
              avgWatchSec: snapshot.avgWatchSec,
              engagementRate: snapshot.engagementRate,
              notes: snapshot.notes,
              capturedAt: snapshot.capturedAt.toISOString(),
            },
          },
        };
      },
      parsed.data
    );
  } catch (error) {
    if (error instanceof SnapshotDomainError) {
      return problemJson({
        status: error.status,
        code: error.code,
        title: error.title,
        detail: error.message,
        instance: INSTANCE,
      });
    }

    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Snapshot Creation Failed",
      detail: "Unable to record the metric snapshot right now.",
      instance: INSTANCE,
    });
  }
}
