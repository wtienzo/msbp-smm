import { Prisma } from "@prisma/client";
import { withTenantRls } from "@/lib/prisma";
import { publishSmmEvent } from "./event-bus";

const HASHTAG_EXTRACT_REGEX = /#([a-zA-Z0-9_]{2,40})/g;
const MIN_HASHTAG_LENGTH = 2;
const MAX_HASHTAG_LENGTH = 40;
const MAX_COOCCURRENCE_TAGS_PER_BATCH = 12;

export interface HashtagGraphNode {
  id: string;
  tag: string;
  categoryId: string | null;
  categorySlug: string | null;
  categoryName: string | null;
  origin: string;
  status: string;
  velocityScore: number;
  momentumDeltaPct: number;
  mentionCount7d: number;
  workspaceAvgEngagementRate: number;
  degree: number;
  size: number;
  isDirectMatch: boolean;
}

export interface HashtagGraphEdge {
  id: string;
  source: string;
  target: string;
  sourceTag: string;
  targetTag: string;
  weight: number;
  coOccurrenceCount: number;
  avgEngagementRate: number | null;
  lastObservedAt: string;
}

export interface HashtagGraphData {
  nodes: HashtagGraphNode[];
  edges: HashtagGraphEdge[];
}

export interface VelocityScoreInput {
  mentionCount: number;
  sourceWeight?: number;
  recencyHours?: number;
  baseScore?: number;
}

/**
 * Canonicalizes a raw hashtag into lowercase alphanumeric form without leading `#`
 * or punctuation. Returns null if the normalized tag is shorter than 2 or longer than 40 chars.
 */
export function normalizeHashtag(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^#+/, "")
    .replace(/[^a-z0-9]/g, "");

  if (
    cleaned.length < MIN_HASHTAG_LENGTH ||
    cleaned.length > MAX_HASHTAG_LENGTH
  ) {
    return null;
  }

  return cleaned;
}

/**
 * Extracts and deduplicates normalized hashtags from free-form text using
 * `#([a-zA-Z0-9_]{2,40})`, preserving first-seen order.
 */
export function extractHashtagsFromText(text: string): string[] {
  if (typeof text !== "string" || !text) return [];
  const seen = new Set<string>();
  const matches = text.matchAll(HASHTAG_EXTRACT_REGEX);

  for (const match of matches) {
    const normalized = normalizeHashtag(match[1]);
    if (normalized) {
      seen.add(normalized);
    }
  }

  return Array.from(seen);
}

/**
 * Deterministic 0-100 velocity scorer combining mention volume, source weight, and recency.
 */
export function calculateVelocityScore(input: VelocityScoreInput): number {
  const safeMentions = Math.max(0, Number.isFinite(input.mentionCount) ? input.mentionCount : 0);
  const mentionComponent = Math.min(60, Math.log10(safeMentions + 1) * 24);
  const sourceWeight =
    input.sourceWeight !== undefined && Number.isFinite(input.sourceWeight)
      ? Math.max(0, input.sourceWeight)
      : 1;
  const sourceComponent = Math.min(20, sourceWeight * 12);
  const recencyHours =
    input.recencyHours !== undefined && Number.isFinite(input.recencyHours)
      ? Math.max(0, input.recencyHours)
      : 6;
  const recencyComponent = Math.max(0, 20 * Math.exp(-recencyHours / 36));

  const computed = mentionComponent + sourceComponent + recencyComponent;
  const blended =
    input.baseScore !== undefined && Number.isFinite(input.baseScore)
      ? input.baseScore * 0.4 + computed * 0.6
      : computed;

  const clamped = Math.min(100, Math.max(0, blended));
  return Math.round(clamped * 10) / 10;
}

/**
 * Computes 7-day percentage momentum delta, clamped to [-100, 500].
 */
export function computeMomentumDeltaPct(
  currentWindowMentions: number,
  previousWindowMentions: number
): number {
  const current = Math.max(0, currentWindowMentions);
  const previous = Math.max(0, previousWindowMentions);

  if (previous <= 0) {
    return current > 0 ? 100 : 0;
  }

  const pct = ((current - previous) / previous) * 100;
  const clamped = Math.min(500, Math.max(-100, pct));
  return Math.round(clamped * 10) / 10;
}

/**
 * Writes a HashtagSnapshot and recalculates 7-day mention count, momentum delta,
 * and velocity score on the parent TrackedHashtag inside an active RLS transaction.
 */
