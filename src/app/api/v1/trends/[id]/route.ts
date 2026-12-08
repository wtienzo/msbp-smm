import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withTenantRls } from "@/lib/prisma";
import { problemJson, safeJsonParse } from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import { normalizeHashtag } from "@/lib/smm/hashtag-graph";

const TREND_STATUSES = ["active", "dismissed", "used"] as const;

const updateTrendSchema = z
  .object({
    status: z.enum(TREND_STATUSES).optional(),
    categoryId: z.string().trim().min(1).nullable().optional(),
    title: z.string().trim().min(3).max(240).optional(),
    summary: z.string().trim().max(2000).optional(),
    velocityScore: z.number().min(0).max(100).optional(),
    relevanceScore: z.number().min(0).max(100).optional(),
    tags: z.array(z.string().trim().max(60)).max(20).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Provide at least one field to update",
  });

function serializeTrend(signal: {
  id: string;
  tenantId: string;
  categoryId: string | null;
  category?: { id: string; slug: string; name: string } | null;
  scope: string;
  source: string;
  externalId: string;
  title: string;
  summary: string;
  sourceUrl: string;
  regionCode: string;
  velocityScore: number;
  relevanceScore: number;
  tagsJson: string;
  rawMetadataJson: string;
  status: string;
  observedAt: Date;
  expiresAt: Date | null;
  createdAt: Date;
}) {
  return {
    id: signal.id,
    tenantId: signal.tenantId,
    categoryId: signal.categoryId,
    category: signal.category ?? null,
    scope: signal.scope,
    source: signal.source,
    externalId: signal.externalId,
    title: signal.title,
    summary: signal.summary,
    sourceUrl: signal.sourceUrl,
    regionCode: signal.regionCode,
    velocityScore: signal.velocityScore,
    relevanceScore: signal.relevanceScore,
    tags: safeJsonParse<string[]>(signal.tagsJson, []),
    rawMetadata: safeJsonParse<Record<string, unknown>>(
      signal.rawMetadataJson,
      {}
    ),
    status: signal.status,
    observedAt: signal.observedAt,
    expiresAt: signal.expiresAt,
    createdAt: signal.createdAt,
  };
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/trends/${id}`;

  const auth = await requireWorkspaceAuth(request, { instance });
  if (!auth.ok) return auth.response;

  const signal = await withTenantRls(auth.tenantId, (tx) =>
    tx.trendSignal.findFirst({
      where: { id, tenantId: auth.tenantId },
      include: {
        category: {
          select: { id: true, slug: true, name: true },
        },
      },
    })
  );

  if (!signal) {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Trend Signal Not Found",
      detail: "The specified trend signal does not exist in this workspace.",
      instance,
    });
  }

  return NextResponse.json(
    { trend: serializeTrend(signal) },
    { headers: { "X-Tenant-ID": auth.tenantId } }
  );
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/trends/${id}`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance,
  });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = updateTrendSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Trend Update",
      detail: "Provide valid trend signal fields to update.",
      instance,
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const updateData: Record<string, unknown> = {};
  if (parsed.data.status !== undefined) updateData.status = parsed.data.status;
  if (parsed.data.categoryId !== undefined)
    updateData.categoryId = parsed.data.categoryId;
  if (parsed.data.title !== undefined) updateData.title = parsed.data.title;
  if (parsed.data.summary !== undefined) updateData.summary = parsed.data.summary;
  if (parsed.data.velocityScore !== undefined)
    updateData.velocityScore = parsed.data.velocityScore;
  if (parsed.data.relevanceScore !== undefined)
    updateData.relevanceScore = parsed.data.relevanceScore;
  if (parsed.data.tags !== undefined) {
    const normalized = Array.from(
      new Set(
        parsed.data.tags
          .map((t) => normalizeHashtag(t))
          .filter((t): t is string => t !== null)
      )
    );
    updateData.tagsJson = JSON.stringify(normalized);
  }

  const outcome = await withTenantRls(auth.tenantId, async (tx) => {
    const existing = await tx.trendSignal.findFirst({
      where: { id, tenantId: auth.tenantId },
      select: { id: true },
    });
    if (!existing) {
      return { kind: "not_found" as const };
    }

    if (parsed.data.categoryId) {
      const cat = await tx.trendCategory.findFirst({
        where: { id: parsed.data.categoryId, tenantId: auth.tenantId },
        select: { id: true },
      });
      if (!cat) {
        return { kind: "invalid_category" as const };
      }
    }

    const updated = await tx.trendSignal.update({
      where: { id: existing.id },
      data: updateData,
      include: {
        category: {
          select: { id: true, slug: true, name: true },
        },
      },
    });

    return { kind: "updated" as const, signal: updated };
  });

  if (outcome.kind === "not_found") {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Trend Signal Not Found",
      detail: "The specified trend signal does not exist in this workspace.",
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
    { trend: serializeTrend(outcome.signal) },
    { headers: { "X-Tenant-ID": auth.tenantId } }
  );
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/trends/${id}`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance,
  });
  if (!auth.ok) return auth.response;

  const deleted = await withTenantRls(auth.tenantId, async (tx) => {
    const existing = await tx.trendSignal.findFirst({
      where: { id, tenantId: auth.tenantId },
      select: { id: true },
    });
    if (!existing) return false;

    await tx.trendSignal.delete({ where: { id: existing.id } });
    return true;
  });

  if (!deleted) {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Trend Signal Not Found",
      detail: "The specified trend signal does not exist in this workspace.",
      instance,
    });
  }

  return NextResponse.json(
    { deleted: true, id },
    { headers: { "X-Tenant-ID": auth.tenantId } }
  );
}
