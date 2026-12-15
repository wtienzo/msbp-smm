"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Film,
  Link2,
  List,
  Plus,
  Send,
  Upload,
  X,
} from "lucide-react";
import type { SmmRole } from "@/lib/smm/auth";
import type { HashtagValidationResult, SmmPlatform } from "@/lib/smm/post-studio";
import type { SanitizedSocialAccount } from "@/lib/smm/social/oauth-providers";
import { DirectPublishControls } from "./DirectPublishControls";

export interface CalendarCampaignOption {
  id: string;
  name: string;
  utmCampaign: string;
}

export interface CalendarMediaAsset {
  id: string;
  source: string;
  storageProvider: string;
  publicUrl: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  aspectRatio: string;
  specCheckMode: string;
  specWarnings: string[];
}

export interface CalendarPostItem {
  id: string;
  campaignId: string | null;
  campaign: {
    id: string;
    name: string;
    utmCampaign: string;
    goal?: string;
  } | null;
  recommendationId: string | null;
  mediaAssetId: string | null;
  mediaAsset: CalendarMediaAsset | null;
  platform: SmmPlatform;
  publishMode: string;
  status: string;
  scheduledFor: string;
  publishedAt: string | null;
  title: string;
  caption: string;
  hashtags: string[];
  hashtagValidation?: HashtagValidationResult;
  cta: string;
  externalPostId: string | null;
  externalPostUrl: string | null;
  platformJobId?: string | null;
  publishAttempts?: number;
  nextRetryAt?: string | null;
  publishedCapability?: string | null;
  platformOptions?: Record<string, unknown>;
  lastError?: string | null;
  metricSnapshotCount: number;
}

export interface CalendarWorkspaceProps {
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
  initialPosts: CalendarPostItem[];
  initialCampaigns: CalendarCampaignOption[];
  socialAccounts?: SanitizedSocialAccount[];
  storageStatus: {
    activeProvider: string;
    directUploadAvailable: boolean;
  };
  initialCampaignId: string;
  initialPostId: string | null;
  initialNowIso: string;
}

interface ApiProblemBody {
  detail?: string;
  validation_errors?: Array<{ field?: string; reason?: string }>;
}

const PLATFORM_LABELS: Record<SmmPlatform, string> = {
  youtube_shorts: "YouTube Shorts",
  tiktok: "TikTok",
  instagram_reels: "Instagram Reels",
};

const PLATFORM_UPLOAD_LINKS: Record<
  SmmPlatform,
  { label: string; url: string }
> = {
  youtube_shorts: {
    label: "Open YouTube Studio",
    url: "https://studio.youtube.com",
  },
  tiktok: {
    label: "Open TikTok Creator Center",
    url: "https://www.tiktok.com/creator-center/upload",
  },
  instagram_reels: {
    label: "Open Instagram",
    url: "https://www.instagram.com/",
  },
};

const STATUS_BADGES: Record<string, { label: string; className: string }> = {
  draft: {
    label: "Draft",
    className:
      "bg-[var(--surface-subtle)] text-[var(--ink-secondary)] border-[var(--border)]",
  },
  ready: {
    label: "Ready",
    className: "bg-[#fdf4e3] text-[#9a5b09] border-[#f2dca8]",
  },
  scheduled: {
    label: "Scheduled",
    className: "bg-[#e8f0fe] text-[#1e40af] border-[#bfdbfe]",
  },
  publishing: {
    label: "Publishing",
    className: "bg-[#e8f0fe] text-[#1e40af] border-[#93c5fd]",
  },
  published: {
    label: "Published",
    className:
      "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)]",
  },
  failed: {
    label: "Failed",
    className: "bg-[#fdf2f2] text-[#9b1c1c] border-[#e7b4b4]",
  },
  archived: {
    label: "Archived",
    className:
      "bg-[var(--surface-subtle)] text-[var(--ink-muted)] border-[var(--border)]",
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

function isSafeMediaHref(url: string | null | undefined): boolean {
  if (!url) return false;
  if (url.startsWith("/api/v1/media/local/")) return true;
  return isSafeHttpUrl(url);
}

function isCloudViewerHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (
    host === "drive.google.com" ||
    host === "docs.google.com" ||
    host === "dropbox.com" ||
    host.endsWith(".dropbox.com") ||
    host === "loom.com" ||
    host.endsWith(".loom.com") ||
    host === "onedrive.live.com" ||
    host === "1drv.ms" ||
    host === "frame.io" ||
    host.endsWith(".frame.io") ||
    host === "f.io"
  ) {
    return true;
  }
  return false;
}

function isDirectVideoMedia(asset: CalendarMediaAsset): boolean {
  if (
    asset.storageProvider === "cloudflare_r2" ||
    asset.storageProvider === "local_dev"
  ) {
    return true;
  }
  if (asset.specCheckMode !== "automated") {
    return false;
  }
  try {
    const parsed = new URL(asset.publicUrl);
    if (isCloudViewerHost(parsed.hostname)) {
      return false;
    }
    return /\.(mp4|mov|webm|m4v)$/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

function formatDateTime(iso: string, timezone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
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

function dateKeyInTimeZone(date: Date, timezone: string): string {
  if (Number.isNaN(date.getTime())) return "1970-01-01";
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  }
}

function parseDateKeyToUtcDate(dateKey: string): Date {
  const [y, m, d] = dateKey.split("-").map((v) => Number.parseInt(v, 10));
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return new Date(Date.UTC(2026, 0, 1));
  }
  return new Date(Date.UTC(y, m - 1, d));
}

function dateKeyUtc(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function defaultScheduleDateTimeInTimeZone(
  nowIso: string,
  timezone: string
): string {
  const baseMs = Date.parse(nowIso);
  const target = new Date(
    (Number.isNaN(baseMs) ? 0 : baseMs) + 24 * 60 * 60 * 1000
  );
  const formatInZone = (tz: string) => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
    }).formatToParts(target);
    const get = (type: string) =>
      parts.find((p) => p.type === type)?.value ?? "00";
    const rawHour = get("hour");
    const hour = rawHour === "24" ? "00" : rawHour;
    return `${get("year")}-${get("month")}-${get("day")}T${hour}:00`;
  };
  try {
    return formatInZone(timezone);
  } catch {
    return formatInZone("UTC");
  }
}