export async function recordHashtagSnapshotInTx(
  tx: Prisma.TransactionClient,
  params: {
    tenantId: string;
    trackedHashtagId: string;
    source: string;
    mentionCount: number;
    velocityScore?: number;
    samplePosts?: unknown[];
    capturedAt?: Date;
  }
): Promise<{
  snapshotId: string;
  tag: string;
  velocityScore: number;
  momentumDeltaPct: number;
  mentionCount7d: number;
}> {
  const capturedAt = params.capturedAt ?? new Date();
  const safeMentions = Math.max(0, Math.round(params.mentionCount));

  const hashtag = await tx.trackedHashtag.findFirst({
    where: { id: params.trackedHashtagId, tenantId: params.tenantId },
    select: { id: true, tag: true, velocityScore: true },
  });

  if (!hashtag) {
    throw new Error("Tracked hashtag not found in workspace");
  }

  const initialVelocity =
    params.velocityScore !== undefined
      ? Math.min(100, Math.max(0, Math.round(params.velocityScore * 10) / 10))
      : calculateVelocityScore({
          mentionCount: safeMentions,
          baseScore: hashtag.velocityScore,
        });

  const snapshot = await tx.hashtagSnapshot.create({
    data: {
      tenantId: params.tenantId,
      trackedHashtagId: hashtag.id,
      source: params.source,
      mentionCount: safeMentions,
      velocityScore: initialVelocity,
      samplePostsJson: JSON.stringify(params.samplePosts ?? []),
      capturedAt,
    },
    select: { id: true },
  });

  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
  const currentWindowStart = new Date(capturedAt.getTime() - sevenDaysMs);
  const previousWindowStart = new Date(capturedAt.getTime() - sevenDaysMs * 2);

  const recentSnapshots = await tx.hashtagSnapshot.findMany({
    where: {
      tenantId: params.tenantId,
      trackedHashtagId: hashtag.id,
      capturedAt: { gte: previousWindowStart, lte: capturedAt },
    },
    select: { mentionCount: true, capturedAt: true },
  });

  let currentMentions = 0;
  let previousMentions = 0;

  for (const snap of recentSnapshots) {
    if (snap.capturedAt >= currentWindowStart) {
      currentMentions += snap.mentionCount;
    } else {
      previousMentions += snap.mentionCount;
    }
  }

  const momentumDeltaPct = computeMomentumDeltaPct(
    currentMentions,
    previousMentions
  );

  const updatedVelocity =
    params.velocityScore !== undefined
      ? initialVelocity
      : calculateVelocityScore({
          mentionCount: Math.max(safeMentions, currentMentions),
          baseScore: hashtag.velocityScore,
          recencyHours: 0,
        });

  await tx.trackedHashtag.update({
    where: { id: hashtag.id },
    data: {
      velocityScore: updatedVelocity,
      momentumDeltaPct,
      mentionCount7d: currentMentions,
      lastCheckedAt: capturedAt,
    },
  });

  return {
    snapshotId: snapshot.id,
    tag: hashtag.tag,
    velocityScore: updatedVelocity,
    momentumDeltaPct,
    mentionCount7d: currentMentions,
  };
}

/**
 * Persists a HashtagSnapshot under PostgreSQL 16 RLS and emits `smm.hashtag.trending.v1`
 * when velocity or momentum crosses the trending threshold.
 */
export async function recordHashtagSnapshot(params: {
  tenantId: string;
  trackedHashtagId: string;
  source: string;
  mentionCount: number;
  velocityScore?: number;
  samplePosts?: unknown[];
  capturedAt?: Date;
  correlationId?: string;
}): Promise<{
  snapshotId: string;
  tag: string;
  velocityScore: number;
  momentumDeltaPct: number;
  mentionCount7d: number;
}> {
  const result = await withTenantRls(params.tenantId, (tx) =>
    recordHashtagSnapshotInTx(tx, params)
  );

  if (result.velocityScore >= 75 || result.momentumDeltaPct >= 20) {
    await publishSmmEvent({
      tenantId: params.tenantId,
      eventType: "smm.hashtag.trending.v1",
      correlationId: params.correlationId,
      payload: {
        trackedHashtagId: params.trackedHashtagId,
        tag: result.tag,
        source: params.source,
        velocityScore: result.velocityScore,
        momentumDeltaPct: result.momentumDeltaPct,
        mentionCount7d: result.mentionCount7d,
      },
    });
  }

  return result;
}

export async function ensureTrackedHashtagInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  tag: string,
  categoryId?: string | null,
  initialVelocityScore = 50
): Promise<{ id: string; tag: string }> {
  const now = new Date();
  const record = await tx.trackedHashtag.upsert({
    where: { tenantId_tag: { tenantId, tag } },
    update: { lastCheckedAt: now },
    create: {
      tenantId,
      tag,
      categoryId: categoryId ?? null,
      origin: "auto_discovered",
      status: "active",
      velocityScore: initialVelocityScore,
      lastCheckedAt: now,
    },
    select: { id: true, tag: true, categoryId: true },
  });

  if (!record.categoryId && categoryId) {
    await tx.trackedHashtag.updateMany({
      where: { id: record.id, tenantId, categoryId: null },
      data: { categoryId, lastCheckedAt: now },
    });
  }

  return { id: record.id, tag: record.tag };
}

