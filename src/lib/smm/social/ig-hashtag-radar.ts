import crypto from "node:crypto";
import { withTenantRls } from "@/lib/prisma";
import {
  calculateVelocityScore,
  ensureTrackedHashtagInTx,
  extractHashtagsFromText,
  normalizeHashtag,
  recordHashtagSnapshotInTx,
  upsertHashtagCoOccurrenceDeltasInTx,
} from "@/lib/smm/hashtag-graph";
import {
  type SocialFetch,
  getFreshSocialAccessToken,
  getMetaGraphVersion,
  isSocialSandboxAllowed,
  markSocialAccountExpired,
} from "./oauth-providers";
import { sanitizeUpstreamError } from "./publishers";

export const IG_HASHTAG_ROLLING_LIMIT_7D = 30;
const ROLLING_7D_MS = 7 * 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8_000;

export interface IgHashtagRefreshResult {
  connected: boolean;
  signalsCreated: number;
  signalsUpdated: number;
  hashtagsUpdated: number;
  budgetUsed7d: number;
  budgetLimit7d: number;
  warnings: string[];
}

export async function getInstagramHashtagBudget(
  tenantId: string,
  igAccountId: string
): Promise<{ used7d: number; limit7d: number; remaining7d: number }> {
  const cutoff = new Date(Date.now() - ROLLING_7D_MS);
  const used7d = await withTenantRls(tenantId, (tx) =>
    tx.instagramHashtagQuota.count({
      where: {
        tenantId,
        igAccountId,
        firstQueriedAt: { gte: cutoff },
      },
    })
  );
  return {
    used7d,
    limit7d: IG_HASHTAG_ROLLING_LIMIT_7D,
    remaining7d: Math.max(0, IG_HASHTAG_ROLLING_LIMIT_7D - used7d),
  };
}

interface IgMediaItem {
  id: string;
  caption: string;
  permalink: string;
  likeCount: number;
  commentsCount: number;
  timestamp: Date;
  seedTag: string;
  categoryId: string | null;
}

/**
 * Queries Meta's official Instagram Hashtag Search API (`ig_hashtag_search` + `top_media`)
 * while strictly enforcing Meta's 30 unique hashtags per 7-day rolling window per IG account.
 * Re-querying an already-counted hashtag within the 7-day window does NOT consume a new slot.
 * Safely omits reliance on `media_url` (Meta July 2026 rule) by falling back to `permalink`.
 */
