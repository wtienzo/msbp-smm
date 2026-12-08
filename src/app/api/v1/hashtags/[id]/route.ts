import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withTenantRls } from "@/lib/prisma";
import { problemJson, safeJsonParse } from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";

const PLATFORMS = ["youtube_shorts", "tiktok", "instagram_reels"] as const;
const ORIGINS = ["watchlist", "auto_discovered"] as const;
const STATUSES = ["active", "paused"] as const;

const updateHashtagSchema = z
  .object({
    categoryId: z.string().trim().min(1).nullable().optional(),
    platforms: z.array(z.enum(PLATFORMS)).min(1).max(3).optional(),
    origin: z.enum(ORIGINS).optional(),
    status: z.enum(STATUSES).optional(),
    notes: z.string().trim().max(500).optional(),
    velocityScore: z.number().min(0).max(100).optional(),
    workspaceAvgEngagementRate: z.number().min(0).max(1).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Provide at least one field to update",
  });

function serializeHashtag(h: {
  id: string;
  tenantId: string;
  categoryId: string | null;
  category?: { id: string; slug: string; name: string } | null;
  tag: string;
  origin: string;
  platformsJson: string;
  velocityScore: number;
  momentumDeltaPct: number;
  mentionCount7d: number;
  workspaceAvgEngagementRate: number;
  status: string;
  lastCheckedAt: Date | null;
  notes: string;
  createdAt: Date;
}) {
  return {
    id: h.id,
    tenantId: h.tenantId,
    categoryId: h.categoryId,
    category: h.category ?? null,
    tag: h.tag,
    origin: h.origin,
    platforms: safeJsonParse<string[]>(h.platformsJson, []),
    velocityScore: h.velocityScore,
    momentumDeltaPct: h.momentumDeltaPct,
    mentionCount7d: h.mentionCount7d,
    workspaceAvgEngagementRate: h.workspaceAvgEngagementRate,
    status: h.status,
    lastCheckedAt: h.lastCheckedAt,
    notes: h.notes,
    createdAt: h.createdAt,
  };
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/hashtags/${id}`;

  const auth = await requireWorkspaceAuth(request, { instance });
  if (!auth.ok) return auth.response;

  const detail = await withTenantRls(auth.tenantId, async (tx) => {
    const hashtag = await tx.trackedHashtag.findFirst({
      where: { id, tenantId: auth.tenantId },
      include: {
        category: { select: { id: true, slug: true, name: true } },
        snapshots: {
          orderBy: { capturedAt: "desc" },
          take: 14,
        },
        coOccurrencesA: {
          orderBy: { coOccurrenceCount: "desc" },
          take: 15,
          include: {
            hashtagB: {
              select: {
                id: true,
                tag: true,
                velocityScore: true,
                categoryId: true,
              },
            },
          },
        },
        coOccurrencesB: {
          orderBy: { coOccurrenceCount: "desc" },
          take: 15,
          include: {
            hashtagA: {
              select: {
                id: true,
                tag: true,
                velocityScore: true,
                categoryId: true,
              },
            },
          },
        },
      },
    });

    if (!hashtag) return null;

    const coOccurrences = [
      ...hashtag.coOccurrencesA.map((edge) => ({
        id: edge.id,
        peerId: edge.hashtagB.id,
        peerTag: edge.hashtagB.tag,
        peerVelocityScore: edge.hashtagB.velocityScore,
        peerCategoryId: edge.hashtagB.categoryId,
        coOccurrenceCount: edge.coOccurrenceCount,
        avgEngagementRate: edge.avgEngagementRate,
        lastObservedAt: edge.lastObservedAt,
      })),
      ...hashtag.coOccurrencesB.map((edge) => ({
        id: edge.id,
        peerId: edge.hashtagA.id,
        peerTag: edge.hashtagA.tag,
        peerVelocityScore: edge.hashtagA.velocityScore,
        peerCategoryId: edge.hashtagA.categoryId,
        coOccurrenceCount: edge.coOccurrenceCount,
        avgEngagementRate: edge.avgEngagementRate,
        lastObservedAt: edge.lastObservedAt,
      })),
    ].sort((a, b) => b.coOccurrenceCount - a.coOccurrenceCount);

    return {
      hashtag: serializeHashtag(hashtag),
      snapshots: hashtag.snapshots.map((s) => ({
        id: s.id,
        source: s.source,
        mentionCount: s.mentionCount,
        velocityScore: s.velocityScore,
        samplePosts: safeJsonParse<unknown[]>(s.samplePostsJson, []),
        capturedAt: s.capturedAt,
      })),
      coOccurrences,
    };
  });

  if (!detail) {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Hashtag Not Found",
      detail: "The specified tracked hashtag does not exist in this workspace.",
      instance,
    });
  }

  return NextResponse.json(detail, {
    headers: { "X-Tenant-ID": auth.tenantId },
  });
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/hashtags/${id}`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance,
  });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = updateHashtagSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Hashtag Update",
      detail: "Provide valid hashtag fields to update.",
      instance,
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const updateData: Record<string, unknown> = {};
  if (parsed.data.categoryId !== undefined)
    updateData.categoryId = parsed.data.categoryId;
  if (parsed.data.platforms !== undefined) {
    updateData.platformsJson = JSON.stringify(
      Array.from(new Set(parsed.data.platforms))
    );
  }
  if (parsed.data.origin !== undefined) updateData.origin = parsed.data.origin;
  if (parsed.data.status !== undefined) updateData.status = parsed.data.status;
  if (parsed.data.notes !== undefined) updateData.notes = parsed.data.notes;
  if (parsed.data.velocityScore !== undefined)
    updateData.velocityScore = parsed.data.velocityScore;
  if (parsed.data.workspaceAvgEngagementRate !== undefined) {
    updateData.workspaceAvgEngagementRate =
      parsed.data.workspaceAvgEngagementRate;
  }

  const outcome = await withTenantRls(auth.tenantId, async (tx) => {
    const existing = await tx.trackedHashtag.findFirst({
      where: { id, tenantId: auth.tenantId },
      select: { id: true },
    });
    if (!existing) return { kind: "not_found" as const };

    if (parsed.data.categoryId) {
      const cat = await tx.trendCategory.findFirst({
        where: { id: parsed.data.categoryId, tenantId: auth.tenantId },
        select: { id: true },
      });
      if (!cat) return { kind: "invalid_category" as const };
    }

    const updated = await tx.trackedHashtag.update({
      where: { id: existing.id },
      data: updateData,
      include: {
        category: { select: { id: true, slug: true, name: true } },
      },
    });
    return { kind: "updated" as const, hashtag: updated };
  });

  if (outcome.kind === "not_found") {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Hashtag Not Found",
      detail: "The specified tracked hashtag does not exist in this workspace.",
      instance,
    });
  }

  if (outcome.kind === "invalid_category") {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Category Not Found",
      detail: "The specified trend category does not exist in this workspace.",
      instance,
    });
  }

  return NextResponse.json(
    { hashtag: serializeHashtag(outcome.hashtag) },
    { headers: { "X-Tenant-ID": auth.tenantId } }
  );
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/hashtags/${id}`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance,
  });
  if (!auth.ok) return auth.response;

  const deleted = await withTenantRls(auth.tenantId, async (tx) => {
    const existing = await tx.trackedHashtag.findFirst({
      where: { id, tenantId: auth.tenantId },
      select: { id: true },
    });
    if (!existing) return false;

    await tx.trackedHashtag.delete({ where: { id: existing.id } });
    return true;
  });

  if (!deleted) {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Hashtag Not Found",
      detail: "The specified tracked hashtag does not exist in this workspace.",
      instance,
    });
  }

  return NextResponse.json(
    { deleted: true, id },
    { headers: { "X-Tenant-ID": auth.tenantId } }
  );
}
