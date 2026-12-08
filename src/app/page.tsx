import Link from "next/link";
import {
  BarChart3,
  CalendarDays,
  Flame,
  Hash,
  Settings,
  Sparkles,
} from "lucide-react";
import { withTenantRls } from "@/lib/prisma";
import { getWorkspaceContext } from "@/lib/smm/workspace-context";

export const dynamic = "force-dynamic";

const PLATFORM_LABELS: Record<string, string> = {
  youtube_shorts: "YouTube Shorts",
  tiktok: "TikTok",
  instagram_reels: "Instagram Reels",
};

const SOURCE_LABELS: Record<string, string> = {
  youtube: "YouTube",
  google_trends: "Google Trends",
  google_news: "Google News",
  reddit: "Reddit",
  manual: "Manual",
};

const STATUS_STYLES: Record<string, { label: string; className: string }> = {
  draft: {
    label: "Draft",
    className:
      "bg-[var(--surface-subtle)] text-[var(--ink-secondary)] border-[var(--border)]",
  },
  ready: {
    label: "Ready to post",
    className:
      "bg-[#fdf4e3] text-[#9a5b09] border-[#f2dca8]",
  },
  scheduled: {
    label: "Scheduled",
    className:
      "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)]",
  },
  published: {
    label: "Published",
    className:
      "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)]",
  },
};

