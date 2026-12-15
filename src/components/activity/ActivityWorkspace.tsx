"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import type { SmmRole } from "@/lib/smm/auth";
import type {
  CsvRowError,
  WeeklyRetrospectiveResult,
} from "@/lib/smm/analytics";
import type {
  SmmPlatform,
  WorkspaceAiQuotaStatus,
} from "@/lib/smm/post-studio";

export interface ActivityCampaignOption {
  id: string;
  name: string;
  utmCampaign: string;
}

export interface ActivityCategoryOption {
  id: string;
  name: string;
}

export interface ActivitySnapshotItem {
  id: string;
  source: string;
  views: number;
  reach?: number | null;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  avgWatchSec: number | null;
  engagementRate: number;
  notes: string;
  capturedAt: string;
}

export interface ActivityPostRow {
  id: string;
  title: string;
  platform: SmmPlatform;
  status: string;
  scheduledFor: string;
  publishedAt: string | null;
  externalPostId: string | null;
  externalPostUrl: string | null;
  hashtags: string[];
  campaign: {
    id: string;
    name: string;
    utmCampaign: string;
    categoryId: string | null;
    categoryName: string | null;
  } | null;
  snapshotCount: number;
  latestSnapshot: ActivitySnapshotItem | null;
}

export interface ActivityKpis {
  totalViews: number;
  avgEngagementRate: number;
  publishedPostCount: number;
  trackedPostCount: number;
  topCategoryName: string | null;
  topCategoryViews: number;
}

export interface ActivityDailySeriesPoint {
  date: string;
  youtube_shorts: number;
  tiktok: number;
  instagram_reels: number;
}

export interface ActivityPlatformBreakdown {
  platform: SmmPlatform;
  posts: number;
  views: number;
  avgEngagementRate: number;
}

export interface ActivityWorkspaceProps {
  currentUser: {
    id: string;
    name: string;
    role: SmmRole;
  };
  workspace: {
    id: string;
    name: string;
    timezone: string;
  };
  initialKpis: ActivityKpis;
  initialPosts: ActivityPostRow[];
  initialDailySeries: ActivityDailySeriesPoint[];
  initialPlatformBreakdown: ActivityPlatformBreakdown[];
  initialCampaigns: ActivityCampaignOption[];
  initialCategories: ActivityCategoryOption[];
  connectedPlatforms?: SmmPlatform[];
  youtubeSyncConfigured: boolean;
  initialAiProvider: {
    provider: "gemini" | "deterministic_fallback";
    configured: boolean;
    model: string;
  };
  initialAiQuota: WorkspaceAiQuotaStatus;
}

interface ApiProblemBody {
  detail?: string;
  validation_errors?: Array<{ field?: string; reason?: string }>;
}

const PLATFORM_META: Record<
  SmmPlatform,
  { label: string; color: string; shortLabel: string }
> = {
  youtube_shorts: {
    label: "YouTube Shorts",
    shortLabel: "Shorts",
    color: "#135d3f",
  },
  tiktok: {
    label: "TikTok",
    shortLabel: "TikTok",
    color: "#b45309",
  },
  instagram_reels: {
    label: "Instagram Reels",
    shortLabel: "Reels",
    color: "#4f46e5",
  },
};

function readProblemMessage(body: ApiProblemBody | null, fallback: string): string {
  return body?.validation_errors?.[0]?.reason || body?.detail || fallback;
}

function isSafeHttpUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function formatNumber(n: number): string {
  return new Intl.NumberFormat("en-US").format(Math.round(n));
}

function formatPercent(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "0.0%";
  return `${(rate * 100).toFixed(1)}%`;
}

function formatShortDay(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return isoDate;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(d);
}