export async function refreshInstagramHashtagSignals(
  tenantId: string,
  options?: { maxTagsPerRun?: number; fetchImpl?: SocialFetch }
): Promise<IgHashtagRefreshResult> {
  const maxTagsPerRun = Math.min(Math.max(options?.maxTagsPerRun ?? 5, 1), 10);
  const warnings: string[] = [];

  const tokenRes = await getFreshSocialAccessToken({
    tenantId,
    platform: "instagram_reels",
    fetchImpl: options?.fetchImpl,
  });

  if (!tokenRes.ok || !tokenRes.externalAccountId) {
    return {
      connected: false,
      signalsCreated: 0,
      signalsUpdated: 0,
      hashtagsUpdated: 0,
      budgetUsed7d: 0,
      budgetLimit7d: IG_HASHTAG_ROLLING_LIMIT_7D,
      warnings:
        tokenRes.ok || tokenRes.reason === "not_connected"
          ? []
          : [sanitizeUpstreamError(tokenRes.detail)],
    };
  }

  const igAccountId = tokenRes.externalAccountId;
  const now = new Date();
  const cutoff = new Date(now.getTime() - ROLLING_7D_MS);

  // Phase 1: Short RLS read tx to load watched hashtags + current 7-day quota rows
  const { watchedTags, activeQuotaRows } = await withTenantRls(
    tenantId,
    async (tx) => {
      const [tags, quota] = await Promise.all([
        tx.trackedHashtag.findMany({
          where: { tenantId, status: "active" },
          orderBy: [{ velocityScore: "desc" }, { createdAt: "desc" }],
          take: 30,
          select: { id: true, tag: true, categoryId: true },
        }),
        tx.instagramHashtagQuota.findMany({
          where: {
            tenantId,
            igAccountId,
            firstQueriedAt: { gte: cutoff },
          },
          select: {
            id: true,
            normalizedTag: true,
            igHashtagId: true,
          },
        }),
      ]);
      return { watchedTags: tags, activeQuotaRows: quota };
    }
  );

  const activeQuotaByTag = new Map(
    activeQuotaRows.map((row) => [row.normalizedTag, row])
  );
  let used7d = activeQuotaRows.length;

  const useSandbox = isSocialSandboxAllowed() && !options?.fetchImpl;
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const version = getMetaGraphVersion();

  const collectedMedia: IgMediaItem[] = [];
  const quotaUpdates: Array<{
    normalizedTag: string;
    igHashtagId: string;
    isNewSlot: boolean;
  }> = [];

  let processedCount = 0;

  // Phase 2: Query Meta API strictly OUTSIDE DB transactions
  for (const watched of watchedTags) {
    if (processedCount >= maxTagsPerRun) break;
    const normalizedTag = normalizeHashtag(watched.tag);
    if (!normalizedTag) continue;

    const existingQuota = activeQuotaByTag.get(normalizedTag);
    if (!existingQuota && used7d >= IG_HASHTAG_ROLLING_LIMIT_7D) {
      warnings.push(
        `Instagram 7-day hashtag search budget (${IG_HASHTAG_ROLLING_LIMIT_7D}/${IG_HASHTAG_ROLLING_LIMIT_7D}) reached. Skipping new tag #${normalizedTag} until a 7-day slot expires.`
      );
      continue;
    }

    processedCount += 1;

    if (useSandbox) {
      const igHashtagId =
        existingQuota?.igHashtagId ?? `sbx_ig_tag_${normalizedTag}`;
      if (!existingQuota) {
        used7d += 1;
        activeQuotaByTag.set(normalizedTag, {
          id: "sandbox",
          normalizedTag,
          igHashtagId,
        });
      }
      quotaUpdates.push({
        normalizedTag,
        igHashtagId,
        isNewSlot: !existingQuota,
      });
      collectedMedia.push({
        id: `sbx_ig_media_${normalizedTag}_1`,
        caption: `Instagram Reels trending breakdown for #${normalizedTag} #reelsgrowth #smallbusiness`,
        permalink: `https://www.instagram.com/explore/tags/${normalizedTag}/`,
        likeCount: 340,
        commentsCount: 28,
        timestamp: now,
        seedTag: normalizedTag,
        categoryId: watched.categoryId,
      });
      continue;
    }

    try {
      let igHashtagId = existingQuota?.igHashtagId ?? "";

      if (!igHashtagId) {
        const searchUrl =
          `https://graph.facebook.com/${version}/ig_hashtag_search?` +
          new URLSearchParams({
            user_id: igAccountId,
            q: normalizedTag,
            access_token: tokenRes.accessToken,
          }).toString();

        const searchRes = await fetchFn(searchUrl, {
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        const searchJson = (await searchRes.json().catch(() => null)) as {
          data?: Array<{ id?: string }>;
          error?: { code?: number; message?: string };
        } | null;

        if (searchRes.status === 401 || searchJson?.error?.code === 190) {
          const safeMsg = sanitizeUpstreamError(
            searchJson?.error?.message ||
              "Instagram authorization expired during hashtag search.",
            [tokenRes.accessToken]
          );
          await markSocialAccountExpired({
            tenantId,
            platform: "instagram_reels",
            reason: safeMsg,
          });
          warnings.push(safeMsg);
          break;
        }

        if (!searchRes.ok || !searchJson?.data?.[0]?.id) {
          warnings.push(
            `Instagram ig_hashtag_search returned no ID for #${normalizedTag}.`
          );
          continue;
        }

        igHashtagId = searchJson.data[0].id;
        used7d += 1;
        activeQuotaByTag.set(normalizedTag, {
          id: "pending",
          normalizedTag,
          igHashtagId,
        });
      }

      quotaUpdates.push({
        normalizedTag,
        igHashtagId,
        isNewSlot: !existingQuota,
      });

      // Query top_media without depending on `media_url` (Meta July 2026 rule)
      const mediaUrl =
        `https://graph.facebook.com/${version}/${encodeURIComponent(igHashtagId)}/top_media?` +
        new URLSearchParams({
          user_id: igAccountId,
          fields: "id,caption,permalink,like_count,comments_count,timestamp",
          access_token: tokenRes.accessToken,
        }).toString();

      const mediaRes = await fetchFn(mediaUrl, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      const mediaJson = (await mediaRes.json().catch(() => null)) as {
        data?: Array<{
          id?: string;
          caption?: string;
          permalink?: string;
          like_count?: number;
          comments_count?: number;
          timestamp?: string;
        }>;
        error?: { code?: number; message?: string };
      } | null;

      if (mediaRes.status === 401 || mediaJson?.error?.code === 190) {
        const safeMsg = sanitizeUpstreamError(
          mediaJson?.error?.message ||
            "Instagram authorization expired while fetching hashtag media.",
          [tokenRes.accessToken]
        );
        await markSocialAccountExpired({
          tenantId,
          platform: "instagram_reels",
          reason: safeMsg,
        });
        warnings.push(safeMsg);
        break;
      }

      if (!mediaRes.ok || !mediaJson?.data) {
        continue;
      }

      for (const item of mediaJson.data.slice(0, 6)) {
        if (!item.id) continue;
        const caption = (item.caption ?? "").trim();
        const permalink =
          item.permalink?.trim() ||
          `https://www.instagram.com/explore/tags/${normalizedTag}/`;
        const parsedTs = item.timestamp ? Date.parse(item.timestamp) : NaN;
        collectedMedia.push({
          id: item.id,
          caption,
          permalink,
          likeCount: Math.max(0, Number(item.like_count ?? 0) || 0),
          commentsCount: Math.max(0, Number(item.comments_count ?? 0) || 0),
          timestamp: Number.isNaN(parsedTs) ? now : new Date(parsedTs),
          seedTag: normalizedTag,
          categoryId: watched.categoryId,
        });
      }
    } catch (err) {
      warnings.push(
        sanitizeUpstreamError(
          err instanceof Error
            ? err.message
            : `Instagram hashtag lookup failed for #${normalizedTag}.`,
          [tokenRes.accessToken]
        )
      );
    }
  }

  let signalsCreated = 0;
  let signalsUpdated = 0;
  let hashtagsUpdated = 0;

  // Phase 3: Short RLS write tx for quota rows, TrendSignals, TrackedHashtags, and co-occurrences
  if (quotaUpdates.length > 0 || collectedMedia.length > 0) {
    const expiresAt = new Date(now.getTime() + ROLLING_7D_MS);

    await withTenantRls(tenantId, async (tx) => {
      for (const q of quotaUpdates) {
        const existingRow = await tx.instagramHashtagQuota.findUnique({
          where: {
            tenantId_igAccountId_normalizedTag: {
              tenantId,
              igAccountId,
              normalizedTag: q.normalizedTag,
            },
          },
        });
        if (!existingRow) {
          await tx.instagramHashtagQuota.create({
            data: {
              tenantId,
              igAccountId,
              normalizedTag: q.normalizedTag,
              igHashtagId: q.igHashtagId,
              firstQueriedAt: now,
              lastQueriedAt: now,
            },
          });
        } else {
          // If the old row expired (>7d), reset firstQueriedAt to now; otherwise keep original window anchor
          const isExpired = existingRow.firstQueriedAt.getTime() < cutoff.getTime();
          await tx.instagramHashtagQuota.update({
            where: { id: existingRow.id },
            data: {
              igHashtagId: q.igHashtagId,
              lastQueriedAt: now,
              ...(isExpired ? { firstQueriedAt: now } : {}),
            },
          });
        }
      }

      const tagStats = new Map<
        string,
        { count: number; maxVelocity: number; categoryId: string | null }
      >();
      const pairDeltas = new Map<
        string,
        { tagA: string; tagB: string; delta: number }
      >();

      for (const item of collectedMedia) {
        const extracted = extractHashtagsFromText(item.caption);
        const allTags = Array.from(new Set([item.seedTag, ...extracted])).slice(
          0,
          12
        );
        const engagementMass = item.likeCount + item.commentsCount * 3;
        const velocity = calculateVelocityScore({
          mentionCount: Math.max(5, engagementMass),
          sourceWeight: 1.15,
          recencyHours: Math.max(
            1,
            (now.getTime() - item.timestamp.getTime()) / 3_600_000
          ),
        });

        const externalId = `ig-${crypto
          .createHash("sha256")
          .update(item.id)
          .digest("hex")
          .slice(0, 20)}`;

        const existingSignal = await tx.trendSignal.findUnique({
          where: {
            tenantId_source_externalId: {
              tenantId,
              source: "instagram_api",
              externalId,
            },
          },
          select: { id: true },
        });

        const title =
          item.caption.split("\n")[0]?.trim().slice(0, 140) ||
          `Instagram Reel #${item.seedTag}`;

        await tx.trendSignal.upsert({
          where: {
            tenantId_source_externalId: {
              tenantId,
              source: "instagram_api",
              externalId,
            },
          },
          create: {
            tenantId,
            categoryId: item.categoryId,
            scope: "hashtag",
            source: "instagram_api",
            externalId,
            title,
            summary: item.caption.slice(0, 360),
            sourceUrl: item.permalink,
            regionCode: "GLOBAL",
            velocityScore: velocity,
            relevanceScore: Math.min(100, velocity),
            tagsJson: JSON.stringify(allTags),
            rawMetadataJson: JSON.stringify({
              igMediaId: item.id,
              likeCount: item.likeCount,
              commentsCount: item.commentsCount,
              seedTag: item.seedTag,
            }),
            status: "active",
            observedAt: now,
            expiresAt,
          },
          update: {
            title,
            summary: item.caption.slice(0, 360),
            sourceUrl: item.permalink,
            velocityScore: velocity,
            tagsJson: JSON.stringify(allTags),
            observedAt: now,
            expiresAt,
          },
        });

        if (existingSignal) {
          signalsUpdated += 1;
        } else {
          signalsCreated += 1;
        }

        for (const tag of allTags) {
          const cur = tagStats.get(tag);
          if (cur) {
            cur.count += 1;
            cur.maxVelocity = Math.max(cur.maxVelocity, velocity);
          } else {
            tagStats.set(tag, {
              count: 1,
              maxVelocity: velocity,
              categoryId: item.categoryId,
            });
          }
        }

        for (let i = 0; i < allTags.length; i += 1) {
          for (let j = i + 1; j < allTags.length; j += 1) {
            const [tagA, tagB] =
              allTags[i] < allTags[j]
                ? [allTags[i], allTags[j]]
                : [allTags[j], allTags[i]];
            const key = `${tagA}::${tagB}`;
            const cur = pairDeltas.get(key);
            if (cur) {
              cur.delta += 1;
            } else {
              pairDeltas.set(key, { tagA, tagB, delta: 1 });
            }
          }
        }
      }

      const tagIdMap = new Map<string, string>();
      for (const [tag, stat] of Array.from(tagStats.entries()).sort(([a], [b]) =>
        a.localeCompare(b)
      )) {
        const tracked = await ensureTrackedHashtagInTx(
          tx,
          tenantId,
          tag,
          stat.categoryId,
          stat.maxVelocity
        );
        tagIdMap.set(tag, tracked.id);
        await recordHashtagSnapshotInTx(tx, {
          tenantId,
          trackedHashtagId: tracked.id,
          source: "instagram_api",
          mentionCount: stat.count * 10,
          velocityScore: stat.maxVelocity,
          capturedAt: now,
        });
        hashtagsUpdated += 1;
      }

      if (pairDeltas.size > 0) {
        await upsertHashtagCoOccurrenceDeltasInTx(
          tx,
          tenantId,
          tagIdMap,
          pairDeltas.values()
        );
      }
    });
  }

  const finalBudget = await getInstagramHashtagBudget(tenantId, igAccountId);

  return {
    connected: true,
    signalsCreated,
    signalsUpdated,
    hashtagsUpdated,
    budgetUsed7d: finalBudget.used7d,
    budgetLimit7d: finalBudget.limit7d,
    warnings,
  };
}