function formatScheduledDate(date: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(date);
  }
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${Math.max(mb, 0.1).toFixed(1)} MB`;
}

export default async function CommandCenterPage() {
  const context = await getWorkspaceContext();
  const { workspace } = context;

  const overview = await withTenantRls(context.tenantId, async (tx) => {
    const [
      activeTrendCount,
      activeHashtagCount,
      pendingDraftCount,
      totalRecommendationCount,
      activeCampaignCount,
      upcomingPostCount,
      publishedPostCount,
      topTrends,
      risingHashtags,
      upcomingPosts,
      publishedPostsWithMetrics,
    ] = await Promise.all([
      tx.trendSignal.count({
        where: { tenantId: context.tenantId, status: "active" },
      }),
      tx.trackedHashtag.count({
        where: { tenantId: context.tenantId, status: "active" },
      }),
      tx.postRecommendation.count({
        where: { tenantId: context.tenantId, status: "pending_review" },
      }),
      tx.postRecommendation.count({
        where: { tenantId: context.tenantId },
      }),
      tx.campaign.count({
        where: { tenantId: context.tenantId, status: "active" },
      }),
      tx.scheduledPost.count({
        where: {
          tenantId: context.tenantId,
          status: { in: ["draft", "ready", "scheduled"] },
        },
      }),
      tx.scheduledPost.count({
        where: { tenantId: context.tenantId, status: "published" },
      }),
      tx.trendSignal.findMany({
        where: { tenantId: context.tenantId, status: "active" },
        orderBy: [{ velocityScore: "desc" }, { observedAt: "desc" }],
        take: 4,
        include: {
          category: { select: { name: true } },
        },
      }),
      tx.trackedHashtag.findMany({
        where: { tenantId: context.tenantId, status: "active" },
        orderBy: [{ momentumDeltaPct: "desc" }, { velocityScore: "desc" }],
        take: 6,
        select: {
          id: true,
          tag: true,
          velocityScore: true,
          momentumDeltaPct: true,
          mentionCount7d: true,
        },
      }),
      tx.scheduledPost.findMany({
        where: {
          tenantId: context.tenantId,
          status: { in: ["draft", "ready", "scheduled"] },
        },
        orderBy: [{ scheduledFor: "asc" }],
        take: 5,
        include: {
          campaign: { select: { name: true } },
        },
      }),
      tx.scheduledPost.findMany({
        where: { tenantId: context.tenantId, status: "published" },
        select: {
          id: true,
          metricSnapshots: {
            orderBy: [{ capturedAt: "desc" }, { id: "desc" }],
            take: 1,
            select: {
              views: true,
              likes: true,
              comments: true,
              shares: true,
              saves: true,
              engagementRate: true,
            },
          },
        },
      }),
    ]);

    return {
      activeTrendCount,
      activeHashtagCount,
      pendingDraftCount,
      totalRecommendationCount,
      activeCampaignCount,
      upcomingPostCount,
      publishedPostCount,
      topTrends,
      risingHashtags,
      upcomingPosts,
      publishedPostsWithMetrics,
    };
  });

  let totalViews = 0;
  let engagementRateSum = 0;
  let trackedPublishedCount = 0;

  for (const post of overview.publishedPostsWithMetrics) {
    const latest = post.metricSnapshots[0];
    if (!latest) continue;
    trackedPublishedCount += 1;
    totalViews += latest.views;
    engagementRateSum += latest.engagementRate;
  }

  const avgEngagementPct =
    trackedPublishedCount > 0
      ? ((engagementRateSum / trackedPublishedCount) * 100).toFixed(1)
      : "0.0";

  const storagePercent =
    workspace.storageQuotaBytes > 0
      ? Math.min(
          Math.round(
            (workspace.storageUsedBytes / workspace.storageQuotaBytes) * 100
          ),
          100
        )
      : 0;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col gap-4 border-b border-[var(--border)] pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--ink)]">
            {workspace.name} command center
          </h1>
          <p className="max-w-2xl text-sm text-[var(--ink-secondary)]">
            Track rising short-form topics, review AI vertical video scripts, and
            keep your publishing queue moving across Shorts, TikTok, and Reels.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link href="/trends" prefetch={false} className="btn-secondary">
            <Flame className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            Explore trends
          </Link>
          <Link href="/studio" prefetch={false} className="btn-primary">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
            Generate AI post
          </Link>
        </div>
      </div>

      {/* KPI Strip */}
      <section aria-label="Workspace key metrics">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <div className="card-surface rounded-xl p-5">
            <div className="flex items-center justify-between text-xs font-medium text-[var(--ink-secondary)]">
              <span>Active trend signals</span>
              <Flame
                className="h-4 w-4 text-[var(--accent)]"
                aria-hidden="true"
              />
            </div>
            <div className="mt-3 font-mono text-3xl font-semibold tracking-tight text-[var(--ink)] tabular-nums">
              {overview.activeTrendCount}
            </div>
            <p className="mt-1.5 text-xs text-[var(--ink-muted)]">
              {overview.activeHashtagCount} active tracked hashtags
            </p>
          </div>

          <div className="card-surface rounded-xl p-5">
            <div className="flex items-center justify-between text-xs font-medium text-[var(--ink-secondary)]">
              <span>Pending AI drafts</span>
              <Sparkles
                className="h-4 w-4 text-[var(--accent)]"
                aria-hidden="true"
              />
            </div>
            <div className="mt-3 font-mono text-3xl font-semibold tracking-tight text-[var(--ink)] tabular-nums">
              {overview.pendingDraftCount}
            </div>
            <p className="mt-1.5 text-xs text-[var(--ink-muted)]">
              {overview.totalRecommendationCount} total studio briefs
            </p>
          </div>

          <div className="card-surface rounded-xl p-5">
            <div className="flex items-center justify-between text-xs font-medium text-[var(--ink-secondary)]">
              <span>Upcoming scheduled posts</span>
              <CalendarDays
                className="h-4 w-4 text-[var(--accent)]"
                aria-hidden="true"
              />
            </div>
            <div className="mt-3 font-mono text-3xl font-semibold tracking-tight text-[var(--ink)] tabular-nums">
              {overview.upcomingPostCount}
            </div>
            <p className="mt-1.5 text-xs text-[var(--ink-muted)]">
              {overview.activeCampaignCount} active{" "}
              {overview.activeCampaignCount === 1 ? "campaign" : "campaigns"}
            </p>
          </div>

          <div className="card-surface rounded-xl p-5">
            <div className="flex items-center justify-between text-xs font-medium text-[var(--ink-secondary)]">
              <span>Published views</span>
              <BarChart3
                className="h-4 w-4 text-[var(--accent)]"
                aria-hidden="true"
              />
            </div>
            <div className="mt-3 font-mono text-3xl font-semibold tracking-tight text-[var(--ink)] tabular-nums">
              {totalViews.toLocaleString("en-US")}
            </div>
            <p className="mt-1.5 text-xs text-[var(--ink-muted)]">
              {avgEngagementPct}% avg engagement across{" "}
              {overview.publishedPostCount} published{" "}
              {overview.publishedPostCount === 1 ? "post" : "posts"}
            </p>
          </div>
        </div>
      </section>

      {/* Operational Split */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Rising Trends & Hashtags */}
        <div className="space-y-6 lg:col-span-7">
          <section className="card-surface rounded-xl p-6">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[var(--ink)]">
                  Top rising trends
                </h2>
                <p className="text-xs text-[var(--ink-secondary)]">
                  Highest-velocity signals ready to turn into 9:16 scripts
                </p>
              </div>
              <Link
                href="/trends"
                prefetch={false}
                className="text-xs font-medium text-[var(--accent)] hover:text-[var(--accent-hover)] hover:underline"
              >
                View all trends
              </Link>
            </div>

            {overview.topTrends.length === 0 ? (
              <div className="mt-5 rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--canvas)] p-6 text-center">
                <p className="text-sm font-medium text-[var(--ink)]">
                  No active trend signals yet
                </p>
                <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                  Open Trend Radar to refresh Google Trends, News RSS, and
                  YouTube feeds.
                </p>
              </div>
            ) : (
              <ul className="mt-4 divide-y divide-[var(--border)]">
                {overview.topTrends.map((signal) => (
                  <li key={signal.id} className="py-3.5 first:pt-1 last:pb-0">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <p className="text-sm font-medium text-[var(--ink)]">
                          {signal.title}
                        </p>
                        {signal.summary && (
                          <p className="line-clamp-2 text-xs text-[var(--ink-secondary)]">
                            {signal.summary}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-[var(--ink-muted)]">
                          <span className="rounded-md bg-[var(--surface-subtle)] px-2 py-0.5 font-medium text-[var(--ink-secondary)]">
                            {SOURCE_LABELS[signal.source] ?? signal.source}
                          </span>
                          {signal.category && (
                            <span className="rounded-md border border-[var(--border)] px-2 py-0.5 text-[var(--ink-secondary)]">
                              {signal.category.name}
                            </span>
                          )}
                        </div>
                      </div>
                      <span className="shrink-0 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-0.5 font-mono text-xs font-semibold text-[var(--accent)] tabular-nums">
                        {Math.round(signal.velocityScore)}/100
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card-surface rounded-xl p-6">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[var(--ink)]">
                  Rising hashtags
                </h2>
                <p className="text-xs text-[var(--ink-secondary)]">
                  Fastest 7-day momentum tags tracked in this workspace
                </p>
              </div>
              <Link
                href="/trends"
                prefetch={false}
                className="text-xs font-medium text-[var(--accent)] hover:text-[var(--accent-hover)] hover:underline"
              >
                Open hashtag radar
              </Link>
            </div>

            {overview.risingHashtags.length === 0 ? (
              <p className="mt-4 text-xs text-[var(--ink-secondary)]">
                Add hashtags to your watchlist in Trend Radar to monitor
                momentum.
              </p>
            ) : (
              <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {overview.risingHashtags.map((tag) => (
                  <div
                    key={tag.id}
                    className="flex items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--canvas)] px-3 py-2.5"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Hash
                        className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
                        aria-hidden="true"
                      />
                      <span className="truncate font-mono text-xs font-medium text-[var(--ink)]">
                        {tag.tag}
                      </span>
                    </div>
                    <span
                      className={`ml-2 shrink-0 font-mono text-xs font-semibold tabular-nums ${
                        tag.momentumDeltaPct >= 0
                          ? "text-[var(--accent)]"
                          : "text-[var(--ink-muted)]"
                      }`}
                    >
                      {tag.momentumDeltaPct >= 0 ? "+" : ""}
                      {tag.momentumDeltaPct.toFixed(1)}%
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Right: Upcoming Queue & Workspace Profile */}
        <div className="space-y-6 lg:col-span-5">
          <section className="card-surface rounded-xl p-6">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[var(--ink)]">
                  Upcoming publishing queue
                </h2>
                <p className="text-xs text-[var(--ink-secondary)]">
                  Assisted Publish Kits scheduled for release
                </p>
              </div>
              <Link
                href="/calendar"
                prefetch={false}
                className="text-xs font-medium text-[var(--accent)] hover:text-[var(--accent-hover)] hover:underline"
              >
                Open calendar
              </Link>
            </div>

            {overview.upcomingPosts.length === 0 ? (
              <div className="mt-5 rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--canvas)] p-5 text-center">
                <p className="text-sm font-medium text-[var(--ink)]">
                  Your publishing calendar is open
                </p>
                <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                  Approve a script in AI Post Studio to schedule your next
                  vertical video.
                </p>
              </div>
            ) : (
              <ul className="mt-4 space-y-3">
                {overview.upcomingPosts.map((post) => {
                  const statusMeta = STATUS_STYLES[post.status] ?? {
                    label: post.status,
                    className:
                      "bg-[var(--surface-subtle)] text-[var(--ink-secondary)] border-[var(--border)]",
                  };
                  return (
                    <li
                      key={post.id}
                      className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-3.5 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm font-medium text-[var(--ink)]">
                          {post.title}
                        </p>
                        <span
                          className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusMeta.className}`}
                        >
                          {statusMeta.label}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-secondary)]">
                        <span>
                          {PLATFORM_LABELS[post.platform] ?? post.platform}
                        </span>
                        <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                          {formatScheduledDate(
                            post.scheduledFor,
                            workspace.timezone
                          )}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="card-surface rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[var(--ink)]">
                  Workspace configuration
                </h2>
                <p className="text-xs text-[var(--ink-secondary)]">
                  Active brand voice and media quota
                </p>
              </div>
              <Link
                href="/settings"
                prefetch={false}
                className="btn-secondary text-xs py-1.5 px-3"
              >
                <Settings className="h-3.5 w-3.5" aria-hidden="true" />
                Manage settings
              </Link>
            </div>

            <dl className="grid grid-cols-2 gap-3 rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-3.5 text-xs">
              <div>
                <dt className="text-[var(--ink-muted)]">Brand voice</dt>
                <dd className="mt-0.5 font-medium text-[var(--ink)]">
                  {workspace.brandVoice}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--ink-muted)]">Timezone</dt>
                <dd className="mt-0.5 font-mono text-[11px] font-medium text-[var(--ink)]">
                  {workspace.timezone}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-[var(--ink-muted)]">Target audience</dt>
                <dd className="mt-0.5 text-[var(--ink-secondary)]">
                  {workspace.targetAudience || "Not configured yet"}
                </dd>
              </div>
              <div className="col-span-2 pt-1">
                <div className="flex items-center justify-between">
                  <dt className="text-[var(--ink-muted)]">Media storage used</dt>
                  <dd className="font-mono text-[11px] text-[var(--ink-secondary)] tabular-nums">
                    {formatBytes(workspace.storageUsedBytes)} of{" "}
                    {formatBytes(workspace.storageQuotaBytes)}
                  </dd>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--border)]">
                  <div
                    className="h-full rounded-full bg-[var(--accent)]"
                    style={{ width: `${storagePercent}%` }}
                  />
                </div>
              </div>
            </dl>
          </section>
        </div>
      </div>
    </div>
  );
}