function buildPolylinePath(
  points: Array<{ x: number; y: number }>
): string {
  return points
    .map((pt, index) => `${index === 0 ? "M" : "L"} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
    .join(" ");
}

export function ActivityWorkspace({
  currentUser,
  workspace,
  initialKpis,
  initialPosts,
  initialDailySeries,
  initialPlatformBreakdown,
  initialCampaigns,
  initialCategories,
  connectedPlatforms = [],
  youtubeSyncConfigured,
  initialAiProvider,
  initialAiQuota,
}: ActivityWorkspaceProps) {
  const canEdit =
    currentUser.role === "workspace_admin" || currentUser.role === "marketer";

  const [posts, setPosts] = useState<ActivityPostRow[]>(initialPosts);
  const [dailySeries, setDailySeries] =
    useState<ActivityDailySeriesPoint[]>(initialDailySeries);
  const [aiQuota, setAiQuota] = useState<WorkspaceAiQuotaStatus>(initialAiQuota);

  // Table filters
  const [platformFilter, setPlatformFilter] = useState<string>("all");
  const [campaignFilter, setCampaignFilter] = useState<string>("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");

  // Banner feedback (YouTube & Connected Platforms sync)
  const [syncingYoutube, setSyncingYoutube] = useState(false);
  const [syncingConnected, setSyncingConnected] = useState(false);
  const [connectedSyncSummary, setConnectedSyncSummary] = useState<
    Array<{
      platform: SmmPlatform;
      connected: boolean;
      postsSynced: number;
      snapshotsCreated: number;
      warning?: string;
    }> | null
  >(null);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // AI Weekly Retrospective state
  const [retrospective, setRetrospective] =
    useState<WeeklyRetrospectiveResult | null>(null);
  const [loadingRetro, setLoadingRetro] = useState(false);
  const [retroError, setRetroError] = useState<string | null>(null);

  // Log Metrics Drawer state
  const [metricsOpen, setMetricsOpen] = useState(false);
  const [metricsPostId, setMetricsPostId] = useState<string>(
    initialPosts[0]?.id ?? ""
  );
  const [viewsInput, setViewsInput] = useState("0");
  const [likesInput, setLikesInput] = useState("0");
  const [commentsInput, setCommentsInput] = useState("0");
  const [sharesInput, setSharesInput] = useState("0");
  const [savesInput, setSavesInput] = useState("0");
  const [watchSecInput, setWatchSecInput] = useState("");
  const [notesInput, setNotesInput] = useState("");
  const [savingMetrics, setSavingMetrics] = useState(false);
  const [metricsError, setMetricsError] = useState<string | null>(null);

  // Import CSV Dialog state
  const [csvOpen, setCsvOpen] = useState(false);
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [csvText, setCsvText] = useState("");
  const [importingCsv, setImportingCsv] = useState(false);
  const [csvError, setCsvError] = useState<string | null>(null);
  const [csvResult, setCsvResult] = useState<{
    importedCount: number;
    errors: CsvRowError[];
  } | null>(null);

  useEffect(() => {
    if (!metricsOpen && !csvOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMetricsOpen(false);
        setCsvOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [metricsOpen, csvOpen]);

  // Recompute KPIs and platform breakdown dynamically whenever posts update
  const computedMetrics = useMemo(() => {
    let totalViews = 0;
    let rateSum = 0;
    let trackedPostCount = 0;
    let publishedPostCount = 0;

    const platMap = new Map<
      SmmPlatform,
      { posts: number; views: number; rateSum: number }
    >();
    const catMap = new Map<string, { name: string; views: number }>();

    for (const post of posts) {
      if (post.status === "published") publishedPostCount += 1;
      const snap = post.latestSnapshot;
      if (!snap) continue;
      trackedPostCount += 1;
      totalViews += snap.views;
      rateSum += snap.engagementRate;

      const p = platMap.get(post.platform) ?? { posts: 0, views: 0, rateSum: 0 };
      p.posts += 1;
      p.views += snap.views;
      p.rateSum += snap.engagementRate;
      platMap.set(post.platform, p);

      if (post.campaign?.categoryId && post.campaign.categoryName) {
        const c = catMap.get(post.campaign.categoryId) ?? {
          name: post.campaign.categoryName,
          views: 0,
        };
        c.views += snap.views;
        catMap.set(post.campaign.categoryId, c);
      }
    }

    let topCategoryName: string | null = null;
    let topCategoryViews = 0;
    for (const c of catMap.values()) {
      if (c.views > topCategoryViews) {
        topCategoryViews = c.views;
        topCategoryName = c.name;
      }
    }

    const platformBreakdown: ActivityPlatformBreakdown[] = (
      ["youtube_shorts", "tiktok", "instagram_reels"] as SmmPlatform[]
    ).map((platform) => {
      const entry = platMap.get(platform);
      return {
        platform,
        posts: entry?.posts ?? 0,
        views: entry?.views ?? 0,
        avgEngagementRate:
          entry && entry.posts > 0 ? entry.rateSum / entry.posts : 0,
      };
    });

    const topPlatform = [...platformBreakdown].sort(
      (a, b) => b.views - a.views
    )[0];

    return {
      kpis: {
        totalViews: posts.length > 0 ? totalViews : initialKpis.totalViews,
        avgEngagementRate:
          trackedPostCount > 0
            ? rateSum / trackedPostCount
            : initialKpis.avgEngagementRate,
        publishedPostCount,
        trackedPostCount,
        topCategoryName: topCategoryName ?? initialKpis.topCategoryName,
        topCategoryViews: topCategoryName
          ? topCategoryViews
          : initialKpis.topCategoryViews,
      },
      platformBreakdown:
        posts.length > 0 ? platformBreakdown : initialPlatformBreakdown,
      topPlatform,
    };
  }, [posts, initialKpis, initialPlatformBreakdown]);

  const filteredPosts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return posts.filter((post) => {
      if (platformFilter !== "all" && post.platform !== platformFilter) {
        return false;
      }
      if (campaignFilter !== "all" && post.campaign?.id !== campaignFilter) {
        return false;
      }
      if (
        categoryFilter !== "all" &&
        post.campaign?.categoryId !== categoryFilter
      ) {
        return false;
      }
      if (q) {
        const hay = `${post.title} ${post.campaign?.name ?? ""} ${post.campaign?.categoryName ?? ""} ${post.hashtags.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [posts, platformFilter, campaignFilter, categoryFilter, searchQuery]);

  const liveMetricsPreviewRate = useMemo(() => {
    const views = Number.parseInt(viewsInput, 10) || 0;
    if (views <= 0) return 0;
    const engagements =
      (Number.parseInt(likesInput, 10) || 0) +
      (Number.parseInt(commentsInput, 10) || 0) +
      (Number.parseInt(sharesInput, 10) || 0) +
      (Number.parseInt(savesInput, 10) || 0);
    return engagements / views;
  }, [viewsInput, likesInput, commentsInput, sharesInput, savesInput]);

  async function refreshActivityFromServer() {
    try {
      const response = await fetch("/api/v1/activity?limit=100&days=14", {
        cache: "no-store",
      });
      if (!response.ok) return;
      const body = (await response.json().catch(() => null)) as {
        posts?: Array<{
          id: string;
          title: string;
          platform: SmmPlatform;
          status: string;
          scheduledFor: string;
          publishedAt: string | null;
          externalPostId: string | null;
          externalPostUrl: string | null;
          hashtags: string[];
          campaign: { id: string; name: string; utmCampaign: string } | null;
          snapshotCount: number;
          latestSnapshot: ActivitySnapshotItem | null;
        }>;
        aiQuota?: WorkspaceAiQuotaStatus;
      } | null;

      if (body?.posts) {
        // Preserve category metadata from existing rows when refreshing
        const categoryByCampaignId = new Map<
          string,
          { categoryId: string | null; categoryName: string | null }
        >();
        for (const existing of posts) {
          if (existing.campaign) {
            categoryByCampaignId.set(existing.campaign.id, {
              categoryId: existing.campaign.categoryId,
              categoryName: existing.campaign.categoryName,
            });
          }
        }

        const nextPosts: ActivityPostRow[] = body.posts.map((p) => {
          const catMeta = p.campaign
            ? categoryByCampaignId.get(p.campaign.id)
            : undefined;
          return {
            ...p,
            campaign: p.campaign
              ? {
                  ...p.campaign,
                  categoryId: catMeta?.categoryId ?? null,
                  categoryName: catMeta?.categoryName ?? null,
                }
              : null,
          };
        });
        setPosts(nextPosts);

        // Refresh today's point in the 14-day chart from updated latest snapshots
        const todayIso = new Date().toISOString().slice(0, 10);
        setDailySeries((prev) =>
          prev.map((point) => {
            if (point.date !== todayIso) return point;
            let yt = 0;
            let tt = 0;
            let ig = 0;
            for (const post of nextPosts) {
              if (!post.latestSnapshot) continue;
              if (post.latestSnapshot.capturedAt.slice(0, 10) !== todayIso) {
                continue;
              }
              if (post.platform === "youtube_shorts") {
                yt += post.latestSnapshot.views;
              } else if (post.platform === "tiktok") {
                tt += post.latestSnapshot.views;
              } else {
                ig += post.latestSnapshot.views;
              }
            }
            return {
              ...point,
              youtube_shorts: Math.max(point.youtube_shorts, yt),
              tiktok: Math.max(point.tiktok, tt),
              instagram_reels: Math.max(point.instagram_reels, ig),
            };
          })
        );
      }

      if (body?.aiQuota) {
        setAiQuota(body.aiQuota);
      }
    } catch {
      // keep optimistic local state
    }
  }

  function populateMetricsFormForPost(postId: string) {
    const targetPost = posts.find((p) => p.id === postId);
    const snap = targetPost?.latestSnapshot ?? null;
    setMetricsPostId(postId);
    setViewsInput(snap ? String(snap.views) : "");
    setLikesInput(snap ? String(snap.likes) : "");
    setCommentsInput(snap ? String(snap.comments) : "");
    setSharesInput(snap ? String(snap.shares) : "");
    setSavesInput(snap ? String(snap.saves) : "");
    setWatchSecInput(
      snap?.avgWatchSec != null ? String(snap.avgWatchSec) : ""
    );
    setNotesInput("");
    setMetricsError(null);
  }

  function openLogMetrics(preselectedPostId?: string) {
    const targetId = preselectedPostId || posts[0]?.id || "";
    populateMetricsFormForPost(targetId);
    setMetricsOpen(true);
  }

  async function handleSaveMetrics(event: React.FormEvent) {
    event.preventDefault();
    if (!canEdit || !metricsPostId) return;

    setSavingMetrics(true);
    setMetricsError(null);

    const payload: Record<string, unknown> = {
      scheduledPostId: metricsPostId,
      views: Math.max(0, Number.parseInt(viewsInput, 10) || 0),
      likes: Math.max(0, Number.parseInt(likesInput, 10) || 0),
      comments: Math.max(0, Number.parseInt(commentsInput, 10) || 0),
      shares: Math.max(0, Number.parseInt(sharesInput, 10) || 0),
      saves: Math.max(0, Number.parseInt(savesInput, 10) || 0),
      notes: notesInput.trim(),
      source: "manual",
    };

    const parsedWatch = Number.parseFloat(watchSecInput);
    if (watchSecInput.trim() && Number.isFinite(parsedWatch) && parsedWatch >= 0) {
      payload.avgWatchSec = parsedWatch;
    }

    try {
      const response = await fetch("/api/v1/activity/snapshots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const body = (await response.json().catch(() => null)) as
        | ({ snapshot?: ActivitySnapshotItem & { scheduledPostId: string } } & ApiProblemBody)
        | null;

      if (!response.ok || !body?.snapshot) {
        setMetricsError(
          readProblemMessage(body, "Unable to save metrics snapshot right now.")
        );
        return;
      }

      const snap = body.snapshot;
      setPosts((prev) =>
        prev.map((post) =>
          post.id === snap.scheduledPostId
            ? {
                ...post,
                snapshotCount: post.snapshotCount + 1,
                latestSnapshot: {
                  id: snap.id,
                  source: snap.source,
                  views: snap.views,
                  likes: snap.likes,
                  comments: snap.comments,
                  shares: snap.shares,
                  saves: snap.saves,
                  avgWatchSec: snap.avgWatchSec,
                  engagementRate: snap.engagementRate,
                  notes: snap.notes,
                  capturedAt: snap.capturedAt,
                },
              }
            : post
        )
      );

      setMetricsOpen(false);
      setBannerError(null);
      setBannerMessage("Metrics snapshot logged.");
      void refreshActivityFromServer();
    } catch {
      setMetricsError("Network error while logging metrics snapshot.");
    } finally {
      setSavingMetrics(false);
    }
  }

  async function handleImportCsv(event: React.FormEvent) {
    event.preventDefault();
    if (!canEdit) return;

    setImportingCsv(true);
    setCsvError(null);
    setCsvResult(null);

    try {
      let response: Response;
      if (csvFile) {
        const formData = new FormData();
        formData.append("file", csvFile);
        response = await fetch("/api/v1/activity/import-csv", {
          method: "POST",
          body: formData,
        });
      } else {
        response = await fetch("/api/v1/activity/import-csv", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ csvText }),
        });
      }

      const body = (await response.json().catch(() => null)) as
        | ({
            importedCount?: number;
            errors?: CsvRowError[];
          } & ApiProblemBody)
        | null;

      if (!response.ok || typeof body?.importedCount !== "number") {
        setCsvError(
          readProblemMessage(body, "Unable to import CSV metrics right now.")
        );
        return;
      }

      setCsvResult({
        importedCount: body.importedCount,
        errors: body.errors ?? [],
      });

      if (body.importedCount > 0) {
        await refreshActivityFromServer();
      }
    } catch {
      setCsvError("Network error while importing CSV.");
    } finally {
      setImportingCsv(false);
    }
  }

  async function handleSyncYouTube() {
    if (!canEdit) return;
    setSyncingYoutube(true);
    setBannerError(null);
    setBannerMessage(null);

    try {
      const response = await fetch("/api/v1/activity/sync-youtube", {
        method: "POST",
      });
      const body = (await response.json().catch(() => null)) as
        | ({
            syncedCount?: number;
            postsChecked?: number;
            warning?: string;
          } & ApiProblemBody)
        | null;

      if (!response.ok) {
        setBannerError(
          readProblemMessage(body, "Unable to sync YouTube stats right now.")
        );
        return;
      }

      if (body?.warning) {
        setBannerMessage(body.warning);
      } else {
        setBannerMessage(
          `Synced ${body?.syncedCount ?? 0} YouTube Shorts video(s) out of ${body?.postsChecked ?? 0} checked.`
        );
      }
      await refreshActivityFromServer();
    } catch {
      setBannerError("Network error while syncing YouTube statistics.");
    } finally {
      setSyncingYoutube(false);
    }
  }

  async function handleSyncConnectedPlatforms() {
    if (!canEdit) return;
    setSyncingConnected(true);
    setBannerError(null);
    setBannerMessage(null);

    try {
      const response = await fetch("/api/v1/activity/sync-connected", {
        method: "POST",
      });
      const body = (await response.json().catch(() => null)) as
        | ({
            totalSnapshotsCreated?: number;
            platforms?: Array<{
              platform: SmmPlatform;
              connected: boolean;
              postsSynced: number;
              snapshotsCreated: number;
              warning?: string;
            }>;
          } & ApiProblemBody)
        | null;

      if (!response.ok) {
        setBannerError(
          readProblemMessage(
            body,
            "Unable to sync analytics from connected platforms right now."
          )
        );
        return;
      }

      if (body?.platforms) {
        setConnectedSyncSummary(body.platforms);
      }

      const connectedCount =
        body?.platforms?.filter((p) => p.connected).length ?? 0;
      const created = body?.totalSnapshotsCreated ?? 0;
      setBannerMessage(
        connectedCount === 0
          ? "No social accounts are connected yet. Connect YouTube, Instagram, or TikTok in Settings to sync automatically."
          : `Synced ${created} new metric snapshot(s) across ${connectedCount} connected platform(s).`
      );
      await refreshActivityFromServer();
    } catch {
      setBannerError("Network error while syncing connected platforms.");
    } finally {
      setSyncingConnected(false);
    }
  }

  async function handleGenerateRetrospective() {
    if (!canEdit) return;
    setLoadingRetro(true);
    setRetroError(null);

    try {
      const response = await fetch("/api/v1/activity/retrospective", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ days: 14 }),
      });

      const body = (await response.json().catch(() => null)) as
        | (WeeklyRetrospectiveResult & {
            aiQuota?: WorkspaceAiQuotaStatus;
          } & ApiProblemBody)
        | null;

      if (!response.ok || !body?.retrospective) {
        setRetroError(
          readProblemMessage(
            body,
            "Unable to generate the AI weekly retrospective right now."
          )
        );
        return;
      }

      setRetrospective(body);
      if (body.aiQuota) {
        setAiQuota(body.aiQuota);
      }
    } catch {
      setRetroError("Network error while generating AI retrospective.");
    } finally {
      setLoadingRetro(false);
    }
  }

  // SVG Chart geometry (14-day multi-platform views)
  const chartWidth = 680;
  const chartHeight = 230;
  const padLeft = 56;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 36;
  const plotW = chartWidth - padLeft - padRight;
  const plotH = chartHeight - padTop - padBottom;

  const maxDailyViews = useMemo(() => {
    let maxVal = 0;
    for (const pt of dailySeries) {
      maxVal = Math.max(
        maxVal,
        pt.youtube_shorts,
        pt.tiktok,
        pt.instagram_reels
      );
    }
    return Math.max(maxVal, 100);
  }, [dailySeries]);

  const seriesPaths = useMemo(() => {
    const count = Math.max(dailySeries.length - 1, 1);
    const makePoints = (platform: SmmPlatform) =>
      dailySeries.map((pt, idx) => ({
        x: padLeft + (idx / count) * plotW,
        y: padTop + plotH - (pt[platform] / maxDailyViews) * plotH,
        value: pt[platform],
        date: pt.date,
      }));

    return {
      youtube_shorts: makePoints("youtube_shorts"),
      tiktok: makePoints("tiktok"),
      instagram_reels: makePoints("instagram_reels"),
    };
  }, [dailySeries, maxDailyViews, plotH, plotW]);

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => ({
    value: Math.round(maxDailyViews * ratio),
    y: padTop + plotH - ratio * plotH,
  }));

  const xLabelIndices = [0, 4, 9, Math.max(dailySeries.length - 1, 0)];

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--ink)]">
            Post activity & analytics
          </h1>
          <p className="mt-1 text-sm text-[var(--ink-secondary)]">
            Track short-form video performance across YouTube Shorts, TikTok, and Instagram Reels for {workspace.name}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!canEdit ? (
            <span className="rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)]">
              Read-only viewer mode
            </span>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void handleSyncConnectedPlatforms()}
                disabled={syncingConnected}
                title={
                  connectedPlatforms.length > 0
                    ? `Pull latest metrics from ${connectedPlatforms.length} connected platform(s)`
                    : "Pull live metrics from connected YouTube, Instagram, and TikTok accounts"
                }
                className="btn-secondary text-xs"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${syncingConnected ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
                {syncingConnected
                  ? "Syncing platforms..."
                  : "Sync connected platforms"}
              </button>

              <button
                type="button"
                onClick={() => void handleSyncYouTube()}
                disabled={syncingYoutube}
                title={
                  youtubeSyncConfigured
                    ? "Fetch latest views, likes, and comments from YouTube Data API"
                    : "Runs safe check (configure YOUTUBE_API_KEY for live YouTube sync)"
                }
                className="btn-secondary text-xs"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${syncingYoutube ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
                {syncingYoutube ? "Syncing..." : "Sync YouTube stats"}
              </button>

              <button
                type="button"
                onClick={() => {
                  setCsvFile(null);
                  setCsvText("");
                  setCsvError(null);
                  setCsvResult(null);
                  setCsvOpen(true);
                }}
                className="btn-secondary text-xs"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
                Import CSV
              </button>

              <button
                type="button"
                onClick={() => openLogMetrics()}
                className="btn-primary text-xs"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Log metrics
              </button>
            </>
          )}
        </div>
      </div>

      {bannerError && (
        <div
          role="alert"
          className="rounded-lg border border-[#e7b4b4] bg-[#fdf2f2] px-4 py-3 text-sm text-[#9b1c1c]"
        >
          {bannerError}
        </div>
      )}

      {bannerMessage && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-3 text-sm text-[var(--accent)]"
        >
          <span>{bannerMessage}</span>
          <button
            type="button"
            onClick={() => setBannerMessage(null)}
            aria-label="Dismiss notice"
            className="text-xs underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {connectedSyncSummary && (
        <div
          aria-label="Connected platform sync results"
          className="flex flex-wrap items-center gap-2"
        >
          {connectedSyncSummary.map((item) => (
            <span
              key={item.platform}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${
                item.warning
                  ? "border-[#f2dca8] bg-[#fdf4e3] text-[#8a5208]"
                  : item.connected
                    ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]"
              }`}
            >
              {PLATFORM_META[item.platform].label}:{" "}
              {item.connected
                ? `${item.snapshotsCreated} synced`
                : item.warning
                  ? "Reconnect required"
                  : "Not connected"}
            </span>
          ))}
        </div>
      )}

      {/* 4 KPI Cards */}
      <section
        aria-label="Key performance indicators"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        <div className="card-surface rounded-xl p-5">
          <p className="text-xs font-medium text-[var(--ink-secondary)]">
            Total views
          </p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-[var(--ink)]">
            {formatNumber(computedMetrics.kpis.totalViews)}
          </p>
          <p className="mt-1 text-xs text-[var(--ink-muted)]">
            Latest snapshot per tracked video
          </p>
        </div>

        <div className="card-surface rounded-xl p-5">
          <p className="text-xs font-medium text-[var(--ink-secondary)]">
            Avg engagement rate
          </p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-[var(--accent)]">
            {formatPercent(computedMetrics.kpis.avgEngagementRate)}
          </p>
          <p className="mt-1 text-xs text-[var(--ink-muted)]">
            (Likes + comments + shares + saves) / views
          </p>
        </div>

        <div className="card-surface rounded-xl p-5">
          <p className="text-xs font-medium text-[var(--ink-secondary)]">
            Videos published
          </p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-[var(--ink)]">
            {computedMetrics.kpis.publishedPostCount}
          </p>
          <p className="mt-1 text-xs text-[var(--ink-muted)]">
            {computedMetrics.kpis.trackedPostCount} with recorded metrics
          </p>
        </div>

        <div className="card-surface rounded-xl p-5">
          <p className="text-xs font-medium text-[var(--ink-secondary)]">
            Top category
          </p>
          <p className="mt-2 truncate text-xl font-semibold text-[var(--ink)]">
            {computedMetrics.kpis.topCategoryName ??
              (computedMetrics.topPlatform
                ? PLATFORM_META[computedMetrics.topPlatform.platform].label
                : "No data yet")}
          </p>
          <p className="mt-1 text-xs tabular-nums text-[var(--ink-muted)]">
            {computedMetrics.kpis.topCategoryName
              ? `${formatNumber(computedMetrics.kpis.topCategoryViews)} views`
              : computedMetrics.topPlatform
                ? `${formatNumber(computedMetrics.topPlatform.views)} views on leading platform`
                : "Publish a video to track"}
          </p>
        </div>
      </section>

      {/* Chart + AI Weekly Retrospective Grid */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* 14-Day Multi-Platform Views Chart */}
        <section
          aria-label="14-day multi-platform views chart"
          className="card-surface rounded-xl p-5 lg:col-span-7"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--border)]">
            <div>
              <h2 className="text-sm font-semibold text-[var(--ink)]">
                14-day views by platform
              </h2>
              <p className="text-xs text-[var(--ink-secondary)]">
                Daily deduplicated views comparing YouTube Shorts, TikTok, and Instagram Reels.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              {(
                ["youtube_shorts", "tiktok", "instagram_reels"] as SmmPlatform[]
              ).map((plat) => {
                const meta = PLATFORM_META[plat];
                const breakdown = computedMetrics.platformBreakdown.find(
                  (b) => b.platform === plat
                );
                return (
                  <span
                    key={plat}
                    className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]"
                  >
                    <span
                      aria-hidden="true"
                      className="h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: meta.color }}
                    />
                    <span>{meta.shortLabel}</span>
                    <span className="font-mono tabular-nums text-[var(--ink)]">
                      {formatNumber(breakdown?.views ?? 0)}
                    </span>
                  </span>
                );
              })}
            </div>
          </div>

          <div className="mt-4 w-full overflow-x-auto">
            <svg
              role="img"
              aria-label="14-day views by platform comparing YouTube Shorts, TikTok, and Instagram Reels"
              viewBox={`0 0 ${chartWidth} ${chartHeight}`}
              className="h-auto w-full min-w-[460px]"
            >
              {/* Horizontal grid lines + Y axis labels (>= 12px) */}
              {yTicks.map((tick, idx) => (
                <g key={idx}>
                  <line
                    x1={padLeft}
                    y1={tick.y}
                    x2={chartWidth - padRight}
                    y2={tick.y}
                    stroke="#e4e1d9"
                    strokeWidth="1"
                    strokeDasharray={idx === 0 ? undefined : "3 3"}
                  />
                  <text
                    x={padLeft - 8}
                    y={tick.y + 4}
                    textAnchor="end"
                    fontSize="12"
                    fill="#585f5b"
                  >
                    {tick.value >= 1000
                      ? `${(tick.value / 1000).toFixed(1)}k`
                      : String(tick.value)}
                  </text>
                </g>
              ))}

              {/* X axis labels (>= 12px) */}
              {xLabelIndices.map((idx) => {
                const pt = dailySeries[idx];
                if (!pt) return null;
                const x =
                  padLeft +
                  (idx / Math.max(dailySeries.length - 1, 1)) * plotW;
                return (
                  <text
                    key={pt.date}
                    x={x}
                    y={chartHeight - 10}
                    textAnchor={
                      idx === 0
                        ? "start"
                        : idx === dailySeries.length - 1
                          ? "end"
                          : "middle"
                    }
                    fontSize="12"
                    fill="#585f5b"
                  >
                    {formatShortDay(pt.date)}
                  </text>
                );
              })}

              {/* Multi-platform series polylines & points */}
              {(
                ["youtube_shorts", "tiktok", "instagram_reels"] as SmmPlatform[]
              ).map((platform) => {
                const pts = seriesPaths[platform];
                const color = PLATFORM_META[platform].color;
                return (
                  <g key={platform}>
                    <path
                      d={buildPolylinePath(pts)}
                      fill="none"
                      stroke={color}
                      strokeWidth="2.25"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                    {pts.map((pt) =>
                      pt.value > 0 ? (
                        <circle
                          key={`${platform}-${pt.date}`}
                          cx={pt.x}
                          cy={pt.y}
                          r="3.5"
                          fill="#ffffff"
                          stroke={color}
                          strokeWidth="2"
                        >
                          <title>
                            {`${PLATFORM_META[platform].label} on ${formatShortDay(pt.date)}: ${formatNumber(pt.value)} views`}
                          </title>
                        </circle>
                      ) : null
                    )}
                  </g>
                );
              })}
            </svg>
          </div>
        </section>

        {/* AI Weekly Retrospective Panel */}
        <section
          role="region"
          aria-label="AI weekly retrospective"
          className="card-surface flex flex-col rounded-xl p-5 lg:col-span-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-[var(--border)]">
            <div>
              <div className="flex items-center gap-1.5">
                <Sparkles
                  className="h-4 w-4 text-[var(--accent)]"
                  aria-hidden="true"
                />
                <h2 className="text-sm font-semibold text-[var(--ink)]">
                  AI weekly retrospective
                </h2>
              </div>
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                Top 3 hook & hashtag takeaways plus next week&apos;s publishing focus.
              </p>
            </div>

            {canEdit && (
              <button
                type="button"
                disabled={loadingRetro}
                onClick={() => void handleGenerateRetrospective()}
                className="btn-primary py-1.5 text-xs"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                {loadingRetro ? "Analyzing..." : "Generate fresh digest"}
              </button>
            )}
          </div>

          <div className="mt-4 flex-1 space-y-4">
            {retroError && (
              <div
                role="alert"
                className="rounded-lg border border-[#e7b4b4] bg-[#fdf2f2] px-3 py-2 text-xs text-[#9b1c1c]"
              >
                {retroError}
              </div>
            )}

            {!retrospective ? (
              <div className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--canvas)] px-4 py-8 text-center">
                <BarChart3
                  className="mx-auto h-7 w-7 text-[var(--ink-muted)]"
                  aria-hidden="true"
                />
                <p className="mt-2 text-sm font-medium text-[var(--ink)]">
                  No digest generated yet this session
                </p>
                <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                  Click &ldquo;Generate fresh digest&rdquo; to synthesize your top-performing hooks, hashtags, and platform mix ({aiQuota.used}/{aiQuota.limit} monthly AI calls used · {initialAiProvider.configured ? initialAiProvider.model : "fallback ready"}).
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                <p className="text-sm leading-relaxed text-[var(--ink)]">
                  {retrospective.retrospective.summary}
                </p>

                <div>
                  <h3 className="text-xs font-semibold text-[var(--ink-secondary)]">
                    Top 3 takeaways
                  </h3>
                  <ol className="mt-2 space-y-2.5">
                    {retrospective.retrospective.takeaways.map((item, idx) => (
                      <li
                        key={idx}
                        className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-3 text-xs"
                      >
                        <p className="font-semibold text-[var(--ink)]">
                          {idx + 1}. {item.title}
                        </p>
                        <p className="mt-1 text-[var(--ink-secondary)]">
                          {item.insight}
                        </p>
                        <p className="mt-1 font-medium text-[var(--accent)]">
                          Next action: {item.action}
                        </p>
                      </li>
                    ))}
                  </ol>
                </div>

                <div className="rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] p-3.5 text-xs">
                  <h3 className="font-semibold text-[var(--accent)]">
                    Next week&apos;s focus
                  </h3>
                  <p className="mt-1 text-[var(--ink)]">
                    <strong>Primary platform:</strong>{" "}
                    {retrospective.retrospective.nextWeekFocus.primaryPlatform}
                  </p>
                  <p className="mt-1 text-[var(--ink-secondary)]">
                    <strong>Hook angle:</strong>{" "}
                    {
                      retrospective.retrospective.nextWeekFocus
                        .recommendedHookAngle
                    }
                  </p>
                  <p className="mt-1 text-[var(--ink-secondary)]">
                    <strong>Cadence:</strong>{" "}
                    {retrospective.retrospective.nextWeekFocus.cadenceGoal}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {retrospective.retrospective.nextWeekFocus.priorityHashtags.map(
                      (tag) => (
                        <span
                          key={tag}
                          className="rounded-full border border-[var(--accent-border)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--accent)]"
                        >
                          #{tag.replace(/^#+/, "")}
                        </span>
                      )
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Published & Tracked Videos Table */}
      <section
        aria-label="Published videos performance table"
        className="card-surface overflow-hidden rounded-xl"
      >
        <div className="flex flex-col gap-3 border-b border-[var(--border)] p-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[var(--ink)]">
              Video performance log ({filteredPosts.length})
            </h2>
            <p className="text-xs text-[var(--ink-secondary)]">
              Filter by platform, campaign, or category and log snapshots directly.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]"
                aria-hidden="true"
              />
              <label htmlFor="activity-search" className="sr-only">
                Search videos
              </label>
              <input
                id="activity-search"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search title or hashtag..."
                className="input-field w-44 pl-8 py-1.5 text-xs"
              />
            </div>

            <div>
              <label htmlFor="activity-platform-filter" className="sr-only">
                Filter by platform
              </label>
              <select
                id="activity-platform-filter"
                value={platformFilter}
                onChange={(e) => setPlatformFilter(e.target.value)}
                className="input-field w-auto py-1.5 text-xs"
              >
                <option value="all">All platforms</option>
                <option value="youtube_shorts">YouTube Shorts</option>
                <option value="tiktok">TikTok</option>
                <option value="instagram_reels">Instagram Reels</option>
              </select>
            </div>

            <div>
              <label htmlFor="activity-campaign-filter" className="sr-only">
                Filter by campaign
              </label>
              <select
                id="activity-campaign-filter"
                value={campaignFilter}
                onChange={(e) => setCampaignFilter(e.target.value)}
                className="input-field w-auto max-w-[180px] py-1.5 text-xs"
              >
                <option value="all">All campaigns</option>
                {initialCampaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="activity-category-filter" className="sr-only">
                Filter by category
              </label>
              <select
                id="activity-category-filter"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="input-field w-auto py-1.5 text-xs"
              >
                <option value="all">All categories</option>
                {initialCategories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] bg-[var(--canvas)] text-xs font-medium text-[var(--ink-secondary)]">
                <th className="px-4 py-3">Video</th>
                <th className="px-3 py-3">Platform</th>
                <th className="px-3 py-3">Campaign</th>
                <th className="px-3 py-3">Status</th>
                <th className="px-3 py-3 text-right">Views</th>
                <th className="px-3 py-3 text-right">Reach</th>
                <th className="px-3 py-3 text-right">Likes</th>
                <th className="px-3 py-3 text-right">Comments</th>
                <th className="px-3 py-3 text-right">Shares</th>
                <th className="px-3 py-3 text-right">Engagement</th>
                {canEdit && <th className="px-4 py-3 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)] bg-[var(--surface)]">
              {filteredPosts.length === 0 ? (
                <tr>
                  <td
                    colSpan={canEdit ? 11 : 10}
                    className="px-4 py-10 text-center text-sm text-[var(--ink-muted)]"
                  >
                    No videos match your current filters.
                  </td>
                </tr>
              ) : (
                filteredPosts.map((post) => {
                  const snap = post.latestSnapshot;
                  return (
                    <tr
                      key={post.id}
                      className="hover:bg-[var(--canvas)]/70 transition-colors"
                    >
                      <td className="px-4 py-3 max-w-[260px]">
                        <p className="truncate font-medium text-[var(--ink)]">
                          {post.title}
                        </p>
                        {isSafeHttpUrl(post.externalPostUrl) && (
                          <a
                            href={post.externalPostUrl!}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-0.5 inline-flex items-center gap-1 text-xs text-[var(--accent)] hover:underline"
                          >
                            View live post
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        )}
                      </td>
                      <td className="px-3 py-3 text-xs text-[var(--ink-secondary)]">
                        {PLATFORM_META[post.platform].label}
                      </td>
                      <td className="px-3 py-3 text-xs text-[var(--ink-secondary)]">
                        {post.campaign ? (
                          <div>
                            <p className="font-medium text-[var(--ink)]">
                              {post.campaign.name}
                            </p>
                            {post.campaign.categoryName && (
                              <p className="text-[11px] text-[var(--ink-muted)]">
                                {post.campaign.categoryName}
                              </p>
                            )}
                          </div>
                        ) : (
                          <span className="text-[var(--ink-muted)]">—</span>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${
                            post.status === "published"
                              ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]"
                              : "border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]"
                          }`}
                        >
                          {post.status === "published"
                            ? "Published"
                            : post.status.charAt(0).toUpperCase() +
                              post.status.slice(1)}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-xs tabular-nums text-[var(--ink)]">
                        {snap ? formatNumber(snap.views) : "—"}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-xs tabular-nums text-[var(--ink-secondary)]">
                        {snap && typeof snap.reach === "number"
                          ? formatNumber(snap.reach)
                          : "—"}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-xs tabular-nums text-[var(--ink-secondary)]">
                        {snap ? formatNumber(snap.likes) : "—"}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-xs tabular-nums text-[var(--ink-secondary)]">
                        {snap ? formatNumber(snap.comments) : "—"}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-xs tabular-nums text-[var(--ink-secondary)]">
                        {snap ? formatNumber(snap.shares) : "—"}
                      </td>
                      <td className="px-3 py-3 text-right font-mono text-xs font-semibold tabular-nums text-[var(--accent)]">
                        {snap ? formatPercent(snap.engagementRate) : "—"}
                      </td>
                      {canEdit && (
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            aria-label={`Log metrics for ${post.title}`}
                            onClick={() => openLogMetrics(post.id)}
                            className="btn-secondary py-1 px-2.5 text-xs"
                          >
                            Log metrics
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Log Metrics Snapshot Drawer */}
      {metricsOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#171918]/40 backdrop-blur-[1px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMetricsOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="log-metrics-drawer-title"
            className="flex h-full w-full max-w-md flex-col bg-[var(--surface)] shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] px-6 py-4">
              <div>
                <h2
                  id="log-metrics-drawer-title"
                  className="text-lg font-semibold text-[var(--ink)]"
                >
                  Log metrics snapshot
                </h2>
                <p className="text-xs text-[var(--ink-secondary)]">
                  Record latest performance metrics for a published or scheduled video.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMetricsOpen(false)}
                aria-label="Close drawer"
                className="rounded-lg p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <form
              onSubmit={handleSaveMetrics}
              className="flex flex-1 flex-col overflow-y-auto px-6 py-5"
            >
              <div className="space-y-4">
                {metricsError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-[#e7b4b4] bg-[#fdf2f2] px-3.5 py-2.5 text-sm text-[#9b1c1c]"
                  >
                    {metricsError}
                  </div>
                )}

                <div>
                  <label
                    htmlFor="metrics-post-select"
                    className="block text-sm font-medium text-[var(--ink)]"
                  >
                    Video post
                  </label>
                  <select
                    id="metrics-post-select"
                    required
                    value={metricsPostId}
                    onChange={(e) => populateMetricsFormForPost(e.target.value)}
                    className="input-field mt-1.5"
                  >
                    {posts.map((post) => (
                      <option key={post.id} value={post.id}>
                        {`${post.title} (${PLATFORM_META[post.platform].label})`}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-3.5">
                  <div>
                    <label
                      htmlFor="metrics-views-input"
                      className="block text-sm font-medium text-[var(--ink)]"
                    >
                      Views
                    </label>
                    <input
                      id="metrics-views-input"
                      type="number"
                      min={0}
                      required
                      value={viewsInput}
                      onChange={(e) => setViewsInput(e.target.value)}
                      className="input-field mt-1 tabular-nums"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="metrics-likes-input"
                      className="block text-sm font-medium text-[var(--ink)]"
                    >
                      Likes
                    </label>
                    <input
                      id="metrics-likes-input"
                      type="number"
                      min={0}
                      value={likesInput}
                      onChange={(e) => setLikesInput(e.target.value)}
                      className="input-field mt-1 tabular-nums"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="metrics-comments-input"
                      className="block text-sm font-medium text-[var(--ink)]"
                    >
                      Comments
                    </label>
                    <input
                      id="metrics-comments-input"
                      type="number"
                      min={0}
                      value={commentsInput}
                      onChange={(e) => setCommentsInput(e.target.value)}
                      className="input-field mt-1 tabular-nums"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="metrics-shares-input"
                      className="block text-sm font-medium text-[var(--ink)]"
                    >
                      Shares
                    </label>
                    <input
                      id="metrics-shares-input"
                      type="number"
                      min={0}
                      value={sharesInput}
                      onChange={(e) => setSharesInput(e.target.value)}
                      className="input-field mt-1 tabular-nums"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="metrics-saves-input"
                      className="block text-sm font-medium text-[var(--ink)]"
                    >
                      Saves
                    </label>
                    <input
                      id="metrics-saves-input"
                      type="number"
                      min={0}
                      value={savesInput}
                      onChange={(e) => setSavesInput(e.target.value)}
                      className="input-field mt-1 tabular-nums"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="metrics-watch-input"
                      className="block text-sm font-medium text-[var(--ink)]"
                    >
                      Avg watch (sec)
                    </label>
                    <input
                      id="metrics-watch-input"
                      type="number"
                      min={0}
                      step="0.1"
                      value={watchSecInput}
                      onChange={(e) => setWatchSecInput(e.target.value)}
                      placeholder="32.5"
                      className="input-field mt-1 tabular-nums"
                    />
                  </div>
                </div>

                <div className="rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3.5 py-2.5 text-xs text-[var(--accent)]">
                  Computed engagement rate:{" "}
                  <strong className="font-mono">
                    {formatPercent(liveMetricsPreviewRate)}
                  </strong>
                </div>

                <div>
                  <label
                    htmlFor="metrics-notes-input"
                    className="block text-sm font-medium text-[var(--ink)]"
                  >
                    Notes (optional)
                  </label>
                  <textarea
                    id="metrics-notes-input"
                    rows={2}
                    maxLength={500}
                    value={notesInput}
                    onChange={(e) => setNotesInput(e.target.value)}
                    placeholder="e.g., 24h post-publish check"
                    className="input-field mt-1"
                  />
                </div>
              </div>

              <div className="mt-6 flex items-center justify-end gap-2.5 border-t border-[var(--border)] pt-4">
                <button
                  type="button"
                  onClick={() => setMetricsOpen(false)}
                  className="btn-secondary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingMetrics || !metricsPostId}
                  className="btn-primary"
                >
                  {savingMetrics ? "Saving..." : "Save metrics snapshot"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Import Metrics CSV Modal */}
      {csvOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#171918]/40 p-4 backdrop-blur-[1px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setCsvOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="import-csv-dialog-title"
            className="w-full max-w-lg rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] px-6 py-4">
              <div>
                <h2
                  id="import-csv-dialog-title"
                  className="text-lg font-semibold text-[var(--ink)]"
                >
                  Import metrics CSV
                </h2>
                <p className="text-xs text-[var(--ink-secondary)]">
                  Bulk-import performance snapshots matched by external post URL or scheduled post ID.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCsvOpen(false)}
                aria-label="Close dialog"
                className="rounded-lg p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleImportCsv} className="space-y-4 px-6 py-5">
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--canvas)] px-3.5 py-2.5 text-xs">
                <span className="text-[var(--ink-secondary)]">
                  Need the exact column headers?
                </span>
                <a
                  href="/api/v1/activity/csv-template"
                  download="smm-metrics-template.csv"
                  className="inline-flex items-center gap-1.5 font-medium text-[var(--accent)] hover:underline"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Download SMM CSV template
                </a>
              </div>

              {csvError && (
                <div
                  role="alert"
                  className="rounded-lg border border-[#e7b4b4] bg-[#fdf2f2] px-3.5 py-2.5 text-sm text-[#9b1c1c]"
                >
                  {csvError}
                </div>
              )}

              {csvResult && (
                <div
                  role="status"
                  className="space-y-2 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] p-3.5 text-xs"
                >
                  <p className="flex items-center gap-1.5 font-semibold text-[var(--accent)]">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    Imported {csvResult.importedCount} snapshot
                    {csvResult.importedCount === 1 ? "" : "s"}
                  </p>
                  {csvResult.errors.length > 0 && (
                    <ul className="space-y-1 text-[#9a5b09]">
                      {csvResult.errors.map((err, idx) => (
                        <li key={idx} className="flex items-start gap-1">
                          <AlertTriangle
                            className="mt-0.5 h-3.5 w-3.5 shrink-0"
                            aria-hidden="true"
                          />
                          <span>
                            Row {err.rowNumber}: {err.reason}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <div>
                <label
                  htmlFor="csv-file-upload"
                  className="block text-sm font-medium text-[var(--ink)]"
                >
                  Upload CSV file
                </label>
                <input
                  id="csv-file-upload"
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => setCsvFile(e.target.files?.[0] ?? null)}
                  className="input-field mt-1.5 text-xs"
                />
              </div>

              <div>
                <label
                  htmlFor="csv-paste-text"
                  className="block text-sm font-medium text-[var(--ink)]"
                >
                  Or paste CSV content
                </label>
                <textarea
                  id="csv-paste-text"
                  rows={4}
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  placeholder="external_post_url,scheduled_post_id,views,likes,comments,shares,saves,avg_watch_sec,captured_at,notes"
                  className="input-field mt-1.5 font-mono text-xs"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 border-t border-[var(--border)] pt-4">
                <button
                  type="button"
                  onClick={() => setCsvOpen(false)}
                  className="btn-secondary"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={importingCsv || (!csvFile && !csvText.trim())}
                  className="btn-primary"
                >
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  {importingCsv ? "Importing..." : "Import metrics CSV"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
