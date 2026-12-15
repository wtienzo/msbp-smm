"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Box,
  Check,
  Copy,
  ExternalLink,
  Flame,
  Hash,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Table2,
  X,
} from "lucide-react";
import type { SmmRole } from "@/lib/smm/auth";
import type { HashtagGraphEdge, HashtagGraphNode } from "@/lib/smm/hashtag-graph";
import type { TrendRefreshSummary } from "@/lib/smm/trend-sources";
import { HashtagSphereCanvas } from "./HashtagSphereCanvas";

export interface TrendCategoryItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  keywords: string[];
  youtubeCategoryId: string | null;
  subreddits: string[];
  isActive: boolean;
  signalCount: number;
  hashtagCount: number;
}

export interface TrendSignalItem {
  id: string;
  categoryId: string | null;
  category: { id: string; slug: string; name: string } | null;
  scope: string;
  source: string;
  externalId: string;
  title: string;
  summary: string;
  sourceUrl: string;
  regionCode: string;
  velocityScore: number;
  relevanceScore: number;
  tags: string[];
  status: string;
  observedAt: string;
  createdAt: string;
}

export interface TrackedHashtagItem {
  id: string;
  categoryId: string | null;
  category: { id: string; slug: string; name: string } | null;
  tag: string;
  origin: string;
  platforms: string[];
  velocityScore: number;
  momentumDeltaPct: number;
  mentionCount7d: number;
  workspaceAvgEngagementRate: number;
  status: string;
  lastCheckedAt: string | null;
  notes: string;
  createdAt: string;
  connectionCount: number;
}

export interface TrendRadarWorkspaceProps {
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
  initialCategories: TrendCategoryItem[];
  initialTrends: TrendSignalItem[];
  initialHashtags: TrackedHashtagItem[];
  initialGraph: {
    nodes: HashtagGraphNode[];
    edges: HashtagGraphEdge[];
  };
  initialLastSyncAt: string | null;
  instagramHashtagStatus?: {
    connected: boolean;
    handle: string;
    used7d: number;
    limit7d: number;
  } | null;
}

type RadarTab = "general" | "category" | "hashtags";
type HashtagViewMode = "sphere" | "table";
type TrendSortMode = "velocity" | "recent";
type HashtagSortMode = "velocity" | "momentum" | "mentions" | "recent";

const SOURCE_LABELS: Record<string, string> = {
  google_trends: "Google Trends",
  google_news: "Google News",
  youtube: "YouTube",
  reddit: "Reddit",
  instagram_api: "Instagram hashtags",
  manual: "Manual",
};

const PLATFORM_OPTIONS = [
  { id: "youtube_shorts", label: "YouTube Shorts" },
  { id: "tiktok", label: "TikTok" },
  { id: "instagram_reels", label: "Instagram Reels" },
] as const;

function formatDeltaPct(delta: number): string {
  if (!Number.isFinite(delta)) return "0.0%";
  if (delta > 0) return `+${delta.toFixed(1)}%`;
  if (delta < 0) return `-${Math.abs(delta).toFixed(1)}%`;
  return "0.0%";
}

function formatEngagementPct(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "0.0%";
  return `${(rate * 100).toFixed(1)}%`;
}