/**
 * Upserts pre-aggregated canonical co-occurrence deltas `(tagA, tagB) -> delta`
 * using an already-resolved `tag -> trackedHashtagId` map inside an active RLS tx.
 */
export async function upsertHashtagCoOccurrenceDeltasInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  tagIdMap: Map<string, string>,
  pairDeltas: Iterable<{ tagA: string; tagB: string; delta: number }>
): Promise<number> {
  const now = new Date();
  const canonicalEdges: Array<{
    hashtagAId: string;
    hashtagBId: string;
    delta: number;
  }> = [];

  for (const pair of pairDeltas) {
    if (pair.delta <= 0) continue;
    const id1 = tagIdMap.get(pair.tagA);
    const id2 = tagIdMap.get(pair.tagB);
    if (!id1 || !id2 || id1 === id2) continue;
    const [hashtagAId, hashtagBId] = id1 < id2 ? [id1, id2] : [id2, id1];
    canonicalEdges.push({ hashtagAId, hashtagBId, delta: pair.delta });
  }

  // Deterministic lock acquisition order prevents PostgreSQL AB/BA deadlocks
  canonicalEdges.sort((a, b) =>
    a.hashtagAId < b.hashtagAId
      ? -1
      : a.hashtagAId > b.hashtagAId
        ? 1
        : a.hashtagBId < b.hashtagBId
          ? -1
          : a.hashtagBId > b.hashtagBId
            ? 1
            : 0
  );

  let edgesUpdated = 0;
  for (const edge of canonicalEdges) {
    await tx.hashtagCoOccurrence.upsert({
      where: {
        tenantId_hashtagAId_hashtagBId: {
          tenantId,
          hashtagAId: edge.hashtagAId,
          hashtagBId: edge.hashtagBId,
        },
      },
      update: {
        coOccurrenceCount: { increment: edge.delta },
        lastObservedAt: now,
      },
      create: {
        tenantId,
        hashtagAId: edge.hashtagAId,
        hashtagBId: edge.hashtagBId,
        coOccurrenceCount: edge.delta,
        avgEngagementRate: null,
        lastObservedAt: now,
      },
    });
    edgesUpdated += 1;
  }

  return edgesUpdated;
}

/**
 * Upserts canonical-ordered (hashtagAId < hashtagBId) co-occurrence edges for a set of tags
 * inside an active PostgreSQL 16 RLS transaction. Returns the number of edges updated.
 */
export async function upsertHashtagCoOccurrencesInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  tags: string[],
  categoryId?: string | null,
  avgEngagementRate?: number | null
): Promise<number> {
  const normalizedSet = new Set<string>();
  for (const raw of tags) {
    const normalized = normalizeHashtag(raw);
    if (normalized) {
      normalizedSet.add(normalized);
      if (normalizedSet.size >= MAX_COOCCURRENCE_TAGS_PER_BATCH) break;
    }
  }

  // Sort tags lexicographically so concurrent transactions lock TrackedHashtag rows in identical order
  const uniqueTags = Array.from(normalizedSet).sort();
  if (uniqueTags.length < 2) {
    return 0;
  }

  const resolved: Array<{ id: string; tag: string }> = [];
  for (const tag of uniqueTags) {
    const record = await ensureTrackedHashtagInTx(tx, tenantId, tag, categoryId);
    resolved.push(record);
  }

  // Sort resolved IDs ascending so all generated (hashtagAId, hashtagBId) pairs lock in deterministic order
  resolved.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  let edgesUpdated = 0;
  const now = new Date();

  for (let i = 0; i < resolved.length; i += 1) {
    for (let j = i + 1; j < resolved.length; j += 1) {
      const hashtagAId = resolved[i].id;
      const hashtagBId = resolved[j].id;
      if (hashtagAId === hashtagBId) continue;

      await tx.hashtagCoOccurrence.upsert({
        where: {
          tenantId_hashtagAId_hashtagBId: {
            tenantId,
            hashtagAId,
            hashtagBId,
          },
        },
        update: {
          coOccurrenceCount: { increment: 1 },
          lastObservedAt: now,
          ...(avgEngagementRate !== undefined && avgEngagementRate !== null
            ? { avgEngagementRate }
            : {}),
        },
        create: {
          tenantId,
          hashtagAId,
          hashtagBId,
          coOccurrenceCount: 1,
          avgEngagementRate: avgEngagementRate ?? null,
          lastObservedAt: now,
        },
      });
      edgesUpdated += 1;
    }
  }

  return edgesUpdated;
}