function probeLocalVideoMetadata(file: File): Promise<{
  width: number | null;
  height: number | null;
  durationSec: number | null;
}> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";

    const cleanup = () => {
      URL.revokeObjectURL(objectUrl);
      video.removeAttribute("src");
      video.load();
    };

    const timer = window.setTimeout(() => {
      cleanup();
      resolve({ width: null, height: null, durationSec: null });
    }, 4000);

    video.onloadedmetadata = () => {
      window.clearTimeout(timer);
      const width = video.videoWidth > 0 ? Math.round(video.videoWidth) : null;
      const height =
        video.videoHeight > 0 ? Math.round(video.videoHeight) : null;
      const durationSec =
        Number.isFinite(video.duration) && video.duration > 0
          ? Math.round(video.duration * 10) / 10
          : null;
      cleanup();
      resolve({ width, height, durationSec });
    };

    video.onerror = () => {
      window.clearTimeout(timer);
      cleanup();
      resolve({ width: null, height: null, durationSec: null });
    };

    video.src = objectUrl;
  });
}

function hashtagGuardrailSummary(
  platform: SmmPlatform,
  hashtags: string[]
): { ok: boolean; label: string } {
  const count = hashtags.length;
  if (platform === "tiktok" || platform === "instagram_reels") {
    return {
      ok: count >= 1 && count <= 5,
      label: `${count}/5 max`,
    };
  }
  const hasShorts = hashtags.some((t) => t.toLowerCase() === "shorts");
  return {
    ok: hasShorts && count <= 15,
    label: hasShorts ? `${count} tags (#Shorts included)` : `${count} tags (add #Shorts)`,
  };
}