function formatTimestamp(iso: string | null, timezone: string): string {
  if (!iso) return "Not synced yet";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Not synced yet";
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

function pickInitialSelectedNodeId(
  nodes: HashtagGraphNode[],
  edges: HashtagGraphEdge[]
): string | null {
  if (nodes.length === 0) return null;
  const connected = new Set<string>();
  for (const edge of edges) {
    connected.add(edge.source);
    connected.add(edge.target);
  }
  const topConnected = nodes.find((n) => connected.has(n.id));
  return topConnected ? topConnected.id : nodes[0].id;
}

function parseCommaList(raw: string): string[] {
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function TrendRadarWorkspace({
  currentUser,
  workspace,
  initialCategories,
  initialTrends,
  initialHashtags,
  initialGraph,
  initialLastSyncAt,
  instagramHashtagStatus = null,
}: TrendRadarWorkspaceProps) {
  const canMutate =
    currentUser.role === "workspace_admin" || currentUser.role === "marketer";

  const [activeTab, setActiveTab] = useState<RadarTab>("general");
  const [hashtagViewMode, setHashtagViewMode] =
    useState<HashtagViewMode>("sphere");

  // Core data state
  const [categories] = useState<TrendCategoryItem[]>(initialCategories);
  const [trends, setTrends] = useState<TrendSignalItem[]>(initialTrends);
  const [hashtags, setHashtags] =
    useState<TrackedHashtagItem[]>(initialHashtags);
  const [graph, setGraph] = useState<{
    nodes: HashtagGraphNode[];
    edges: HashtagGraphEdge[];
  }>(initialGraph);

  // Filters
  const [generalScopeFilter, setGeneralScopeFilter] = useState<
    "general" | "all" | "hashtag"
  >("general");
  const [trendSourceFilter, setTrendSourceFilter] = useState<string>("all");
  const [trendStatusFilter, setTrendStatusFilter] = useState<
    "active" | "dismissed" | "all"
  >("active");
  const [trendSort, setTrendSort] = useState<TrendSortMode>("velocity");
  const [trendSearch, setTrendSearch] = useState("");
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>("all");

  // Hashtags & sphere state
  const [hashtagCategoryFilter, setHashtagCategoryFilter] =
    useState<string>("all");
  const [hashtagSearch, setHashtagSearch] = useState("");
  const [hashtagSort, setHashtagSort] = useState<HashtagSortMode>("velocity");
  const [selectedTagId, setSelectedTagId] = useState<string | null>(() =>
    pickInitialSelectedNodeId(initialGraph.nodes, initialGraph.edges)
  );
  const [loadingGraph, setLoadingGraph] = useState(false);
  const [copiedBundle, setCopiedBundle] = useState(false);
  const graphAbortRef = useRef<AbortController | null>(null);

  // Feed refresh & feedback
  const [refreshingFeeds, setRefreshingFeeds] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(
    initialLastSyncAt
  );
  const [refreshSummary, setRefreshSummary] =
    useState<TrendRefreshSummary | null>(null);
  const [bannerMessage, setBannerMessage] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);
  const [busyTrendId, setBusyTrendId] = useState<string | null>(null);
  const [busyHashtagId, setBusyHashtagId] = useState<string | null>(null);

  // Capture trend drawer
  const [captureDrawerOpen, setCaptureDrawerOpen] = useState(false);
  const [captureTitle, setCaptureTitle] = useState("");
  const [captureSummary, setCaptureSummary] = useState("");
  const [captureSourceUrl, setCaptureSourceUrl] = useState("");
  const [captureCategoryId, setCaptureCategoryId] = useState("");
  const [captureRegion, setCaptureRegion] = useState("US");
  const [captureVelocity, setCaptureVelocity] = useState("78");
  const [captureTags, setCaptureTags] = useState("");
  const [captureSubmitting, setCaptureSubmitting] = useState(false);
  const [captureError, setCaptureError] = useState<string | null>(null);

  // Watch hashtag drawer
  const [watchDrawerOpen, setWatchDrawerOpen] = useState(false);
  const [watchTag, setWatchTag] = useState("");
  const [watchCategoryId, setWatchCategoryId] = useState("");
  const [watchPlatforms, setWatchPlatforms] = useState<string[]>([
    "youtube_shorts",
    "tiktok",
    "instagram_reels",
  ]);
  const [watchCoOccurring, setWatchCoOccurring] = useState("");
  const [watchNotes, setWatchNotes] = useState("");
  const [watchSubmitting, setWatchSubmitting] = useState(false);
  const [watchError, setWatchError] = useState<string | null>(null);

  // Abort any in-flight category graph request on unmount
  useEffect(() => {
    return () => {
      graphAbortRef.current?.abort();
    };
  }, []);

  // Close open drawers with Escape
  useEffect(() => {
    if (!captureDrawerOpen && !watchDrawerOpen) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setCaptureDrawerOpen(false);
        setWatchDrawerOpen(false);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [captureDrawerOpen, watchDrawerOpen]);

  const reloadTrendsAndHashtags = useCallback(
    async (categoryIdForGraph: string) => {
      const graphUrl =
        categoryIdForGraph && categoryIdForGraph !== "all"
          ? `/api/v1/hashtags/graph?categoryId=${encodeURIComponent(categoryIdForGraph)}`
          : "/api/v1/hashtags/graph";

      const [trendsRes, hashtagsRes, graphRes] = await Promise.all([
        fetch("/api/v1/trends?status=all&limit=100", { cache: "no-store" }),
        fetch("/api/v1/hashtags?limit=100", { cache: "no-store" }),
        fetch(graphUrl, { cache: "no-store" }),
      ]);

      if (trendsRes.ok) {
        const data = (await trendsRes.json()) as {
          trends: TrendSignalItem[];
        };
        setTrends(data.trends);
      }

      if (hashtagsRes.ok) {
        const data = (await hashtagsRes.json()) as {
          hashtags: TrackedHashtagItem[];
        };
        setHashtags(data.hashtags);
      }

      if (graphRes.ok) {
        const data = (await graphRes.json()) as {
          nodes: HashtagGraphNode[];
          edges: HashtagGraphEdge[];
        };
        setGraph({ nodes: data.nodes, edges: data.edges });
        return data;
      }
      return null;
    },
    []
  );

  const handleHashtagCategoryChange = async (nextCategoryId: string) => {
    graphAbortRef.current?.abort();
    const controller = new AbortController();
    graphAbortRef.current = controller;

    setHashtagCategoryFilter(nextCategoryId);
    setLoadingGraph(true);
    try {
      const url =
        nextCategoryId === "all"
          ? "/api/v1/hashtags/graph"
          : `/api/v1/hashtags/graph?categoryId=${encodeURIComponent(nextCategoryId)}`;
      const res = await fetch(url, {
        cache: "no-store",
        signal: controller.signal,
      });

      if (graphAbortRef.current !== controller) return;

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          detail?: string;
        };
        if (graphAbortRef.current !== controller) return;
        setBannerMessage({
          kind: "error",
          text:
            body.detail ??
            "Unable to load the hashtag graph for that category.",
        });
        return;
      }

      const data = (await res.json()) as {
        nodes: HashtagGraphNode[];
        edges: HashtagGraphEdge[];
      };
      if (graphAbortRef.current !== controller) return;

      setGraph({ nodes: data.nodes, edges: data.edges });
      setSelectedTagId((prev) =>
        prev && data.nodes.some((n) => n.id === prev)
          ? prev
          : pickInitialSelectedNodeId(data.nodes, data.edges)
      );
    } catch (error) {
      if (
        controller.signal.aborted ||
        (error instanceof DOMException && error.name === "AbortError")
      ) {
        return;
      }
      if (graphAbortRef.current === controller) {
        setBannerMessage({
          kind: "error",
          text: "Network error while loading the hashtag graph.",
        });
      }
    } finally {
      if (graphAbortRef.current === controller) {
        setLoadingGraph(false);
      }
    }
  };

  const handleRefreshFeeds = async () => {
    if (!canMutate || refreshingFeeds) return;
    setRefreshingFeeds(true);
    setBannerMessage(null);
    try {
      const payload =
        activeTab === "category" && selectedCategoryId !== "all"
          ? { force: false, categoryId: selectedCategoryId }
          : { force: false };

      const res = await fetch("/api/v1/trends/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const body = (await res.json().catch(() => ({}))) as {
        summary?: TrendRefreshSummary;
        detail?: string;
      };

      if (!res.ok || !body.summary) {
        setBannerMessage({
          kind: "error",
          text: body.detail ?? "Unable to refresh workspace trend feeds.",
        });
        return;
      }

      setRefreshSummary(body.summary);
      setLastSyncAt(body.summary.refreshedAt);
      const updatedGraph = await reloadTrendsAndHashtags(hashtagCategoryFilter);
      if (
        updatedGraph &&
        (!selectedTagId ||
          !updatedGraph.nodes.some((n) => n.id === selectedTagId))
      ) {
        setSelectedTagId(
          pickInitialSelectedNodeId(updatedGraph.nodes, updatedGraph.edges)
        );
      }
    } catch {
      setBannerMessage({
        kind: "error",
        text: "Network error while refreshing trend feeds.",
      });
    } finally {
      setRefreshingFeeds(false);
    }
  };

  const handleToggleTrendStatus = async (trend: TrendSignalItem) => {
    if (!canMutate || busyTrendId) return;
    const nextStatus = trend.status === "dismissed" ? "active" : "dismissed";
    setBusyTrendId(trend.id);
    setBannerMessage(null);
    try {
      const res = await fetch(`/api/v1/trends/${trend.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        trend?: TrendSignalItem;
        detail?: string;
      };

      if (!res.ok || !body.trend) {
        setBannerMessage({
          kind: "error",
          text: body.detail ?? "Unable to update trend signal status.",
        });
        return;
      }

      setTrends((prev) =>
        prev.map((item) => (item.id === trend.id ? body.trend! : item))
      );
      setBannerMessage({
        kind: "success",
        text:
          nextStatus === "dismissed"
            ? "Trend signal dismissed."
            : "Trend signal reactivated.",
      });
    } catch {
      setBannerMessage({
        kind: "error",
        text: "Unable to update trend signal right now.",
      });
    } finally {
      setBusyTrendId(null);
    }
  };

  const handleToggleHashtagStatus = async (
    id: string,
    currentStatus: string
  ) => {
    if (!canMutate || busyHashtagId) return;
    const nextStatus = currentStatus === "active" ? "paused" : "active";
    setBusyHashtagId(id);
    setBannerMessage(null);
    try {
      const res = await fetch(`/api/v1/hashtags/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        hashtag?: TrackedHashtagItem;
        detail?: string;
      };

      if (!res.ok || !body.hashtag) {
        setBannerMessage({
          kind: "error",
          text: body.detail ?? "Unable to update hashtag status.",
        });
        return;
      }

      const updatedGraph = await reloadTrendsAndHashtags(hashtagCategoryFilter);
      if (
        updatedGraph &&
        (!selectedTagId ||
          !updatedGraph.nodes.some((n) => n.id === selectedTagId))
      ) {
        setSelectedTagId(
          pickInitialSelectedNodeId(updatedGraph.nodes, updatedGraph.edges)
        );
      }
      setBannerMessage({
        kind: "success",
        text:
          nextStatus === "paused"
            ? `Paused #${body.hashtag.tag}.`
            : `Activated #${body.hashtag.tag}.`,
      });
    } catch {
      setBannerMessage({
        kind: "error",
        text: "Unable to update hashtag right now.",
      });
    } finally {
      setBusyHashtagId(null);
    }
  };

  const handleCaptureTrendSubmit = async (
    event: React.FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault();
    if (!canMutate || captureSubmitting) return;
    setCaptureSubmitting(true);
    setCaptureError(null);

    const parsedVelocity = Number.parseFloat(captureVelocity);
    const velocityScore = Number.isFinite(parsedVelocity)
      ? Math.min(100, Math.max(0, parsedVelocity))
      : 75;

    try {
      const res = await fetch("/api/v1/trends", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: captureTitle.trim(),
          summary: captureSummary.trim(),
          sourceUrl: captureSourceUrl.trim(),
          categoryId: captureCategoryId || null,
          scope: captureCategoryId ? "category" : "general",
          regionCode: captureRegion.trim().toUpperCase() || "US",
          velocityScore,
          tags: parseCommaList(captureTags),
        }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        trend?: TrendSignalItem;
        detail?: string;
        validation_errors?: Array<{ field: string; reason: string }>;
      };

      if (!res.ok || !body.trend) {
        setCaptureError(
          body.validation_errors?.[0]?.reason ??
            body.detail ??
            "Unable to save trend signal."
        );
        return;
      }

      setTrends((prev) => [body.trend!, ...prev]);
      if (body.trend.tags.length >= 2) {
        await reloadTrendsAndHashtags(hashtagCategoryFilter);
      }

      setCaptureTitle("");
      setCaptureSummary("");
      setCaptureSourceUrl("");
      setCaptureCategoryId("");
      setCaptureRegion("US");
      setCaptureVelocity("78");
      setCaptureTags("");
      setCaptureDrawerOpen(false);
      setBannerMessage({
        kind: "success",
        text: `Captured trend "${body.trend.title}".`,
      });
    } catch {
      setCaptureError("Unable to reach the server. Try again.");
    } finally {
      setCaptureSubmitting(false);
    }
  };

  const handleWatchHashtagSubmit = async (
    event: React.FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault();
    if (!canMutate || watchSubmitting) return;
    setWatchSubmitting(true);
    setWatchError(null);

    try {
      const res = await fetch("/api/v1/hashtags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tag: watchTag.trim(),
          categoryId: watchCategoryId || null,
          platforms:
            watchPlatforms.length > 0
              ? watchPlatforms
              : ["youtube_shorts", "tiktok", "instagram_reels"],
          coOccurringTags: parseCommaList(watchCoOccurring),
          notes: watchNotes.trim(),
        }),
      });

      const body = (await res.json().catch(() => ({}))) as {
        hashtag?: TrackedHashtagItem;
        detail?: string;
        validation_errors?: Array<{ field: string; reason: string }>;
      };

      if (!res.ok || !body.hashtag) {
        setWatchError(
          body.validation_errors?.[0]?.reason ??
            body.detail ??
            "Unable to add hashtag to watchlist."
        );
        return;
      }

      const nextCategoryFilter =
        hashtagCategoryFilter !== "all" &&
        body.hashtag.categoryId !== hashtagCategoryFilter
          ? "all"
          : hashtagCategoryFilter;
      setHashtagCategoryFilter(nextCategoryFilter);

      await reloadTrendsAndHashtags(nextCategoryFilter);
      setSelectedTagId(body.hashtag.id);

      setWatchTag("");
      setWatchCategoryId("");
      setWatchPlatforms(["youtube_shorts", "tiktok", "instagram_reels"]);
      setWatchCoOccurring("");
      setWatchNotes("");
      setWatchDrawerOpen(false);
      setActiveTab("hashtags");
      setBannerMessage({
        kind: "success",
        text: `Added #${body.hashtag.tag} to your hashtag watchlist.`,
      });
    } catch {
      setWatchError("Unable to reach the server. Try again.");
    } finally {
      setWatchSubmitting(false);
    }
  };

  const handleJumpToHashtag = (rawTag: string) => {
    const normalized = rawTag.replace(/^#+/, "").toLowerCase();
    const matchedNode = graph.nodes.find((n) => n.tag === normalized);
    setActiveTab("hashtags");
    setHashtagViewMode("sphere");
    if (matchedNode) {
      setSelectedTagId(matchedNode.id);
    }
  };

  // Filtered trends for General and Category views
  const filteredGeneralTrends = useMemo(() => {
    const query = trendSearch.trim().toLowerCase();
    return trends
      .filter((t) => {
        if (trendStatusFilter !== "all" && t.status !== trendStatusFilter) {
          return false;
        }
        if (generalScopeFilter !== "all" && t.scope !== generalScopeFilter) {
          return false;
        }
        if (trendSourceFilter !== "all" && t.source !== trendSourceFilter) {
          return false;
        }
        if (query) {
          const hay =
            `${t.title} ${t.summary} ${t.tags.join(" ")}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      })
      .sort((a, b) =>
        trendSort === "recent"
          ? new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          : b.velocityScore - a.velocityScore ||
            new Date(b.observedAt).getTime() - new Date(a.observedAt).getTime()
      );
  }, [
    trends,
    trendStatusFilter,
    generalScopeFilter,
    trendSourceFilter,
    trendSearch,
    trendSort,
  ]);

  const filteredCategoryTrends = useMemo(() => {
    const query = trendSearch.trim().toLowerCase();
    return trends
      .filter((t) => {
        if (trendStatusFilter !== "all" && t.status !== trendStatusFilter) {
          return false;
        }
        if (selectedCategoryId === "all") {
          if (!t.categoryId) return false;
        } else if (t.categoryId !== selectedCategoryId) {
          return false;
        }
        if (trendSourceFilter !== "all" && t.source !== trendSourceFilter) {
          return false;
        }
        if (query) {
          const hay =
            `${t.title} ${t.summary} ${t.tags.join(" ")}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      })
      .sort((a, b) =>
        trendSort === "recent"
          ? new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          : b.velocityScore - a.velocityScore ||
            new Date(b.observedAt).getTime() - new Date(a.observedAt).getTime()
      );
  }, [
    trends,
    trendStatusFilter,
    selectedCategoryId,
    trendSourceFilter,
    trendSearch,
    trendSort,
  ]);

  const activeCategoryDetail = useMemo(
    () =>
      selectedCategoryId === "all"
        ? null
        : categories.find((c) => c.id === selectedCategoryId) ?? null,
    [categories, selectedCategoryId]
  );

  // Selected hashtag details for Cluster Inspector
  const selectedNode = useMemo(() => {
    if (graph.nodes.length === 0) return null;
    if (selectedTagId) {
      const exact = graph.nodes.find((n) => n.id === selectedTagId);
      if (exact) return exact;
    }
    return graph.nodes[0];
  }, [graph.nodes, selectedTagId]);

  const connectedNeighbors = useMemo(() => {
    if (!selectedNode) return [];
    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    const peers: Array<{
      id: string;
      tag: string;
      velocityScore: number;
      coOccurrenceCount: number;
      avgEngagementRate: number | null;
      categoryName: string | null;
    }> = [];

    for (const edge of graph.edges) {
      if (edge.source === selectedNode.id) {
        const peer = nodeById.get(edge.target);
        if (peer) {
          peers.push({
            id: peer.id,
            tag: peer.tag,
            velocityScore: peer.velocityScore,
            coOccurrenceCount: edge.coOccurrenceCount,
            avgEngagementRate: edge.avgEngagementRate,
            categoryName: peer.categoryName,
          });
        }
      } else if (edge.target === selectedNode.id) {
        const peer = nodeById.get(edge.source);
        if (peer) {
          peers.push({
            id: peer.id,
            tag: peer.tag,
            velocityScore: peer.velocityScore,
            coOccurrenceCount: edge.coOccurrenceCount,
            avgEngagementRate: edge.avgEngagementRate,
            categoryName: peer.categoryName,
          });
        }
      }
    }

    peers.sort(
      (a, b) =>
        b.coOccurrenceCount - a.coOccurrenceCount ||
        b.velocityScore - a.velocityScore
    );
    return peers;
  }, [graph.nodes, graph.edges, selectedNode]);

  const recommendedBundle = useMemo(() => {
    if (!selectedNode) return [];
    const tags = [
      selectedNode.tag,
      ...connectedNeighbors.slice(0, 4).map((n) => n.tag),
    ];
    return Array.from(new Set(tags)).slice(0, 5);
  }, [selectedNode, connectedNeighbors]);

  // Helper to build a 5-tag cluster query param for any hashtag row in Table view
  const getClusterForTag = useCallback(
    (hashtagId: string, tag: string): string => {
      const peers: Array<{ tag: string; count: number }> = [];
      for (const edge of graph.edges) {
        if (edge.source === hashtagId) {
          peers.push({ tag: edge.targetTag, count: edge.coOccurrenceCount });
        } else if (edge.target === hashtagId) {
          peers.push({ tag: edge.sourceTag, count: edge.coOccurrenceCount });
        }
      }
      peers.sort((a, b) => b.count - a.count);
      const bundle = Array.from(
        new Set([tag, ...peers.slice(0, 4).map((p) => p.tag)])
      ).slice(0, 5);
      return bundle.join(",");
    },
    [graph.edges]
  );

  // Filtered table hashtags
  const filteredTableHashtags = useMemo(() => {
    const query = hashtagSearch.trim().toLowerCase().replace(/^#+/, "");
    return hashtags
      .filter((h) => {
        if (
          hashtagCategoryFilter !== "all" &&
          h.categoryId !== hashtagCategoryFilter
        ) {
          return false;
        }
        if (query) {
          const hay = `${h.tag} ${h.notes} ${h.category?.name ?? ""}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (hashtagSort === "momentum") {
          return (
            b.momentumDeltaPct - a.momentumDeltaPct ||
            b.velocityScore - a.velocityScore
          );
        }
        if (hashtagSort === "mentions") {
          return (
            b.mentionCount7d - a.mentionCount7d ||
            b.velocityScore - a.velocityScore
          );
        }
        if (hashtagSort === "recent") {
          return (
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          );
        }
        return (
          b.velocityScore - a.velocityScore ||
          b.momentumDeltaPct - a.momentumDeltaPct
        );
      });
  }, [hashtags, hashtagCategoryFilter, hashtagSearch, hashtagSort]);

  const handleCopyBundle = async () => {
    if (recommendedBundle.length === 0) return;
    const text = recommendedBundle.map((t) => `#${t}`).join(" ");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedBundle(true);
      window.setTimeout(() => setCopiedBundle(false), 1800);
    } catch {
      // Clipboard may be restricted in headless contexts
    }
  };

  const renderTrendCard = (trend: TrendSignalItem) => {
    const isDismissed = trend.status === "dismissed";
    return (
      <article
        key={trend.id}
        className={`card-surface flex flex-col justify-between rounded-xl p-5 ${
          isDismissed ? "opacity-70" : ""
        }`}
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="rounded-md bg-[var(--surface-subtle)] px-2 py-0.5 font-medium text-[var(--ink-secondary)]">
                {SOURCE_LABELS[trend.source] ?? trend.source}
              </span>
              {trend.category && (
                <span className="rounded-md border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 font-medium text-[var(--ink-secondary)]">
                  {trend.category.name}
                </span>
              )}
              {isDismissed && (
                <span className="rounded-md border border-[#f2dca8] bg-[#fdf4e3] px-2 py-0.5 font-medium text-[#9a5b09]">
                  Dismissed
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span
                title="Trend velocity score"
                className="rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-0.5 font-mono text-xs font-semibold text-[var(--accent)] tabular-nums"
              >
                {Math.round(trend.velocityScore)}/100
              </span>
            </div>
          </div>

          <div className="space-y-1.5">
            <h3 className="text-[15px] font-semibold leading-snug text-[var(--ink)]">
              {trend.title}
            </h3>
            {trend.summary && (
              <p className="text-sm leading-relaxed text-[var(--ink-secondary)]">
                {trend.summary}
              </p>
            )}
          </div>

          {trend.tags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {trend.tags.slice(0, 6).map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => handleJumpToHashtag(tag)}
                  className="inline-flex items-center rounded-md border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--accent-border)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] cursor-pointer"
                >
                  #{tag}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3.5">
          <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--ink-muted)]">
            <span>
              Observed {formatTimestamp(trend.observedAt, workspace.timezone)}
            </span>
            {trend.sourceUrl && (
              <a
                href={trend.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-[var(--ink-secondary)] hover:text-[var(--accent)] hover:underline"
              >
                Source
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canMutate && (
              <button
                type="button"
                disabled={busyTrendId === trend.id}
                onClick={() => handleToggleTrendStatus(trend)}
                className="btn-secondary !px-2.5 !py-1.5 !text-xs"
              >
                {busyTrendId === trend.id
                  ? "Updating..."
                  : isDismissed
                    ? "Reactivate"
                    : "Dismiss"}
              </button>
            )}
            <Link
              href={`/studio?trendId=${encodeURIComponent(trend.id)}`}
              prefetch={false}
              className="btn-primary !px-3 !py-1.5 !text-xs"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              Generate AI post ideas
            </Link>
          </div>
        </div>
      </article>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 border-b border-[var(--border)] pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--ink)]">
            Trend &amp; hashtag radar
          </h1>
          <p className="max-w-2xl text-sm text-[var(--ink-secondary)]">
            Monitor rising short-form topics, inspect co-occurring hashtag
            clusters on the 3D sphere, and send winning angles directly to AI
            Post Studio.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {canMutate ? (
            <>
              <button
                type="button"
                onClick={handleRefreshFeeds}
                disabled={refreshingFeeds}
                className="btn-secondary"
              >
                <RefreshCw
                  className={`h-4 w-4 text-[var(--accent)] ${
                    refreshingFeeds ? "animate-spin" : ""
                  }`}
                  aria-hidden="true"
                />
                {refreshingFeeds ? "Refreshing feeds..." : "Refresh feeds"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setCaptureError(null);
                  setCaptureDrawerOpen(true);
                }}
                className="btn-secondary"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                + Capture trend
              </button>
              <button
                type="button"
                onClick={() => {
                  setWatchError(null);
                  setWatchDrawerOpen(true);
                }}
                className="btn-primary"
              >
                <Hash className="h-4 w-4" aria-hidden="true" />
                + Watch hashtag
              </button>
            </>
          ) : (
            <span className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)]">
              View-only access (viewer role)
            </span>
          )}
        </div>
      </div>

      {/* Sync status & non-blocking feedback */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-xs text-[var(--ink-secondary)]">
        <div className="flex flex-wrap items-center gap-4">
          <span>
            Last sync:{" "}
            <strong className="font-medium text-[var(--ink)]">
              {formatTimestamp(lastSyncAt, workspace.timezone)}
            </strong>
          </span>
          {instagramHashtagStatus?.connected && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent)]">
              Instagram hashtags ({instagramHashtagStatus.used7d}/
              {instagramHashtagStatus.limit7d} tags used in 7d)
            </span>
          )}
          <span>
            Active signals:{" "}
            <strong className="font-mono font-semibold text-[var(--ink)] tabular-nums">
              {trends.filter((t) => t.status === "active").length}
            </strong>
          </span>
          <span>
            Tracked hashtags:{" "}
            <strong className="font-mono font-semibold text-[var(--ink)] tabular-nums">
              {hashtags.filter((h) => h.status === "active").length}
            </strong>
          </span>
        </div>

        {refreshSummary && (
          <div className="flex flex-wrap items-center gap-2 text-[var(--accent)]">
            <span className="font-medium">
              Synced {refreshSummary.signalsCreated} new,{" "}
              {refreshSummary.signalsUpdated} updated signals and{" "}
              {refreshSummary.coOccurrencesUpdated} hashtag links.
            </span>
          </div>
        )}
      </div>

      {refreshSummary && refreshSummary.warnings.length > 0 && (
        <div
          role="status"
          className="rounded-xl border border-[#f2dca8] bg-[#fdf4e3] px-4 py-3 text-xs text-[#9a5b09]"
        >
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            Feed health notes
          </div>
          <ul className="mt-1.5 list-disc space-y-1 pl-5">
            {refreshSummary.warnings.map((warning, idx) => (
              <li key={idx}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      {bannerMessage && (
        <div
          role={bannerMessage.kind === "error" ? "alert" : "status"}
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-sm ${
            bannerMessage.kind === "error"
              ? "border-[#f8c6c2] bg-[#feeceb] text-[#b42318]"
              : "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]"
          }`}
        >
          <span>{bannerMessage.text}</span>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setBannerMessage(null)}
            className="rounded-md p-1 hover:bg-black/5 cursor-pointer"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Three-Mode Segmented Tab Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Trend radar views"
          className="inline-flex rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)] p-1"
        >
          <button
            id="tab-general"
            type="button"
            role="tab"
            aria-selected={activeTab === "general"}
            aria-controls="panel-general"
            onClick={() => setActiveTab("general")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors cursor-pointer ${
              activeTab === "general"
                ? "bg-[var(--surface)] text-[var(--ink)] shadow-2xs ring-1 ring-[var(--border)]"
                : "text-[var(--ink-secondary)] hover:text-[var(--ink)]"
            }`}
          >
            <Flame className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            General trends
          </button>
          <button
            id="tab-category"
            type="button"
            role="tab"
            aria-selected={activeTab === "category"}
            aria-controls="panel-category"
            onClick={() => setActiveTab("category")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors cursor-pointer ${
              activeTab === "category"
                ? "bg-[var(--surface)] text-[var(--ink)] shadow-2xs ring-1 ring-[var(--border)]"
                : "text-[var(--ink-secondary)] hover:text-[var(--ink)]"
            }`}
          >
            Category trends
          </button>
          <button
            id="tab-hashtags"
            type="button"
            role="tab"
            aria-selected={activeTab === "hashtags"}
            aria-controls="panel-hashtags"
            onClick={() => setActiveTab("hashtags")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors cursor-pointer ${
              activeTab === "hashtags"
                ? "bg-[var(--surface)] text-[var(--ink)] shadow-2xs ring-1 ring-[var(--border)]"
                : "text-[var(--ink-secondary)] hover:text-[var(--ink)]"
            }`}
          >
            <Hash className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            Hashtags
          </button>
        </div>

        {/* Sub-view toggle when Hashtags tab is active */}
        {activeTab === "hashtags" && (
          <div
            role="group"
            aria-label="Hashtag display mode"
            className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5"
          >
            <button
              type="button"
              aria-pressed={hashtagViewMode === "sphere"}
              onClick={() => setHashtagViewMode("sphere")}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                hashtagViewMode === "sphere"
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "text-[var(--ink-secondary)] hover:text-[var(--ink)]"
              }`}
            >
              <Box className="h-3.5 w-3.5" aria-hidden="true" />
              3D Tag Cloud sphere
            </button>
            <button
              type="button"
              aria-pressed={hashtagViewMode === "table"}
              onClick={() => setHashtagViewMode("table")}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                hashtagViewMode === "table"
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "text-[var(--ink-secondary)] hover:text-[var(--ink)]"
              }`}
            >
              <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
              Table view
            </button>
          </div>
        )}
      </div>

      {/* Shared Trend Filter Bar (rendered in both General trends & Category trends) */}
      {(activeTab === "general" || activeTab === "category") && (
        <div className="card-surface flex flex-wrap items-center gap-3 rounded-xl p-4">
          <div className="relative min-w-[220px] flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]"
              aria-hidden="true"
            />
            <input
              type="search"
              aria-label="Search trend signals"
              value={trendSearch}
              onChange={(e) => setTrendSearch(e.target.value)}
              placeholder="Search titles, summaries, or #hashtags..."
              className="input-field !pl-9"
            />
          </div>

          {activeTab === "general" && (
            <select
              aria-label="Filter trend scope"
              value={generalScopeFilter}
              onChange={(e) =>
                setGeneralScopeFilter(
                  e.target.value as "general" | "all" | "hashtag"
                )
              }
              className="input-field !w-auto"
            >
              <option value="general">General scope</option>
              <option value="all">All scopes</option>
              <option value="hashtag">Hashtag signals</option>
            </select>
          )}

          <select
            aria-label="Filter trend source"
            value={trendSourceFilter}
            onChange={(e) => setTrendSourceFilter(e.target.value)}
            className="input-field !w-auto"
          >
            <option value="all">All sources</option>
            <option value="google_trends">Google Trends</option>
            <option value="google_news">Google News</option>
            <option value="youtube">YouTube</option>
            <option value="reddit">Reddit</option>
            <option value="manual">Manual</option>
          </select>

          <select
            aria-label="Filter trend status"
            value={trendStatusFilter}
            onChange={(e) =>
              setTrendStatusFilter(
                e.target.value as "active" | "dismissed" | "all"
              )
            }
            className="input-field !w-auto"
          >
            <option value="active">Active</option>
            <option value="dismissed">Dismissed</option>
            <option value="all">All statuses</option>
          </select>

          <select
            aria-label="Sort trends"
            value={trendSort}
            onChange={(e) => setTrendSort(e.target.value as TrendSortMode)}
            className="input-field !w-auto"
          >
            <option value="velocity">Highest velocity</option>
            <option value="recent">Most recent</option>
          </select>

          {(trendSearch.trim() !== "" ||
            trendSourceFilter !== "all" ||
            trendStatusFilter !== "active" ||
            (activeTab === "general" && generalScopeFilter !== "general")) && (
            <button
              type="button"
              onClick={() => {
                setTrendSearch("");
                setTrendSourceFilter("all");
                setTrendStatusFilter("active");
                if (activeTab === "general") {
                  setGeneralScopeFilter("general");
                }
              }}
              className="btn-secondary !px-3 !py-2 !text-xs"
            >
              Clear filters
            </button>
          )}
        </div>
      )}

      {/* PANEL 1: General Trends */}
      {activeTab === "general" && (
        <section
          id="panel-general"
          role="tabpanel"
          aria-labelledby="tab-general"
          className="space-y-4"
        >
          {filteredGeneralTrends.length === 0 ? (
            <div className="card-surface rounded-xl border-dashed p-10 text-center">
              <p className="text-sm font-medium text-[var(--ink)]">
                No trend signals match your current filters
              </p>
              <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                Switch to All scopes, refresh live feeds, or capture a manual
                trend to start building scripts.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {filteredGeneralTrends.map(renderTrendCard)}
            </div>
          )}
        </section>
      )}

      {/* PANEL 2: Category Trends */}
      {activeTab === "category" && (
        <section
          id="panel-category"
          role="tabpanel"
          aria-labelledby="tab-category"
          className="space-y-4"
        >
          {/* Category Filter Pills */}
          <div
            aria-label="Workspace trend categories"
            className="flex flex-wrap items-center gap-2"
          >
            <button
              type="button"
              aria-pressed={selectedCategoryId === "all"}
              onClick={() => setSelectedCategoryId("all")}
              className={`rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                selectedCategoryId === "all"
                  ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                  : "border-[var(--border-strong)] bg-[var(--surface)] text-[var(--ink)] hover:bg-[var(--surface-subtle)]"
              }`}
            >
              All categories
            </button>
            {categories.map((cat) => {
              const active = selectedCategoryId === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setSelectedCategoryId(cat.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                      : "border-[var(--border-strong)] bg-[var(--surface)] text-[var(--ink)] hover:bg-[var(--surface-subtle)]"
                  }`}
                >
                  <span>{cat.name}</span>
                  <span
                    className={`font-mono text-[11px] tabular-nums ${
                      active ? "text-white/80" : "text-[var(--ink-muted)]"
                    }`}
                  >
                    {cat.signalCount}
                  </span>
                </button>
              );
            })}
          </div>

          {activeCategoryDetail && (
            <div className="card-surface flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 text-xs">
              <div className="space-y-1">
                <p className="font-semibold text-[var(--ink)]">
                  {activeCategoryDetail.name}
                </p>
                {activeCategoryDetail.description && (
                  <p className="text-[var(--ink-secondary)]">
                    {activeCategoryDetail.description}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {activeCategoryDetail.keywords.slice(0, 5).map((kw) => (
                  <span
                    key={kw}
                    className="rounded-md bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)]"
                  >
                    {kw}
                  </span>
                ))}
                {activeCategoryDetail.subreddits.slice(0, 3).map((sub) => (
                  <span
                    key={sub}
                    className="rounded-md border border-[var(--border)] bg-[var(--canvas)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]"
                  >
                    r/{sub}
                  </span>
                ))}
              </div>
            </div>
          )}

          {filteredCategoryTrends.length === 0 ? (
            <div className="card-surface rounded-xl border-dashed p-10 text-center">
              <p className="text-sm font-medium text-[var(--ink)]">
                No signals in this category match your current filters
              </p>
              <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                Clear active filters, refresh feeds to pull Google News, Reddit,
                and YouTube trends for this category, or capture a trend
                manually.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {filteredCategoryTrends.map(renderTrendCard)}
            </div>
          )}
        </section>
      )}

      {/* PANEL 3: Hashtags (3D Tag Cloud Sphere + Cluster Inspector | Table View) */}
      {activeTab === "hashtags" && (
        <section
          id="panel-hashtags"
          role="tabpanel"
          aria-labelledby="tab-hashtags"
          className="space-y-4"
        >
          {/* Category filter pills for Hashtags */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              aria-label="Filter hashtags by category"
              className="flex flex-wrap items-center gap-2"
            >
              <button
                type="button"
                aria-pressed={hashtagCategoryFilter === "all"}
                onClick={() => handleHashtagCategoryChange("all")}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                  hashtagCategoryFilter === "all"
                    ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                    : "border-[var(--border-strong)] bg-[var(--surface)] text-[var(--ink)] hover:bg-[var(--surface-subtle)]"
                }`}
              >
                All categories
              </button>
              {categories.map((cat) => {
                const active = hashtagCategoryFilter === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleHashtagCategoryChange(cat.id)}
                    className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? "border-[var(--accent)] bg-[var(--accent)] text-white"
                        : "border-[var(--border-strong)] bg-[var(--surface)] text-[var(--ink)] hover:bg-[var(--surface-subtle)]"
                    }`}
                  >
                    {cat.name}
                  </button>
                );
              })}
            </div>
            {loadingGraph && (
              <span className="text-xs text-[var(--ink-muted)]">
                Updating sphere...
              </span>
            )}
          </div>

          {hashtagViewMode === "sphere" ? (
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
              {/* Left: 3D Tag Cloud Sphere */}
              <div className="xl:col-span-7">
                <HashtagSphereCanvas
                  nodes={graph.nodes}
                  edges={graph.edges}
                  selectedTagId={selectedNode?.id ?? null}
                  onSelectTag={setSelectedTagId}
                />
              </div>

              {/* Right: Cluster Inspector */}
              <aside
                aria-label="Cluster inspector"
                className="card-surface flex flex-col justify-between rounded-xl p-5 xl:col-span-5"
              >
                {!selectedNode ? (
                  <div className="flex h-full flex-col items-center justify-center py-10 text-center">
                    <p className="text-sm font-medium text-[var(--ink)]">
                      Select a hashtag to inspect
                    </p>
                    <p className="mt-1 max-w-xs text-xs text-[var(--ink-secondary)]">
                      Click any hashtag on the 3D sphere or add one with + Watch
                      hashtag to explore co-occurring clusters.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-5">
                    {/* Selected Tag Header */}
                    <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] pb-4">
                      <div className="min-w-0 space-y-1.5">
                        <h3 className="truncate font-mono text-xl font-semibold tracking-tight text-[var(--ink)]">
                          #{selectedNode.tag}
                        </h3>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span className="rounded-md bg-[var(--surface-subtle)] px-2 py-0.5 font-medium text-[var(--ink-secondary)]">
                            {selectedNode.categoryName ?? "Uncategorized"}
                          </span>
                          <span className="rounded-md border border-[var(--border)] px-2 py-0.5 text-[var(--ink-secondary)]">
                            {selectedNode.origin === "watchlist"
                              ? "Watchlist"
                              : "Auto-discovered"}
                          </span>
                        </div>
                      </div>

                      {canMutate && (
                        <button
                          type="button"
                          disabled={busyHashtagId === selectedNode.id}
                          onClick={() =>
                            handleToggleHashtagStatus(
                              selectedNode.id,
                              selectedNode.status
                            )
                          }
                          className="btn-secondary !px-2.5 !py-1.5 !text-xs"
                        >
                          {selectedNode.status === "active" ? (
                            <>
                              <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                              Pause
                            </>
                          ) : (
                            <>
                              <Play className="h-3.5 w-3.5" aria-hidden="true" />
                              Activate
                            </>
                          )}
                        </button>
                      )}
                    </div>

                    {/* Key Metrics */}
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] px-3 py-2.5">
                        <div className="text-[11px] font-medium text-[var(--ink-secondary)]">
                          Velocity score
                        </div>
                        <div className="mt-1 font-mono text-lg font-semibold text-[var(--ink)] tabular-nums">
                          {Math.round(selectedNode.velocityScore)}/100
                        </div>
                      </div>

                      <div className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] px-3 py-2.5">
                        <div className="text-[11px] font-medium text-[var(--ink-secondary)]">
                          7d trend delta
                        </div>
                        <div
                          className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
                            selectedNode.momentumDeltaPct > 0
                              ? "text-[var(--accent)]"
                              : selectedNode.momentumDeltaPct < 0
                                ? "text-[#b42318]"
                                : "text-[var(--ink)]"
                          }`}
                        >
                          {formatDeltaPct(selectedNode.momentumDeltaPct)}
                        </div>
                      </div>

                      <div className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] px-3 py-2.5">
                        <div className="text-[11px] font-medium text-[var(--ink-secondary)]">
                          Mentions (7d)
                        </div>
                        <div className="mt-1 font-mono text-lg font-semibold text-[var(--ink)] tabular-nums">
                          {selectedNode.mentionCount7d.toLocaleString("en-US")}
                        </div>
                      </div>

                      <div className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] px-3 py-2.5">
                        <div className="text-[11px] font-medium text-[var(--ink-secondary)]">
                          Workspace avg engagement
                        </div>
                        <div className="mt-1 font-mono text-lg font-semibold text-[var(--ink)] tabular-nums">
                          {formatEngagementPct(
                            selectedNode.workspaceAvgEngagementRate
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Connected Co-occurring Hashtags */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-semibold text-[var(--ink)]">
                          Connected hashtags (used together)
                        </h4>
                        <span className="font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                          {connectedNeighbors.length}{" "}
                          {connectedNeighbors.length === 1 ? "pair" : "pairs"}
                        </span>
                      </div>

                      {connectedNeighbors.length === 0 ? (
                        <p className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--canvas)] px-3 py-3 text-xs text-[var(--ink-secondary)]">
                          No co-occurring pairs recorded yet. Refresh feeds or
                          capture trends mentioning #{selectedNode.tag} to build
                          cluster links.
                        </p>
                      ) : (
                        <ul className="max-h-[210px] space-y-1.5 overflow-y-auto pr-1">
                          {connectedNeighbors.map((peer) => (
                            <li key={peer.id}>
                              <button
                                type="button"
                                aria-label={`Select #${peer.tag}`}
                                onClick={() => setSelectedTagId(peer.id)}
                                className="flex w-full items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-left transition-colors hover:border-[var(--accent-border)] hover:bg-[var(--accent-soft)]/60 cursor-pointer"
                              >
                                <div className="min-w-0">
                                  <div className="truncate font-mono text-xs font-semibold text-[var(--ink)]">
                                    #{peer.tag}
                                  </div>
                                  <div className="text-[11px] text-[var(--ink-secondary)]">
                                    Paired in {peer.coOccurrenceCount}{" "}
                                    {peer.coOccurrenceCount === 1
                                      ? "video/signal"
                                      : "videos/signals"}
                                  </div>
                                </div>
                                <span className="shrink-0 font-mono text-xs font-medium text-[var(--accent)] tabular-nums">
                                  {Math.round(peer.velocityScore)}/100
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    {/* Recommended 5-tag platform bundle */}
                    <div className="space-y-2 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)]/55 p-3.5">
                      <div className="flex items-center justify-between gap-2">
                        <h4 className="text-xs font-semibold text-[var(--ink)]">
                          Recommended 5-tag platform bundle
                        </h4>
                        <button
                          type="button"
                          onClick={handleCopyBundle}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--accent-border)] bg-[var(--surface)] px-2 py-1 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)] cursor-pointer"
                        >
                          {copiedBundle ? (
                            <>
                              <Check className="h-3 w-3" aria-hidden="true" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" aria-hidden="true" />
                              Copy bundle
                            </>
                          )}
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {recommendedBundle.map((tag) => (
                          <span
                            key={tag}
                            className="rounded-md border border-[var(--accent-border)] bg-[var(--surface)] px-2 py-0.5 font-mono text-xs font-medium text-[var(--accent)]"
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    </div>

                    {/* Studio Handoff CTA */}
                    <Link
                      href={`/studio?hashtagId=${encodeURIComponent(
                        selectedNode.id
                      )}&cluster=${encodeURIComponent(
                        recommendedBundle.join(",")
                      )}`}
                      prefetch={false}
                      className="btn-primary w-full"
                    >
                      <Sparkles className="h-4 w-4" aria-hidden="true" />
                      Generate AI post with this cluster
                    </Link>
                  </div>
                )}
              </aside>
            </div>
          ) : (
            /* Accessible Table View */
            <div className="card-surface overflow-hidden rounded-xl">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] p-4">
                <div className="relative min-w-[220px] flex-1">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    aria-label="Search tracked hashtags"
                    value={hashtagSearch}
                    onChange={(e) => setHashtagSearch(e.target.value)}
                    placeholder="Filter by #hashtag, category, or notes..."
                    className="input-field !pl-9"
                  />
                </div>

                <select
                  aria-label="Sort tracked hashtags"
                  value={hashtagSort}
                  onChange={(e) =>
                    setHashtagSort(e.target.value as HashtagSortMode)
                  }
                  className="input-field !w-auto"
                >
                  <option value="velocity">Velocity score</option>
                  <option value="momentum">7d trend delta</option>
                  <option value="mentions">7d mentions</option>
                  <option value="recent">Newest added</option>
                </select>
              </div>

              <div className="overflow-x-auto">
                <table
                  aria-label="Tracked hashtags"
                  className="w-full border-collapse text-left text-sm"
                >
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--surface-subtle)] text-xs font-semibold text-[var(--ink-secondary)]">
                      <th scope="col" className="px-4 py-3">
                        Hashtag
                      </th>
                      <th scope="col" className="px-4 py-3">
                        Category
                      </th>
                      <th scope="col" className="px-4 py-3">
                        Origin
                      </th>
                      <th scope="col" className="px-4 py-3 text-right">
                        Velocity
                      </th>
                      <th scope="col" className="px-4 py-3 text-right">
                        7d trend
                      </th>
                      <th scope="col" className="px-4 py-3 text-right">
                        Mentions
                      </th>
                      <th scope="col" className="px-4 py-3 text-right">
                        Avg engagement
                      </th>
                      <th scope="col" className="px-4 py-3">
                        Status
                      </th>
                      <th scope="col" className="px-4 py-3 text-right">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {filteredTableHashtags.length === 0 ? (
                      <tr>
                        <td
                          colSpan={9}
                          className="px-4 py-8 text-center text-sm text-[var(--ink-secondary)]"
                        >
                          No tracked hashtags match your current filters.
                        </td>
                      </tr>
                    ) : (
                      filteredTableHashtags.map((item) => {
                        const clusterParam = getClusterForTag(
                          item.id,
                          item.tag
                        );
                        return (
                          <tr
                            key={item.id}
                            className="hover:bg-[var(--canvas)]/70"
                          >
                            <td className="px-4 py-3 font-mono text-xs font-semibold text-[var(--ink)]">
                              #{item.tag}
                            </td>
                            <td className="px-4 py-3 text-xs text-[var(--ink-secondary)]">
                              {item.category?.name ?? "Uncategorized"}
                            </td>
                            <td className="px-4 py-3 text-xs text-[var(--ink-secondary)]">
                              {item.origin === "watchlist"
                                ? "Watchlist"
                                : "Auto-discovered"}
                            </td>
                            <td className="px-4 py-3 text-right font-mono text-xs font-semibold text-[var(--ink)] tabular-nums">
                              {Math.round(item.velocityScore)}/100
                            </td>
                            <td
                              className={`px-4 py-3 text-right font-mono text-xs font-semibold tabular-nums ${
                                item.momentumDeltaPct > 0
                                  ? "text-[var(--accent)]"
                                  : item.momentumDeltaPct < 0
                                    ? "text-[#b42318]"
                                    : "text-[var(--ink-secondary)]"
                              }`}
                            >
                              {formatDeltaPct(item.momentumDeltaPct)}
                            </td>
                            <td className="px-4 py-3 text-right font-mono text-xs text-[var(--ink)] tabular-nums">
                              {item.mentionCount7d.toLocaleString("en-US")}
                            </td>
                            <td className="px-4 py-3 text-right font-mono text-xs text-[var(--ink)] tabular-nums">
                              {formatEngagementPct(
                                item.workspaceAvgEngagementRate
                              )}
                            </td>
                            <td className="px-4 py-3">
                              <span
                                className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                                  item.status === "active"
                                    ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]"
                                }`}
                              >
                                {item.status === "active" ? "Active" : "Paused"}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right">
                              <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                {item.status === "active" && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedTagId(item.id);
                                      setHashtagViewMode("sphere");
                                    }}
                                    className="btn-secondary !px-2 !py-1 !text-xs"
                                  >
                                    Inspect
                                  </button>
                                )}
                                {canMutate && (
                                  <button
                                    type="button"
                                    disabled={busyHashtagId === item.id}
                                    onClick={() =>
                                      handleToggleHashtagStatus(
                                        item.id,
                                        item.status
                                      )
                                    }
                                    className="btn-secondary !px-2 !py-1 !text-xs"
                                  >
                                    {item.status === "active"
                                      ? "Pause"
                                      : "Activate"}
                                  </button>
                                )}
                                <Link
                                  href={`/studio?hashtagId=${encodeURIComponent(
                                    item.id
                                  )}&cluster=${encodeURIComponent(clusterParam)}`}
                                  prefetch={false}
                                  className="btn-primary !px-2.5 !py-1 !text-xs"
                                >
                                  AI post
                                </Link>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Drawer: Capture Trend */}
      {captureDrawerOpen && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            aria-hidden="true"
            className="fixed inset-0 bg-black/30 backdrop-blur-[1px]"
            onClick={() => setCaptureDrawerOpen(false)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Capture trend signal"
            className="relative z-10 flex h-full w-full max-w-md flex-col border-l border-[var(--border)] bg-[var(--surface)] shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-4">
              <div>
                <h2 className="text-base font-semibold text-[var(--ink)]">
                  Capture trend signal
                </h2>
                <p className="text-xs text-[var(--ink-secondary)]">
                  Log a rising short-form topic manually for this workspace.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close capture trend drawer"
                onClick={() => setCaptureDrawerOpen(false)}
                className="rounded-lg p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] cursor-pointer"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <form
              onSubmit={handleCaptureTrendSubmit}
              className="flex flex-1 flex-col justify-between overflow-y-auto p-5"
            >
              <div className="space-y-4">
                {captureError && (
                  <p
                    role="alert"
                    className="rounded-lg border border-[#f8c6c2] bg-[#feeceb] px-3 py-2 text-xs text-[#b42318]"
                  >
                    {captureError}
                  </p>
                )}

                <div>
                  <label
                    htmlFor="capture-trend-title"
                    className="mb-1 block text-xs font-medium text-[var(--ink)]"
                  >
                    Trend title
                  </label>
                  <input
                    id="capture-trend-title"
                    type="text"
                    required
                    minLength={3}
                    maxLength={240}
                    value={captureTitle}
                    onChange={(e) => setCaptureTitle(e.target.value)}
                    placeholder="e.g., 3-second before-and-after booking demos"
                    className="input-field"
                  />
                </div>

                <div>
                  <label
                    htmlFor="capture-trend-summary"
                    className="mb-1 block text-xs font-medium text-[var(--ink)]"
                  >
                    Summary
                  </label>
                  <textarea
                    id="capture-trend-summary"
                    rows={3}
                    maxLength={2000}
                    value={captureSummary}
                    onChange={(e) => setCaptureSummary(e.target.value)}
                    placeholder="Why is this topic getting saves or views right now?"
                    className="input-field"
                  />
                </div>

                <div>
                  <label
                    htmlFor="capture-trend-category"
                    className="mb-1 block text-xs font-medium text-[var(--ink)]"
                  >
                    Category (optional)
                  </label>
                  <select
                    id="capture-trend-category"
                    value={captureCategoryId}
                    onChange={(e) => setCaptureCategoryId(e.target.value)}
                    className="input-field"
                  >
                    <option value="">General (all categories)</option>
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="capture-trend-velocity"
                      className="mb-1 block text-xs font-medium text-[var(--ink)]"
                    >
                      Velocity score (0–100)
                    </label>
                    <input
                      id="capture-trend-velocity"
                      type="number"
                      min={0}
                      max={100}
                      value={captureVelocity}
                      onChange={(e) => setCaptureVelocity(e.target.value)}
                      className="input-field font-mono"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="capture-trend-region"
                      className="mb-1 block text-xs font-medium text-[var(--ink)]"
                    >
                      Region
                    </label>
                    <input
                      id="capture-trend-region"
                      type="text"
                      maxLength={5}
                      value={captureRegion}
                      onChange={(e) => setCaptureRegion(e.target.value)}
                      className="input-field font-mono uppercase"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="capture-trend-tags"
                    className="mb-1 block text-xs font-medium text-[var(--ink)]"
                  >
                    Hashtags (comma-separated)
                  </label>
                  <input
                    id="capture-trend-tags"
                    type="text"
                    value={captureTags}
                    onChange={(e) => setCaptureTags(e.target.value)}
                    placeholder="#smallbusiness, #verticalvideo"
                    className="input-field font-mono"
                  />
                </div>

                <div>
                  <label
                    htmlFor="capture-trend-url"
                    className="mb-1 block text-xs font-medium text-[var(--ink)]"
                  >
                    Source URL (optional)
                  </label>
                  <input
                    id="capture-trend-url"
                    type="url"
                    value={captureSourceUrl}
                    onChange={(e) => setCaptureSourceUrl(e.target.value)}
                    placeholder="https://youtube.com/shorts/..."
                    className="input-field"
                  />
                </div>
              </div>

              <div className="mt-6 flex items-center justify-end gap-2.5 border-t border-[var(--border)] pt-4">
                <button
                  type="button"
                  onClick={() => setCaptureDrawerOpen(false)}
                  className="btn-secondary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={captureSubmitting}
                  className="btn-primary"
                >
                  {captureSubmitting ? "Saving..." : "Save trend signal"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Drawer: Watch Hashtag */}
      {watchDrawerOpen && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            aria-hidden="true"
            className="fixed inset-0 bg-black/30 backdrop-blur-[1px]"
            onClick={() => setWatchDrawerOpen(false)}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Watch hashtag"
            className="relative z-10 flex h-full w-full max-w-md flex-col border-l border-[var(--border)] bg-[var(--surface)] shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-4">
              <div>
                <h2 className="text-base font-semibold text-[var(--ink)]">
                  Watch hashtag
                </h2>
                <p className="text-xs text-[var(--ink-secondary)]">
                  Track momentum and co-occurring pairs on the 3D sphere.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close watch hashtag drawer"
                onClick={() => setWatchDrawerOpen(false)}
                className="rounded-lg p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] cursor-pointer"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <form
              onSubmit={handleWatchHashtagSubmit}
              className="flex flex-1 flex-col justify-between overflow-y-auto p-5"
            >
              <div className="space-y-4">
                {watchError && (
                  <p
                    role="alert"
                    className="rounded-lg border border-[#f8c6c2] bg-[#feeceb] px-3 py-2 text-xs text-[#b42318]"
                  >
                    {watchError}
                  </p>
                )}

                <div>
                  <label
                    htmlFor="watch-hashtag-input"
                    className="mb-1 block text-xs font-medium text-[var(--ink)]"
                  >
                    Hashtag
                  </label>
                  <input
                    id="watch-hashtag-input"
                    type="text"
                    required
                    maxLength={80}
                    value={watchTag}
                    onChange={(e) => setWatchTag(e.target.value)}
                    placeholder="#localbusiness"
                    className="input-field font-mono"
                  />
                </div>

                <div>
                  <label
                    htmlFor="watch-hashtag-category"
                    className="mb-1 block text-xs font-medium text-[var(--ink)]"
                  >
                    Category (optional)
                  </label>
                  <select
                    id="watch-hashtag-category"
                    value={watchCategoryId}
                    onChange={(e) => setWatchCategoryId(e.target.value)}
                    className="input-field"
                  >
                    <option value="">Uncategorized</option>
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                  </select>
                </div>

                <fieldset className="space-y-2">
                  <legend className="text-xs font-medium text-[var(--ink)]">
                    Target platforms
                  </legend>
                  <div className="space-y-1.5">
                    {PLATFORM_OPTIONS.map((platform) => {
                      const checked = watchPlatforms.includes(platform.id);
                      return (
                        <label
                          key={platform.id}
                          className="flex cursor-pointer items-center gap-2 text-xs text-[var(--ink)]"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setWatchPlatforms((prev) => [
                                  ...prev,
                                  platform.id,
                                ]);
                              } else {
                                setWatchPlatforms((prev) =>
                                  prev.length > 1
                                    ? prev.filter((p) => p !== platform.id)
                                    : prev
                                );
                              }
                            }}
                            className="h-3.5 w-3.5 accent-[var(--accent)]"
                          />
                          {platform.label}
                        </label>
                      );
                    })}
                  </div>
                </fieldset>

                <div>
                  <label
                    htmlFor="watch-hashtag-cooccurring"
                    className="mb-1 block text-xs font-medium text-[var(--ink)]"
                  >
                    Co-occurring hashtags (optional)
                  </label>
                  <input
                    id="watch-hashtag-cooccurring"
                    type="text"
                    value={watchCoOccurring}
                    onChange={(e) => setWatchCoOccurring(e.target.value)}
                    placeholder="#smallbusiness, #shorts"
                    className="input-field font-mono"
                  />
                </div>

                <div>
                  <label
                    htmlFor="watch-hashtag-notes"
                    className="mb-1 block text-xs font-medium text-[var(--ink)]"
                  >
                    Notes (optional)
                  </label>
                  <textarea
                    id="watch-hashtag-notes"
                    rows={3}
                    maxLength={500}
                    value={watchNotes}
                    onChange={(e) => setWatchNotes(e.target.value)}
                    placeholder="Campaign angle or audience notes..."
                    className="input-field"
                  />
                </div>
              </div>

              <div className="mt-6 flex items-center justify-end gap-2.5 border-t border-[var(--border)] pt-4">
                <button
                  type="button"
                  onClick={() => setWatchDrawerOpen(false)}
                  className="btn-secondary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={watchSubmitting}
                  className="btn-primary"
                >
                  {watchSubmitting ? "Adding..." : "Add to watchlist"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