/**
 * Normalizes a list of hashtag variants and increments canonical (hashtagAId < hashtagBId)
 * co-occurrence edges inside PostgreSQL 16 RLS without duplicate key errors.
 */
export async function upsertHashtagCoOccurrences(
  tenantId: string,
  tags: string[],
  categoryId?: string | null
): Promise<void> {
  await withTenantRls(tenantId, async (tx) => {
    await upsertHashtagCoOccurrencesInTx(tx, tenantId, tags, categoryId);
  });
}

function computeNodeSize(velocityScore: number): number {
  const clamped = Math.min(100, Math.max(0, velocityScore));
  return Math.round((0.6 + (clamped / 100) * 1.4) * 100) / 100;
}

/**
 * Builds the 3D sphere hashtag co-occurrence graph for a workspace.
 * When `categoryId` is supplied, retains direct neighbor nodes across categories so
 * cross-category connections remain visible on the sphere.
 */
export async function getHashtagGraph(
  tenantId: string,
  categoryId?: string
): Promise<HashtagGraphData> {
  return withTenantRls(tenantId, async (tx) => {
    const allHashtags = await tx.trackedHashtag.findMany({
      where: {
        tenantId,
        status: "active",
      },
      include: {
        category: {
          select: {
            id: true,
            slug: true,
            name: true,
          },
        },
      },
    });

    const hashtagMap = new Map(allHashtags.map((h) => [h.id, h]));

    const allEdges = await tx.hashtagCoOccurrence.findMany({
      where: { tenantId },
      orderBy: [{ coOccurrenceCount: "desc" }, { lastObservedAt: "desc" }],
    });

    const activeEdges = allEdges.filter(
      (edge) =>
        hashtagMap.has(edge.hashtagAId) && hashtagMap.has(edge.hashtagBId)
    );

    const trimmedCategoryId = categoryId?.trim() || undefined;
    const primaryNodeIds = new Set<string>();

    if (trimmedCategoryId) {
      for (const h of allHashtags) {
        if (h.categoryId === trimmedCategoryId) {
          primaryNodeIds.add(h.id);
        }
      }
    } else {
      for (const h of allHashtags) {
        primaryNodeIds.add(h.id);
      }
    }

    const retainedEdges = trimmedCategoryId
      ? activeEdges.filter(
          (edge) =>
            primaryNodeIds.has(edge.hashtagAId) ||
            primaryNodeIds.has(edge.hashtagBId)
        )
      : activeEdges;

    const includedNodeIds = new Set<string>(primaryNodeIds);
    for (const edge of retainedEdges) {
      includedNodeIds.add(edge.hashtagAId);
      includedNodeIds.add(edge.hashtagBId);
    }

    const degreeMap = new Map<string, number>();
    for (const edge of retainedEdges) {
      degreeMap.set(edge.hashtagAId, (degreeMap.get(edge.hashtagAId) ?? 0) + 1);
      degreeMap.set(edge.hashtagBId, (degreeMap.get(edge.hashtagBId) ?? 0) + 1);
    }

    const nodes: HashtagGraphNode[] = [];
    for (const nodeId of includedNodeIds) {
      const h = hashtagMap.get(nodeId);
      if (!h) continue;
      nodes.push({
        id: h.id,
        tag: h.tag,
        categoryId: h.categoryId,
        categorySlug: h.category?.slug ?? null,
        categoryName: h.category?.name ?? null,
        origin: h.origin,
        status: h.status,
        velocityScore: h.velocityScore,
        momentumDeltaPct: h.momentumDeltaPct,
        mentionCount7d: h.mentionCount7d,
        workspaceAvgEngagementRate: h.workspaceAvgEngagementRate,
        degree: degreeMap.get(h.id) ?? 0,
        size: computeNodeSize(h.velocityScore),
        isDirectMatch: primaryNodeIds.has(h.id),
      });
    }

    nodes.sort(
      (a, b) =>
        b.velocityScore - a.velocityScore || a.tag.localeCompare(b.tag)
    );

    const edges: HashtagGraphEdge[] = retainedEdges.map((edge) => {
      const nodeA = hashtagMap.get(edge.hashtagAId)!;
      const nodeB = hashtagMap.get(edge.hashtagBId)!;
      return {
        id: edge.id,
        source: edge.hashtagAId,
        target: edge.hashtagBId,
        sourceTag: nodeA.tag,
        targetTag: nodeB.tag,
        weight: edge.coOccurrenceCount,
        coOccurrenceCount: edge.coOccurrenceCount,
        avgEngagementRate: edge.avgEngagementRate,
        lastObservedAt: edge.lastObservedAt.toISOString(),
      };
    });

    return { nodes, edges };
  });
}