export function CalendarWorkspace({
  currentUser,
  workspace,
  initialPosts,
  initialCampaigns,
  socialAccounts = [],
  storageStatus,
  initialCampaignId,
  initialPostId,
  initialNowIso,
}: CalendarWorkspaceProps) {
  const canEdit =
    currentUser.role === "workspace_admin" || currentUser.role === "marketer";

  const todayKey = useMemo(
    () => dateKeyInTimeZone(new Date(initialNowIso), workspace.timezone),
    [initialNowIso, workspace.timezone]
  );

  const [posts, setPosts] = useState<CalendarPostItem[]>(initialPosts);
  const [viewMode, setViewMode] = useState<"calendar" | "queue">("calendar");
  const [calendarSpan, setCalendarSpan] = useState<"month" | "week">("month");
  const [anchorDate, setAnchorDate] = useState<Date>(() =>
    parseDateKeyToUtcDate(todayKey)
  );

  // Filters
  const [platformFilter, setPlatformFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [campaignFilter, setCampaignFilter] = useState<string>(initialCampaignId);

  // Active Assisted Publish Kit drawer state
  const [activePostId, setActivePostId] = useState<string | null>(initialPostId);
  const [attachMode, setAttachMode] = useState<"external_url" | "direct_upload">(
    "external_url"
  );
  const [replacingVideo, setReplacingVideo] = useState<boolean>(false);
  const [externalUrlInput, setExternalUrlInput] = useState("");
  const [externalFileNameInput, setExternalFileNameInput] = useState("");
  const [manualSpecConfirmed, setManualSpecConfirmed] = useState(false);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [probedMeta, setProbedMeta] = useState<{
    width: number | null;
    height: number | null;
    durationSec: number | null;
  } | null>(null);

  const [publishedUrlInput, setPublishedUrlInput] = useState("");
  const [drawerBusy, setDrawerBusy] = useState<string | null>(null);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [drawerSuccess, setDrawerSuccess] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // New scheduled post modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [newPlatform, setNewPlatform] = useState<SmmPlatform>("youtube_shorts");
  const [newPublishMode, setNewPublishMode] = useState<
    "assisted_manual" | "api_direct"
  >("assisted_manual");
  const [newTitle, setNewTitle] = useState("");
  const [newCampaignId, setNewCampaignId] = useState(initialCampaignId);
  const [newScheduledFor, setNewScheduledFor] = useState(() =>
    defaultScheduleDateTimeInTimeZone(initialNowIso, workspace.timezone)
  );
  const [newCaption, setNewCaption] = useState("");
  const [newHashtags, setNewHashtags] = useState("#Shorts, #smallbusiness");
  const [newCta, setNewCta] = useState("");
  const [creatingPost, setCreatingPost] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const socialAccountByPlatform = useMemo(
    () => new Map(socialAccounts.map((acc) => [acc.platform, acc])),
    [socialAccounts]
  );

  const activePost = useMemo(
    () => posts.find((p) => p.id === activePostId) ?? null,
    [posts, activePostId]
  );

  useEffect(() => {
    if (!activePostId && !createOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setActivePostId(null);
        setCreateOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activePostId, createOpen]);

  const filteredPosts = useMemo(() => {
    return posts.filter((post) => {
      if (platformFilter !== "all" && post.platform !== platformFilter) {
        return false;
      }
      if (statusFilter !== "all" && post.status !== statusFilter) {
        return false;
      }
      if (campaignFilter && post.campaignId !== campaignFilter) {
        return false;
      }
      return true;
    });
  }, [posts, platformFilter, statusFilter, campaignFilter]);

  const postsByDay = useMemo(() => {
    const map = new Map<string, CalendarPostItem[]>();
    for (const post of filteredPosts) {
      const key = dateKeyInTimeZone(
        new Date(post.scheduledFor),
        workspace.timezone
      );
      const existing = map.get(key) ?? [];
      existing.push(post);
      map.set(key, existing);
    }
    return map;
  }, [filteredPosts, workspace.timezone]);

  const calendarDays = useMemo(() => {
    const days: Array<{ date: Date; inCurrentMonth: boolean }> = [];
    const anchorMonth = anchorDate.getUTCMonth();

    if (calendarSpan === "week") {
      const start = new Date(
        Date.UTC(
          anchorDate.getUTCFullYear(),
          anchorDate.getUTCMonth(),
          anchorDate.getUTCDate() - anchorDate.getUTCDay()
        )
      );
      for (let i = 0; i < 7; i += 1) {
        const d = new Date(
          Date.UTC(
            start.getUTCFullYear(),
            start.getUTCMonth(),
            start.getUTCDate() + i
          )
        );
        days.push({
          date: d,
          inCurrentMonth: d.getUTCMonth() === anchorMonth,
        });
      }
      return days;
    }

    const firstOfMonth = new Date(
      Date.UTC(anchorDate.getUTCFullYear(), anchorDate.getUTCMonth(), 1)
    );
    const startOffset = firstOfMonth.getUTCDay();
    const gridStart = new Date(
      Date.UTC(
        firstOfMonth.getUTCFullYear(),
        firstOfMonth.getUTCMonth(),
        1 - startOffset
      )
    );

    for (let i = 0; i < 42; i += 1) {
      const d = new Date(
        Date.UTC(
          gridStart.getUTCFullYear(),
          gridStart.getUTCMonth(),
          gridStart.getUTCDate() + i
        )
      );
      days.push({
        date: d,
        inCurrentMonth: d.getUTCMonth() === anchorMonth,
      });
    }
    return days;
  }, [anchorDate, calendarSpan]);

  function shiftCalendar(direction: -1 | 1) {
    setAnchorDate((prev) => {
      if (calendarSpan === "week") {
        return new Date(
          Date.UTC(
            prev.getUTCFullYear(),
            prev.getUTCMonth(),
            prev.getUTCDate() + direction * 7
          )
        );
      }
      return new Date(
        Date.UTC(prev.getUTCFullYear(), prev.getUTCMonth() + direction, 1)
      );
    });
  }

  function openPostDrawer(post: CalendarPostItem) {
    setActivePostId(post.id);
    setReplacingVideo(false);
    setAttachMode("external_url");
    setExternalUrlInput("");
    setExternalFileNameInput("");
    setManualSpecConfirmed(false);
    setSelectedFile(null);
    setProbedMeta(null);
    setPublishedUrlInput(post.externalPostUrl ?? "");
    setDrawerError(null);
    setDrawerSuccess(null);
  }

  async function handleCopyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 2000);
    } catch {
      setCopiedKey(key);
    }
  }

  async function handleAttachExternalLink(event: React.FormEvent) {
    event.preventDefault();
    if (!canEdit || !activePost) return;

    setDrawerBusy("attach");
    setDrawerError(null);
    setDrawerSuccess(null);

    try {
      const response = await fetch("/api/v1/media/attach", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storageProvider: "external_url",
          publicUrl: externalUrlInput.trim(),
          fileName: externalFileNameInput.trim() || undefined,
          manualSpecConfirmed,
          platform: activePost.platform,
          scheduledPostId: activePost.id,
        }),
      });

      const body = (await response.json().catch(() => null)) as
        | ({ mediaAsset?: CalendarMediaAsset } & ApiProblemBody)
        | null;

      if (!response.ok || !body?.mediaAsset) {
        setDrawerError(
          readProblemMessage(body, "Unable to attach external video link.")
        );
        return;
      }

      const attached = body.mediaAsset;
      setPosts((prev) =>
        prev.map((post) =>
          post.id === activePost.id
            ? {
                ...post,
                mediaAssetId: attached.id,
                mediaAsset: attached,
                status: post.status === "draft" ? "ready" : post.status,
              }
            : post
        )
      );
      setReplacingVideo(false);
      setExternalUrlInput("");
      setExternalFileNameInput("");
      setDrawerSuccess("Video asset attached to publish kit.");
    } catch {
      setDrawerError("Network error while attaching external link.");
    } finally {
      setDrawerBusy(null);
    }
  }

  async function handleSelectLocalFile(
    event: React.ChangeEvent<HTMLInputElement>
  ) {
    const file = event.target.files?.[0] ?? null;
    setSelectedFile(file);
    setProbedMeta(null);
    if (file) {
      const meta = await probeLocalVideoMetadata(file);
      setProbedMeta(meta);
    }
  }

  async function handleDirectUpload(event: React.FormEvent) {
    event.preventDefault();
    if (!canEdit || !activePost || !selectedFile) return;

    setDrawerBusy("upload");
    setDrawerError(null);
    setDrawerSuccess(null);

    try {
      const mimeType = selectedFile.type || "video/mp4";
      const presignRes = await fetch("/api/v1/media/presign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: selectedFile.name,
          mimeType,
          fileSizeBytes: selectedFile.size,
        }),
      });

      const presignBody = (await presignRes.json().catch(() => null)) as
        | ({
            provider?: "cloudflare_r2" | "local_dev";
            storageKey?: string;
            uploadUrl?: string;
            headers?: Record<string, string>;
          } & ApiProblemBody)
        | null;

      if (
        !presignRes.ok ||
        !presignBody?.uploadUrl ||
        !presignBody.storageKey ||
        !presignBody.provider
      ) {
        setDrawerError(
          readProblemMessage(
            presignBody,
            "Direct upload storage is currently unavailable. Attach an external link instead."
          )
        );
        return;
      }

      const uploadRes = await fetch(presignBody.uploadUrl, {
        method: "PUT",
        headers: presignBody.headers ?? { "Content-Type": mimeType },
        body: selectedFile,
      });

      if (!uploadRes.ok) {
        setDrawerError("Uploading video binary failed. Please try again.");
        return;
      }

      const attachRes = await fetch("/api/v1/media/attach", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storageProvider: presignBody.provider,
          storageKey: presignBody.storageKey,
          fileName: selectedFile.name,
          mimeType,
          fileSizeBytes: selectedFile.size,
          width: probedMeta?.width ?? null,
          height: probedMeta?.height ?? null,
          durationSec: probedMeta?.durationSec ?? null,
          platform: activePost.platform,
          scheduledPostId: activePost.id,
        }),
      });

      const attachBody = (await attachRes.json().catch(() => null)) as
        | ({ mediaAsset?: CalendarMediaAsset } & ApiProblemBody)
        | null;

      if (!attachRes.ok || !attachBody?.mediaAsset) {
        setDrawerError(
          readProblemMessage(
            attachBody,
            "Video uploaded, but linking to post failed."
          )
        );
        return;
      }

      const attached = attachBody.mediaAsset;
      setPosts((prev) =>
        prev.map((post) =>
          post.id === activePost.id
            ? {
                ...post,
                mediaAssetId: attached.id,
                mediaAsset: attached,
                status: post.status === "draft" ? "ready" : post.status,
              }
            : post
        )
      );
      setReplacingVideo(false);
      setSelectedFile(null);
      setProbedMeta(null);
      setDrawerSuccess("Video uploaded and attached to publish kit.");
    } catch {
      setDrawerError("Network error during direct upload.");
    } finally {
      setDrawerBusy(null);
    }
  }

  async function handleMarkPublished(event: React.FormEvent) {
    event.preventDefault();
    if (!canEdit || !activePost) return;

    setDrawerBusy("publish");
    setDrawerError(null);
    setDrawerSuccess(null);

    try {
      const response = await fetch(`/api/v1/posts/${activePost.id}/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          externalPostUrl: publishedUrlInput.trim(),
        }),
      });

      const body = (await response.json().catch(() => null)) as
        | ({
            post?: {
              id: string;
              status: string;
              publishedAt: string | null;
              externalPostId: string | null;
              externalPostUrl: string | null;
            };
          } & ApiProblemBody)
        | null;

      if (!response.ok || !body?.post) {
        setDrawerError(
          readProblemMessage(body, "Unable to mark this post as published.")
        );
        return;
      }

      const updatedPost = body.post;
      setPosts((prev) =>
        prev.map((post) =>
          post.id === activePost.id
            ? {
                ...post,
                status: updatedPost.status,
                publishedAt: updatedPost.publishedAt
                  ? String(updatedPost.publishedAt)
                  : new Date().toISOString(),
                externalPostId: updatedPost.externalPostId,
                externalPostUrl: updatedPost.externalPostUrl,
              }
            : post
        )
      );
      setDrawerSuccess("Post marked as published and ready for analytics.");
    } catch {
      setDrawerError("Network error while marking post as published.");
    } finally {
      setDrawerBusy(null);
    }
  }

  async function handleCreatePost(event: React.FormEvent) {
    event.preventDefault();
    if (!canEdit) return;

    setCreatingPost(true);
    setCreateError(null);

    const parsedDate = new Date(newScheduledFor);
    if (Number.isNaN(parsedDate.getTime())) {
      setCreateError("Select a valid scheduled date and time.");
      setCreatingPost(false);
      return;
    }

    const hashtags = newHashtags
      .split(/[\s,]+/)
      .map((t) => t.trim().replace(/^#+/, ""))
      .filter(Boolean);

    try {
      const response = await fetch("/api/v1/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform: newPlatform,
          publishMode: newPublishMode,
          title: newTitle.trim(),
          campaignId: newCampaignId || null,
          scheduledFor: parsedDate.toISOString(),
          caption: newCaption.trim(),
          hashtags,
          cta: newCta.trim(),
          status: "scheduled",
        }),
      });

      const body = (await response.json().catch(() => null)) as
        | ({ post?: CalendarPostItem } & ApiProblemBody)
        | null;

      if (!response.ok || !body?.post) {
        setCreateError(
          readProblemMessage(body, "Unable to schedule post right now.")
        );
        return;
      }

      const created: CalendarPostItem = {
        ...body.post,
        scheduledFor: String(body.post.scheduledFor),
        publishedAt: body.post.publishedAt ? String(body.post.publishedAt) : null,
        metricSnapshotCount: body.post.metricSnapshotCount ?? 0,
      };

      setPosts((prev) =>
        [...prev, created].sort(
          (a, b) =>
            Date.parse(a.scheduledFor) - Date.parse(b.scheduledFor)
        )
      );
      setCreateOpen(false);
      setNewTitle("");
      setNewCaption("");
      setNewCta("");
      openPostDrawer(created);
    } catch {
      setCreateError("Network error while creating scheduled post.");
    } finally {
      setCreatingPost(false);
    }
  }

  const periodLabel = useMemo(() => {
    if (calendarSpan === "week" && calendarDays.length === 7) {
      const first = calendarDays[0].date;
      const last = calendarDays[6].date;
      const fmt = new Intl.DateTimeFormat("en-US", {
        timeZone: "UTC",
        month: "short",
        day: "numeric",
      });
      return `${fmt.format(first)} – ${fmt.format(last)}, ${last.getUTCFullYear()}`;
    }
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      month: "long",
      year: "numeric",
    }).format(anchorDate);
  }, [anchorDate, calendarSpan, calendarDays]);

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--ink)]">
            Calendar & publish kit
          </h1>
          <p className="mt-1 text-sm text-[var(--ink-secondary)]">
            Plan vertical video drops for {workspace.name}, attach 9:16 assets, copy platform-safe kits, and log live post URLs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!canEdit && (
            <span className="rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)]">
              Read-only viewer mode
            </span>
          )}
          {canEdit && (
            <button
              type="button"
              onClick={() => {
                setCreateError(null);
                setCreateOpen(true);
              }}
              className="btn-primary"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              + New scheduled post
            </button>
          )}
        </div>
      </div>

      {/* Toolbar: View Toggle + Filters */}
      <div className="card-surface flex flex-col gap-3 rounded-xl p-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-1">
            <button
              type="button"
              onClick={() => setViewMode("calendar")}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                viewMode === "calendar"
                  ? "bg-[var(--surface)] text-[var(--ink)] shadow-xs"
                  : "text-[var(--ink-secondary)] hover:text-[var(--ink)]"
              }`}
            >
              <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
              Calendar grid
            </button>
            <button
              type="button"
              onClick={() => setViewMode("queue")}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                viewMode === "queue"
                  ? "bg-[var(--surface)] text-[var(--ink)] shadow-xs"
                  : "text-[var(--ink-secondary)] hover:text-[var(--ink)]"
              }`}
            >
              <List className="h-3.5 w-3.5" aria-hidden="true" />
              Publish queue
            </button>
          </div>

          {viewMode === "calendar" && (
            <div className="flex items-center gap-1.5">
              <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setCalendarSpan("month")}
                  className={`rounded-md px-2.5 py-1 font-medium ${
                    calendarSpan === "month"
                      ? "bg-[var(--surface)] text-[var(--ink)] shadow-xs"
                      : "text-[var(--ink-secondary)]"
                  }`}
                >
                  Month
                </button>
                <button
                  type="button"
                  onClick={() => setCalendarSpan("week")}
                  className={`rounded-md px-2.5 py-1 font-medium ${
                    calendarSpan === "week"
                      ? "bg-[var(--surface)] text-[var(--ink)] shadow-xs"
                      : "text-[var(--ink-secondary)]"
                  }`}
                >
                  Week
                </button>
              </div>

              <button
                type="button"
                onClick={() => shiftCalendar(-1)}
                aria-label="Previous period"
                className="btn-secondary p-1.5"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setAnchorDate(parseDateKeyToUtcDate(todayKey))}
                className="btn-secondary py-1.5 px-2.5 text-xs"
              >
                Today
              </button>
              <button
                type="button"
                onClick={() => shiftCalendar(1)}
                aria-label="Next period"
                className="btn-secondary p-1.5"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
              <span className="ml-1 text-sm font-semibold text-[var(--ink)]">
                {periodLabel}
              </span>
            </div>
          )}
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-2">
          <div>
            <label htmlFor="calendar-platform-filter" className="sr-only">
              Filter by platform
            </label>
            <select
              id="calendar-platform-filter"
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
            <label htmlFor="calendar-status-filter" className="sr-only">
              Filter by status
            </label>
            <select
              id="calendar-status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="input-field w-auto py-1.5 text-xs"
            >
              <option value="all">All statuses</option>
              <option value="scheduled">Scheduled</option>
              <option value="ready">Ready</option>
              <option value="draft">Draft</option>
              <option value="published">Published</option>
            </select>
          </div>

          <div>
            <label htmlFor="calendar-campaign-filter" className="sr-only">
              Filter by campaign
            </label>
            <select
              id="calendar-campaign-filter"
              value={campaignFilter}
              onChange={(e) => setCampaignFilter(e.target.value)}
              className="input-field w-auto py-1.5 text-xs max-w-[200px]"
            >
              <option value="">All campaigns</option>
              {initialCampaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Main Content: Calendar Grid OR Publish Queue */}
      {viewMode === "calendar" ? (
        <section
          aria-label="Publishing calendar grid"
          className="card-surface overflow-hidden rounded-xl"
        >
          <div className="grid grid-cols-7 border-b border-[var(--border)] bg-[var(--canvas)] text-center text-xs font-medium text-[var(--ink-secondary)]">
            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => (
              <div key={day} className="py-2.5">
                {day}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 divide-x divide-y divide-[var(--border)]">
            {calendarDays.map(({ date, inCurrentMonth }) => {
              const key = dateKeyUtc(date);
              const dayPosts = postsByDay.get(key) ?? [];
              const isToday = key === todayKey;

              return (
                <div
                  key={key}
                  className={`min-h-[118px] p-2 ${
                    inCurrentMonth
                      ? "bg-[var(--surface)]"
                      : "bg-[var(--canvas)]/60"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span
                      className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs tabular-nums ${
                        isToday
                          ? "bg-[var(--accent)] font-semibold text-white"
                          : inCurrentMonth
                            ? "font-medium text-[var(--ink)]"
                            : "text-[var(--ink-muted)]"
                      }`}
                    >
                      {date.getUTCDate()}
                    </span>
                    {dayPosts.length > 0 && (
                      <span className="font-mono text-[10px] text-[var(--ink-muted)]">
                        {dayPosts.length}
                      </span>
                    )}
                  </div>

                  <div className="mt-1.5 space-y-1">
                    {dayPosts.map((post) => {
                      const badge =
                        STATUS_BADGES[post.status] ?? STATUS_BADGES.scheduled;
                      return (
                        <button
                          key={post.id}
                          type="button"
                          onClick={() => openPostDrawer(post)}
                          className="w-full rounded-md border border-[var(--border)] bg-[var(--canvas)] px-2 py-1 text-left transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/50"
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="truncate text-[10px] font-medium text-[var(--ink-secondary)]">
                              {PLATFORM_LABELS[post.platform]}
                            </span>
                            <span
                              className={`shrink-0 rounded-full border px-1.5 text-[9px] font-medium ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate text-xs font-medium text-[var(--ink)]">
                            {post.title}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : (
        <section
          aria-label="Publish queue"
          className="card-surface overflow-hidden rounded-xl"
        >
          {filteredPosts.length === 0 ? (
            <div className="px-6 py-14 text-center">
              <Film
                className="mx-auto h-8 w-8 text-[var(--ink-muted)]"
                aria-hidden="true"
              />
              <h2 className="mt-3 text-base font-semibold text-[var(--ink)]">
                No scheduled posts in queue
              </h2>
              <p className="mt-1 text-sm text-[var(--ink-secondary)]">
                Schedule an approved brief from AI Post Studio or create a post directly here.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-[var(--border)]">
              {filteredPosts.map((post) => {
                const badge =
                  STATUS_BADGES[post.status] ?? STATUS_BADGES.scheduled;
                const guardrail = hashtagGuardrailSummary(
                  post.platform,
                  post.hashtags
                );

                return (
                  <li key={post.id}>
                    <button
                      type="button"
                      onClick={() => openPostDrawer(post)}
                      className="flex w-full flex-col gap-2 px-5 py-4 text-left transition-colors hover:bg-[var(--canvas)] sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-0.5 text-xs font-medium text-[var(--ink)]">
                            {PLATFORM_LABELS[post.platform]}
                          </span>
                          <span
                            className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                          {post.mediaAsset ? (
                            <span className="rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2 py-0.5 text-xs text-[var(--accent)]">
                              Video attached
                            </span>
                          ) : (
                            <span className="rounded-full border border-[#f2dca8] bg-[#fdf4e3] px-2 py-0.5 text-xs text-[#9a5b09]">
                              Needs video
                            </span>
                          )}
                          <span className="font-mono text-xs text-[var(--ink-muted)]">
                            {guardrail.label}
                          </span>
                        </div>

                        <p className="text-sm font-semibold text-[var(--ink)]">
                          {post.title}
                        </p>
                        {post.campaign && (
                          <p className="text-xs text-[var(--ink-secondary)]">
                            Campaign: {post.campaign.name} (
                            <span className="font-mono">
                              {post.campaign.utmCampaign}
                            </span>
                            )
                          </p>
                        )}
                      </div>

                      <div className="shrink-0 text-left sm:text-right">
                        <p className="text-xs font-medium tabular-nums text-[var(--ink)]">
                          {formatDateTime(post.scheduledFor, workspace.timezone)}
                        </p>
                        <p className="mt-0.5 text-xs text-[var(--accent)]">
                          Open publish kit
                        </p>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* Ready to post — Assisted Publish Kit Slide-Over Drawer */}
      {activePost && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#171918]/40 backdrop-blur-[1px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setActivePostId(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="publish-kit-drawer-title"
            className="flex h-full w-full max-w-xl flex-col bg-[var(--surface)] shadow-xl"
          >
            {/* Drawer Header */}
            <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] px-6 py-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--accent)]">
                    Ready to post
                  </span>
                  <span className="rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-0.5 text-xs font-medium text-[var(--ink)]">
                    {PLATFORM_LABELS[activePost.platform]}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-xs font-medium ${(STATUS_BADGES[activePost.status] ?? STATUS_BADGES.scheduled).className}`}
                  >
                    {(STATUS_BADGES[activePost.status] ?? STATUS_BADGES.scheduled).label}
                  </span>
                </div>
                <h2
                  id="publish-kit-drawer-title"
                  className="mt-1.5 text-lg font-semibold text-[var(--ink)]"
                >
                  Ready to post — {activePost.title}
                </h2>
                <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                  Scheduled for {formatDateTime(activePost.scheduledFor, workspace.timezone)}
                  {activePost.campaign
                    ? ` · utm_campaign=${activePost.campaign.utmCampaign}`
                    : ""}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActivePostId(null)}
                aria-label="Close drawer"
                className="rounded-lg p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            {/* Drawer Body */}
            <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
              {drawerError && (
                <div
                  role="alert"
                  className="rounded-lg border border-[#e7b4b4] bg-[#fdf2f2] px-3.5 py-2.5 text-sm text-[#9b1c1c]"
                >
                  {drawerError}
                </div>
              )}

              {drawerSuccess && (
                <div
                  role="status"
                  className="rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3.5 py-2.5 text-sm text-[var(--accent)]"
                >
                  {drawerSuccess}
                </div>
              )}

              {/* 1. Video Attachment & Spec Preview */}
              <section className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--canvas)] p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[var(--ink)]">
                    1. Vertical 9:16 video asset
                  </h3>
                  {activePost.mediaAsset && canEdit && (
                    <button
                      type="button"
                      onClick={() => setReplacingVideo((prev) => !prev)}
                      className="text-xs font-medium text-[var(--accent)] hover:underline"
                    >
                      {replacingVideo ? "Cancel replace" : "Replace video"}
                    </button>
                  )}
                </div>

                {activePost.mediaAsset && !replacingVideo ? (
                  <div className="space-y-3">
                    {isDirectVideoMedia(activePost.mediaAsset) &&
                    isSafeMediaHref(activePost.mediaAsset.publicUrl) ? (
                      <div className="space-y-2.5">
                        <div className="mx-auto max-w-[220px] overflow-hidden rounded-xl border border-[var(--border-strong)] bg-black">
                          <video
                            controls
                            playsInline
                            preload="metadata"
                            src={activePost.mediaAsset.publicUrl}
                            className="aspect-[9/16] w-full object-contain"
                          />
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-[var(--ink)] truncate">
                            {activePost.mediaAsset.fileName || "vertical-video.mp4"}
                          </span>
                          <a
                            href={activePost.mediaAsset.publicUrl}
                            download={activePost.mediaAsset.fileName || "video.mp4"}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn-secondary py-1.5 text-xs"
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden="true" />
                            Download MP4
                          </a>
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3.5">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <p className="text-sm font-medium text-[var(--ink)] truncate">
                              {activePost.mediaAsset.fileName ||
                                "External video asset"}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5 text-xs">
                              <span className="rounded border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                                {activePost.mediaAsset.aspectRatio || "9:16"}
                              </span>
                              <span
                                className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium ${
                                  activePost.mediaAsset.specCheckMode ===
                                  "manual_confirmed"
                                    ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "border-[#f2dca8] bg-[#fdf4e3] text-[#9a5b09]"
                                }`}
                              >
                                {activePost.mediaAsset.specCheckMode ===
                                "manual_confirmed"
                                  ? "Manual 9:16 confirmed"
                                  : "External viewer link"}
                              </span>
                            </div>
                          </div>
                          {isSafeHttpUrl(activePost.mediaAsset.publicUrl) && (
                            <a
                              href={activePost.mediaAsset.publicUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="btn-primary shrink-0 py-1.5 text-xs"
                            >
                              <ExternalLink
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                              Open external video
                            </a>
                          )}
                        </div>
                      </div>
                    )}

                    {activePost.mediaAsset.specWarnings.length > 0 && (
                      <ul className="space-y-1 rounded-lg border border-[#f2dca8] bg-[#fdf4e3] p-2.5 text-xs text-[#9a5b09]">
                        {activePost.mediaAsset.specWarnings.map((w, idx) => (
                          <li key={idx} className="flex items-start gap-1.5">
                            <AlertTriangle
                              className="mt-0.5 h-3.5 w-3.5 shrink-0"
                              aria-hidden="true"
                            />
                            <span>{w}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : canEdit ? (
                  <div className="space-y-3">
                    <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5 text-xs">
                      <button
                        type="button"
                        onClick={() => setAttachMode("external_url")}
                        className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium ${
                          attachMode === "external_url"
                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "text-[var(--ink-secondary)]"
                        }`}
                      >
                        <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                        External link
                      </button>
                      <button
                        type="button"
                        onClick={() => setAttachMode("direct_upload")}
                        className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium ${
                          attachMode === "direct_upload"
                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "text-[var(--ink-secondary)]"
                        }`}
                      >
                        <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                        Direct upload
                      </button>
                    </div>

                    {attachMode === "external_url" ? (
                      <form
                        onSubmit={handleAttachExternalLink}
                        className="space-y-3"
                      >
                        <div>
                          <label
                            htmlFor="attach-video-url"
                            className="block text-xs font-medium text-[var(--ink-secondary)]"
                          >
                            Video URL
                          </label>
                          <input
                            id="attach-video-url"
                            type="url"
                            required
                            value={externalUrlInput}
                            onChange={(e) => setExternalUrlInput(e.target.value)}
                            placeholder="https://drive.google.com/file/d/.../view or direct .mp4"
                            className="input-field mt-1 text-xs"
                          />
                        </div>

                        <div>
                          <label
                            htmlFor="attach-video-filename"
                            className="block text-xs font-medium text-[var(--ink-secondary)]"
                          >
                            File name (optional)
                          </label>
                          <input
                            id="attach-video-filename"
                            type="text"
                            value={externalFileNameInput}
                            onChange={(e) =>
                              setExternalFileNameInput(e.target.value)
                            }
                            placeholder="spring-hook-v1.mp4"
                            className="input-field mt-1 text-xs"
                          />
                        </div>

                        <label className="flex items-start gap-2 text-xs text-[var(--ink-secondary)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={manualSpecConfirmed}
                            onChange={(e) =>
                              setManualSpecConfirmed(e.target.checked)
                            }
                            className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
                          />
                          <span>
                            I confirm this video is vertical 9:16 (1080×1920) and within platform duration limits.
                          </span>
                        </label>

                        <button
                          type="submit"
                          disabled={drawerBusy !== null}
                          className="btn-primary text-xs"
                        >
                          {drawerBusy === "attach"
                            ? "Attaching..."
                            : "Attach video link"}
                        </button>
                      </form>
                    ) : (
                      <form
                        onSubmit={handleDirectUpload}
                        className="space-y-3"
                      >
                        {!storageStatus.directUploadAvailable && (
                          <p className="rounded-lg border border-[#f2dca8] bg-[#fdf4e3] p-2.5 text-xs text-[#9a5b09]">
                            Direct object storage is not configured in this environment. Switch to External link to attach Google Drive, Dropbox, Loom, or MP4 links.
                          </p>
                        )}
                        <div>
                          <label
                            htmlFor="direct-video-file"
                            className="block text-xs font-medium text-[var(--ink-secondary)]"
                          >
                            Select MP4, MOV, or WebM video (max 100 MB)
                          </label>
                          <input
                            id="direct-video-file"
                            type="file"
                            accept="video/mp4,video/quicktime,video/webm"
                            onChange={handleSelectLocalFile}
                            disabled={!storageStatus.directUploadAvailable}
                            className="input-field mt-1 text-xs"
                          />
                        </div>
                        {probedMeta && (
                          <p className="font-mono text-xs text-[var(--ink-secondary)]">
                            Detected:{" "}
                            {probedMeta.width && probedMeta.height
                              ? `${probedMeta.width}×${probedMeta.height}`
                              : "dimensions pending"}{" "}
                            {probedMeta.durationSec
                              ? `· ${probedMeta.durationSec}s`
                              : ""}
                          </p>
                        )}
                        <button
                          type="submit"
                          disabled={
                            drawerBusy !== null ||
                            !selectedFile ||
                            !storageStatus.directUploadAvailable
                          }
                          className="btn-primary text-xs"
                        >
                          {drawerBusy === "upload"
                            ? "Uploading..."
                            : "Upload and attach video"}
                        </button>
                      </form>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-[var(--ink-muted)]">
                    No vertical video attached yet.
                  </p>
                )}
              </section>

              {/* Phase 2: Direct Auto-Publish Controls & Pre-flight Readiness */}
              <DirectPublishControls
                post={activePost}
                account={socialAccountByPlatform.get(activePost.platform) ?? null}
                canEdit={canEdit}
                onPostUpdated={(updated) => {
                  setPosts((prev) =>
                    prev.map((p) =>
                      p.id === updated.id
                        ? {
                            ...p,
                            ...updated,
                            scheduledFor: String(updated.scheduledFor),
                            publishedAt: updated.publishedAt
                              ? String(updated.publishedAt)
                              : null,
                          }
                        : p
                    )
                  );
                }}
              />

              {/* 2. Copy-Ready Publish Kit */}
              <section className="space-y-3.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[var(--ink)]">
                    2. Copy-ready publish kit
                  </h3>
                  <a
                    href={PLATFORM_UPLOAD_LINKS[activePost.platform].url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline"
                  >
                    {PLATFORM_UPLOAD_LINKS[activePost.platform].label}
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                </div>

                {/* Title block */}
                <div className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--ink-secondary)]">
                      Title
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopyText("title", activePost.title)
                      }
                      className="btn-secondary py-1 px-2 text-xs"
                    >
                      {copiedKey === "title" ? (
                        <>
                          <Check className="h-3 w-3" aria-hidden="true" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" aria-hidden="true" />
                          Copy title
                        </>
                      )}
                    </button>
                  </div>
                  <p className="mt-1.5 text-sm text-[var(--ink)]">
                    {activePost.title}
                  </p>
                </div>

                {/* Caption & CTA block */}
                <div className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--ink-secondary)]">
                      Caption & CTA
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void handleCopyText(
                          "caption",
                          [activePost.caption, activePost.cta]
                            .filter(Boolean)
                            .join("\n\n")
                        )
                      }
                      className="btn-secondary py-1 px-2 text-xs"
                    >
                      {copiedKey === "caption" ? (
                        <>
                          <Check className="h-3 w-3" aria-hidden="true" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" aria-hidden="true" />
                          Copy caption
                        </>
                      )}
                    </button>
                  </div>
                  <p className="mt-1.5 whitespace-pre-wrap text-sm text-[var(--ink)]">
                    {activePost.caption || "No caption entered."}
                  </p>
                  {activePost.cta && (
                    <p className="mt-1.5 text-xs font-medium text-[var(--accent)]">
                      CTA: {activePost.cta}
                    </p>
                  )}
                </div>

                {/* Hashtags block with live platform limit indicator */}
                {(() => {
                  const formattedTags = activePost.hashtags
                    .map((t) => `#${t.replace(/^#+/, "")}`)
                    .join(" ");
                  const guardrail = hashtagGuardrailSummary(
                    activePost.platform,
                    activePost.hashtags
                  );
                  return (
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-[var(--ink-secondary)]">
                            Hashtags
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium ${
                              guardrail.ok
                                ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "border-[#f2dca8] bg-[#fdf4e3] text-[#9a5b09]"
                            }`}
                          >
                            {guardrail.label}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopyText("hashtags", formattedTags)
                          }
                          className="btn-secondary py-1 px-2 text-xs"
                        >
                          {copiedKey === "hashtags" ? (
                            <>
                              <Check className="h-3 w-3" aria-hidden="true" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" aria-hidden="true" />
                              Copy hashtags
                            </>
                          )}
                        </button>
                      </div>
                      <p className="mt-1.5 font-mono text-xs text-[var(--ink)]">
                        {formattedTags || "No hashtags configured."}
                      </p>
                    </div>
                  );
                })()}
              </section>

              {/* 3. Mark as Published */}
              <section className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--canvas)] p-4">
                <h3 className="text-sm font-semibold text-[var(--ink)]">
                  3. Confirm live publish
                </h3>

                {activePost.status === "published" ? (
                  <div className="space-y-2 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] p-3.5 text-sm text-[var(--accent)]">
                    <div className="flex items-center gap-2 font-semibold">
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      Published
                      {activePost.publishedAt
                        ? ` on ${formatDateTime(activePost.publishedAt, workspace.timezone)}`
                        : ""}
                    </div>
                    {activePost.externalPostId && (
                      <p className="font-mono text-xs">
                        External ID: {activePost.externalPostId}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
                      {isSafeHttpUrl(activePost.externalPostUrl) && (
                        <a
                          href={activePost.externalPostUrl!}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-medium underline"
                        >
                          View live post
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        </a>
                      )}
                      <Link
                        href="/activity"
                        className="font-medium underline"
                      >
                        Track in Post Activity
                      </Link>
                    </div>
                  </div>
                ) : canEdit ? (
                  <form onSubmit={handleMarkPublished} className="space-y-3">
                    <div>
                      <label
                        htmlFor="published-post-url-input"
                        className="block text-xs font-medium text-[var(--ink-secondary)]"
                      >
                        Published post URL
                      </label>
                      <input
                        id="published-post-url-input"
                        type="url"
                        required
                        value={publishedUrlInput}
                        onChange={(e) => setPublishedUrlInput(e.target.value)}
                        placeholder={
                          activePost.platform === "youtube_shorts"
                            ? "https://youtube.com/shorts/..."
                            : activePost.platform === "tiktok"
                              ? "https://www.tiktok.com/@brand/video/..."
                              : "https://www.instagram.com/reel/..."
                        }
                        className="input-field mt-1 text-xs"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={drawerBusy !== null}
                      className="btn-primary"
                    >
                      <Send className="h-4 w-4" aria-hidden="true" />
                      {drawerBusy === "publish"
                        ? "Recording publish..."
                        : "Mark published"}
                    </button>
                  </form>
                ) : (
                  <p className="text-xs text-[var(--ink-muted)]">
                    Not yet marked as published.
                  </p>
                )}
              </section>
            </div>
          </div>
        </div>
      )}

      {/* Create New Scheduled Post Drawer */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#171918]/40 backdrop-blur-[1px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setCreateOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-post-drawer-title"
            className="flex h-full w-full max-w-lg flex-col bg-[var(--surface)] shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] px-6 py-4">
              <h2
                id="create-post-drawer-title"
                className="text-lg font-semibold text-[var(--ink)]"
              >
                New scheduled post
              </h2>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                aria-label="Close dialog"
                className="rounded-lg p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <form
              onSubmit={handleCreatePost}
              className="flex flex-1 flex-col overflow-y-auto px-6 py-5"
            >
              <div className="space-y-4">
                {createError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-[#e7b4b4] bg-[#fdf2f2] px-3.5 py-2.5 text-sm text-[#9b1c1c]"
                  >
                    {createError}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="new-post-platform"
                      className="block text-sm font-medium text-[var(--ink)]"
                    >
                      Platform
                    </label>
                    <select
                      id="new-post-platform"
                      value={newPlatform}
                      onChange={(e) =>
                        setNewPlatform(e.target.value as SmmPlatform)
                      }
                      className="input-field mt-1.5"
                    >
                      <option value="youtube_shorts">YouTube Shorts</option>
                      <option value="tiktok">TikTok</option>
                      <option value="instagram_reels">Instagram Reels</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="new-post-scheduled-for"
                      className="block text-sm font-medium text-[var(--ink)]"
                    >
                      Scheduled time
                    </label>
                    <input
                      id="new-post-scheduled-for"
                      type="datetime-local"
                      required
                      value={newScheduledFor}
                      onChange={(e) => setNewScheduledFor(e.target.value)}
                      className="input-field mt-1.5"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="new-post-publish-mode"
                    className="block text-sm font-medium text-[var(--ink)]"
                  >
                    Publishing mode
                  </label>
                  <select
                    id="new-post-publish-mode"
                    value={newPublishMode}
                    onChange={(e) =>
                      setNewPublishMode(
                        e.target.value as "assisted_manual" | "api_direct"
                      )
                    }
                    className="input-field mt-1.5"
                  >
                    <option value="assisted_manual">
                      Assisted manual (copy-ready publish kit)
                    </option>
                    <option value="api_direct">
                      Direct auto-publish (via connected account)
                    </option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="new-post-title"
                    className="block text-sm font-medium text-[var(--ink)]"
                  >
                    Post title
                  </label>
                  <input
                    id="new-post-title"
                    type="text"
                    required
                    minLength={2}
                    maxLength={200}
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder="3-second booking turnaround demo"
                    className="input-field mt-1.5"
                  />
                </div>

                <div>
                  <label
                    htmlFor="new-post-campaign"
                    className="block text-sm font-medium text-[var(--ink)]"
                  >
                    Campaign (optional)
                  </label>
                  <select
                    id="new-post-campaign"
                    value={newCampaignId}
                    onChange={(e) => setNewCampaignId(e.target.value)}
                    className="input-field mt-1.5"
                  >
                    <option value="">None</option>
                    {initialCampaigns.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="new-post-caption"
                    className="block text-sm font-medium text-[var(--ink)]"
                  >
                    Caption
                  </label>
                  <textarea
                    id="new-post-caption"
                    rows={3}
                    value={newCaption}
                    onChange={(e) => setNewCaption(e.target.value)}
                    className="input-field mt-1.5"
                  />
                </div>

                <div>
                  <label
                    htmlFor="new-post-hashtags"
                    className="block text-sm font-medium text-[var(--ink)]"
                  >
                    Hashtags
                  </label>
                  <input
                    id="new-post-hashtags"
                    type="text"
                    value={newHashtags}
                    onChange={(e) => setNewHashtags(e.target.value)}
                    className="input-field mt-1.5 font-mono text-xs"
                  />
                </div>

                <div>
                  <label
                    htmlFor="new-post-cta"
                    className="block text-sm font-medium text-[var(--ink)]"
                  >
                    Call to action (optional)
                  </label>
                  <input
                    id="new-post-cta"
                    type="text"
                    value={newCta}
                    onChange={(e) => setNewCta(e.target.value)}
                    placeholder="Link in bio for a 5-minute workflow walkthrough"
                    className="input-field mt-1.5"
                  />
                </div>
              </div>

              <div className="mt-6 flex items-center justify-end gap-2.5 border-t border-[var(--border)] pt-4">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="btn-secondary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingPost}
                  className="btn-primary"
                >
                  {creatingPost ? "Scheduling..." : "Schedule post"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
