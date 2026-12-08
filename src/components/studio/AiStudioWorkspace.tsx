"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CalendarPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Film,
  Layers,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import type { SmmRole } from "@/lib/smm/auth";
import type {
  HashtagValidationResult,
  HiggsfieldPrompt,
  RecommendationStatus,
  ScriptBeat,
  SmmPlatform,
  WorkspaceAiQuotaStatus,
} from "@/lib/smm/post-studio";

export interface StudioCampaignOption {
  id: string;
  name: string;
  utmCampaign: string;
  status: string;
}

export interface StudioTrendOption {
  id: string;
  title: string;
  source: string;
  velocityScore: number;
}

export interface StudioHashtagOption {
  id: string;
  tag: string;
  velocityScore: number;
}

export interface StudioBriefItem {
  id: string;
  campaignId: string | null;
  campaign: { id: string; name: string; utmCampaign: string } | null;
  trendSignalId: string | null;
  trendSignal: {
    id: string;
    title: string;
    source: string;
    velocityScore: number;
  } | null;
  trackedHashtagId: string | null;
  trackedHashtag: { id: string; tag: string; velocityScore: number } | null;
  platform: SmmPlatform;
  title: string;
  hook: string;
  scriptBeats: ScriptBeat[];
  caption: string;
  hashtags: string[];
  hashtagValidation: HashtagValidationResult;
  cta: string;
  estimatedDurationSec: number;
  suggestedPostTime: string;
  higgsfieldPrompt: HiggsfieldPrompt;
  confidenceScore: number;
  aiModel: string;
  status: RecommendationStatus;
  reviewedAt: string | null;
  createdAt: string;
  scheduledPostCount: number;
}

export interface AiStudioWorkspaceProps {
  currentUser: {
    id: string;
    name: string;
    role: SmmRole;
  };
  workspace: {
    id: string;
    name: string;
    brandVoice: string;
    timezone: string;
  };
  initialRecommendations: StudioBriefItem[];
  initialCampaigns: StudioCampaignOption[];
  initialTrends: StudioTrendOption[];
  initialHashtags: StudioHashtagOption[];
  initialAiProvider: {
    provider: "gemini" | "deterministic_fallback";
    configured: boolean;
    model: string;
  };
  initialAiQuota: WorkspaceAiQuotaStatus;
  initialSeed: {
    trendId: string;
    hashtagId: string;
    campaignId: string;
    clusterHashtags: string[];
  };
  initialNowIso: string;
}

interface ApiProblemBody {
  detail?: string;
  validation_errors?: Array<{ field?: string; reason?: string }>;
}

const PLATFORM_META: Array<{
  id: SmmPlatform;
  label: string;
  shortLabel: string;
  maxRecommendedTags: number;
}> = [
  {
    id: "youtube_shorts",
    label: "YouTube Shorts",
    shortLabel: "Shorts",
    maxRecommendedTags: 15,
  },
  {
    id: "tiktok",
    label: "TikTok",
    shortLabel: "TikTok",
    maxRecommendedTags: 5,
  },
  {
    id: "instagram_reels",
    label: "Instagram Reels",
    shortLabel: "Reels",
    maxRecommendedTags: 5,
  },
];

const STATUS_STYLES: Record<
  RecommendationStatus,
  { label: string; className: string }
> = {
  pending_review: {
    label: "Pending review",
    className: "bg-[#fdf4e3] text-[#9a5b09] border-[#f2dca8]",
  },
  approved: {
    label: "Approved",
    className:
      "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)]",
  },
  rejected: {
    label: "Rejected",
    className: "bg-[#fdf2f2] text-[#9b1c1c] border-[#e7b4b4]",
  },
  scheduled: {
    label: "Scheduled",
    className: "bg-[#e8f0fe] text-[#1e40af] border-[#bfdbfe]",
  },
};

function readProblemMessage(body: ApiProblemBody | null, fallback: string): string {
  return body?.validation_errors?.[0]?.reason || body?.detail || fallback;
}

function parseHashtagInput(raw: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const token of raw.split(/[\s,]+/)) {
    const cleaned = token.trim().replace(/^#+/, "").replace(/[^a-zA-Z0-9]/g, "");
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(key === "shorts" ? "Shorts" : key);
    }
  }
  return result;
}

function evaluateClientHashtagGuardrail(
  platform: SmmPlatform,
  hashtags: string[]
): {
  valid: boolean;
  count: number;
  badgeText: string;
  warnings: string[];
} {
  const lowerSet = new Set(hashtags.map((t) => t.toLowerCase()));
  const count = hashtags.length;
  const warnings: string[] = [];

  if (count === 0) {
    warnings.push("Add at least 1 relevant hashtag for short-form discovery.");
  }

  if (platform === "tiktok" || platform === "instagram_reels") {
    const label = platform === "tiktok" ? "TikTok" : "Instagram Reels";
    if (count > 5) {
      warnings.push(
        `${label} enforces a 5-hashtag limit (${count} tags). Trim to the 5 strongest niche tags.`
      );
    }
    return {
      valid: warnings.length === 0,
      count,
      badgeText:
        count > 5
          ? `2026 guardrail warning: ${count}/5 max`
          : `2026 guardrail passed: ${count}/5 max`,
      warnings,
    };
  }

  const hasShorts = lowerSet.has("shorts");
  if (!hasShorts) {
    warnings.push(
      'YouTube Shorts briefs should include "#Shorts" to maximize Shorts shelf discovery.'
    );
  }
  if (count > 15) {
    warnings.push(
      `YouTube Shorts penalizes over-tagging above 15 hashtags (${count} tags).`
    );
  }

  return {
    valid: warnings.length === 0,
    count,
    badgeText:
      warnings.length === 0
        ? `2026 guardrail passed: #Shorts included (${count}/5 ideal)`
        : `2026 guardrail warning: ${!hasShorts ? "missing #Shorts" : `${count}/15 max`}`,
    warnings,
  };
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

function normalizeServerBrief(raw: Record<string, unknown>): StudioBriefItem {
  const r = raw as unknown as StudioBriefItem;
  return {
    ...r,
    reviewedAt: r.reviewedAt ? String(r.reviewedAt) : null,
    createdAt: r.createdAt ? String(r.createdAt) : new Date().toISOString(),
    scheduledPostCount:
      typeof r.scheduledPostCount === "number" ? r.scheduledPostCount : 0,
  };
}

export function AiStudioWorkspace({
  currentUser,
  workspace,
  initialRecommendations,
  initialCampaigns,
  initialTrends,
  initialHashtags,
  initialAiProvider,
  initialAiQuota,
  initialSeed,
  initialNowIso,
}: AiStudioWorkspaceProps) {
  const canEdit =
    currentUser.role === "workspace_admin" || currentUser.role === "marketer";

  const [briefs, setBriefs] = useState<StudioBriefItem[]>(
    initialRecommendations
  );
  const [aiQuota, setAiQuota] = useState<WorkspaceAiQuotaStatus>(initialAiQuota);
  const [statusFilter, setStatusFilter] = useState<string>("all");

  // Generator form state (pre-populated from /trends or /campaigns deep-links)
  const [genPlatform, setGenPlatform] = useState<SmmPlatform>("youtube_shorts");
  const [genCampaignId, setGenCampaignId] = useState<string>(
    initialSeed.campaignId
  );
  const [genTrendId, setGenTrendId] = useState<string>(initialSeed.trendId);
  const [genHashtagId, setGenHashtagId] = useState<string>(
    initialSeed.hashtagId
  );
  const [genClusterTags, setGenClusterTags] = useState<string[]>(
    initialSeed.clusterHashtags
  );
  const [genTopic, setGenTopic] = useState<string>("");
  const [genInstructions, setGenInstructions] = useState<string>("");
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);

  // Active brief editor draft state
  const firstBrief = initialRecommendations[0] ?? null;
  const [selectedBriefId, setSelectedBriefId] = useState<string | null>(
    firstBrief?.id ?? null
  );
  const [draftPlatform, setDraftPlatform] = useState<SmmPlatform>(
    firstBrief?.platform ?? "youtube_shorts"
  );
  const [draftCampaignId, setDraftCampaignId] = useState<string>(
    firstBrief?.campaignId ?? ""
  );
  const [draftTitle, setDraftTitle] = useState<string>(firstBrief?.title ?? "");
  const [draftHook, setDraftHook] = useState<string>(firstBrief?.hook ?? "");
  const [draftBeats, setDraftBeats] = useState<ScriptBeat[]>(
    firstBrief?.scriptBeats ?? []
  );
  const [draftCaption, setDraftCaption] = useState<string>(
    firstBrief?.caption ?? ""
  );
  const [draftHashtagsText, setDraftHashtagsText] = useState<string>(
    firstBrief
      ? firstBrief.hashtags.map((t) => `#${t.replace(/^#+/, "")}`).join(", ")
      : ""
  );
  const [draftCta, setDraftCta] = useState<string>(firstBrief?.cta ?? "");
  const [draftDuration, setDraftDuration] = useState<number>(
    firstBrief?.estimatedDurationSec ?? 45
  );
  const [draftPostTime, setDraftPostTime] = useState<string>(
    firstBrief?.suggestedPostTime ?? "Tue / Thu 11:30 AM"
  );

  // Storyboard & Phase 3 Higgsfield UI state
  const [previewBeatIndex, setPreviewBeatIndex] = useState<number>(0);
  const [higgsfieldOpen, setHiggsfieldOpen] = useState<boolean>(false);
  const [copiedHiggsfield, setCopiedHiggsfield] = useState<boolean>(false);

  // Schedule & mutation feedback state
  const [scheduleDateTime, setScheduleDateTime] = useState<string>(() =>
    defaultScheduleDateTimeInTimeZone(initialNowIso, workspace.timezone)
  );
  const [mutating, setMutating] = useState<string | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [editorSuccess, setEditorSuccess] = useState<string | null>(null);

  const selectedBrief = useMemo(
    () => briefs.find((b) => b.id === selectedBriefId) ?? null,
    [briefs, selectedBriefId]
  );

  const filteredBriefs = useMemo(() => {
    if (statusFilter === "all") return briefs;
    return briefs.filter((b) => b.status === statusFilter);
  }, [briefs, statusFilter]);

  const parsedDraftHashtags = useMemo(
    () => parseHashtagInput(draftHashtagsText),
    [draftHashtagsText]
  );

  const liveGuardrail = useMemo(
    () => evaluateClientHashtagGuardrail(draftPlatform, parsedDraftHashtags),
    [draftPlatform, parsedDraftHashtags]
  );

  function loadBriefIntoEditor(brief: StudioBriefItem) {
    setSelectedBriefId(brief.id);
    setDraftPlatform(brief.platform);
    setDraftCampaignId(brief.campaignId ?? "");
    setDraftTitle(brief.title);
    setDraftHook(brief.hook);
    setDraftBeats(brief.scriptBeats);
    setDraftCaption(brief.caption);
    setDraftHashtagsText(
      brief.hashtags.map((t) => `#${t.replace(/^#+/, "")}`).join(", ")
    );
    setDraftCta(brief.cta);
    setDraftDuration(brief.estimatedDurationSec);
    setDraftPostTime(brief.suggestedPostTime);
    setPreviewBeatIndex(0);
    setEditorError(null);
    setEditorSuccess(null);
  }

  async function handleGenerateBrief(event: React.FormEvent) {
    event.preventDefault();
    if (!canEdit) return;

    setGenerating(true);
    setGenError(null);
    setEditorError(null);
    setEditorSuccess(null);

    try {
      const response = await fetch("/api/v1/recommendations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform: genPlatform,
          campaignId: genCampaignId || null,
          trendSignalId: genTrendId || null,
          trackedHashtagId: genHashtagId || null,
          clusterHashtags: genClusterTags,
          topic: genTopic.trim(),
          additionalInstructions: genInstructions.trim(),
        }),
      });

      const body = (await response.json().catch(() => null)) as
        | ({
            recommendation?: Record<string, unknown>;
            aiQuota?: WorkspaceAiQuotaStatus;
          } & ApiProblemBody)
        | null;

      if (!response.ok || !body?.recommendation) {
        setGenError(
          readProblemMessage(
            body,
            "Unable to generate a vertical video brief right now."
          )
        );
        return;
      }

      const created = normalizeServerBrief(body.recommendation);
      if (body.aiQuota) {
        setAiQuota(body.aiQuota);
      }
      setBriefs((prev) => [created, ...prev]);
      loadBriefIntoEditor(created);
      setGenTopic("");
      setGenInstructions("");
      setEditorSuccess("Generated vertical video brief ready for review.");
    } catch {
      setGenError("Network error while generating brief. Please try again.");
    } finally {
      setGenerating(false);
    }
  }

  function buildDraftUpdatePayload():
    | {
        ok: true;
        payload: {
          platform: SmmPlatform;
          campaignId: string | null;
          title: string;
          hook: string;
          scriptBeats: ScriptBeat[];
          caption: string;
          hashtags: string[];
          cta: string;
          estimatedDurationSec: number;
          suggestedPostTime: string;
        };
      }
    | { ok: false; error: string } {
    const sanitizedBeats = draftBeats.filter(
      (b) =>
        b.timeRange.trim() &&
        b.spokenLine.trim() &&
        b.visualCue.trim() &&
        b.onScreenText.trim()
    );

    if (sanitizedBeats.length === 0) {
      return {
        ok: false,
        error: "Add at least one complete script beat before saving.",
      };
    }

    return {
      ok: true,
      payload: {
        platform: draftPlatform,
        campaignId: draftCampaignId || null,
        title: draftTitle.trim(),
        hook: draftHook.trim(),
        scriptBeats: sanitizedBeats,
        caption: draftCaption.trim(),
        hashtags: parsedDraftHashtags,
        cta: draftCta.trim(),
        estimatedDurationSec: Math.min(
          Math.max(Math.round(draftDuration || 45), 5),
          180
        ),
        suggestedPostTime: draftPostTime.trim(),
      },
    };
  }

  const hasUnsavedEdits = useMemo(() => {
    if (!selectedBrief) return false;
    const savedHashtags = parseHashtagInput(
      selectedBrief.hashtags.map((t) => `#${t.replace(/^#+/, "")}`).join(", ")
    );
    if (draftPlatform !== selectedBrief.platform) return true;
    if ((draftCampaignId || null) !== selectedBrief.campaignId) return true;
    if (draftTitle.trim() !== selectedBrief.title.trim()) return true;
    if (draftHook.trim() !== selectedBrief.hook.trim()) return true;
    if (draftCaption.trim() !== selectedBrief.caption.trim()) return true;
    if (draftCta.trim() !== selectedBrief.cta.trim()) return true;
    if (
      Math.min(Math.max(Math.round(draftDuration || 45), 5), 180) !==
      selectedBrief.estimatedDurationSec
    ) {
      return true;
    }
    if (draftPostTime.trim() !== selectedBrief.suggestedPostTime.trim()) {
      return true;
    }
    if (JSON.stringify(parsedDraftHashtags) !== JSON.stringify(savedHashtags)) {
      return true;
    }
    if (JSON.stringify(draftBeats) !== JSON.stringify(selectedBrief.scriptBeats)) {
      return true;
    }
    return false;
  }, [
    selectedBrief,
    draftPlatform,
    draftCampaignId,
    draftTitle,
    draftHook,
    draftCaption,
    draftCta,
    draftDuration,
    draftPostTime,
    parsedDraftHashtags,
    draftBeats,
  ]);

  async function handleSaveEdits() {
    if (!canEdit || !selectedBrief) return;
    setMutating("save");
    setEditorError(null);
    setEditorSuccess(null);

    const draftResult = buildDraftUpdatePayload();
    if (!draftResult.ok) {
      setEditorError(draftResult.error);
      setMutating(null);
      return;
    }

    try {
      const response = await fetch(
        `/api/v1/recommendations/${selectedBrief.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(draftResult.payload),
        }
      );

      const body = (await response.json().catch(() => null)) as
        | ({ recommendation?: Record<string, unknown> } & ApiProblemBody)
        | null;

      if (!response.ok || !body?.recommendation) {
        setEditorError(
          readProblemMessage(body, "Unable to save brief edits right now.")
        );
        return;
      }

      const updated = normalizeServerBrief(body.recommendation);
      setBriefs((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item))
      );
      loadBriefIntoEditor(updated);
      setEditorSuccess("Brief edits saved.");
    } catch {
      setEditorError("Network error while saving edits.");
    } finally {
      setMutating(null);
    }
  }

  async function handleHitlAction(action: "approve" | "reject" | "reopen") {
    if (!canEdit || !selectedBrief) return;
    setMutating(action);
    setEditorError(null);
    setEditorSuccess(null);

    let requestBody: Record<string, unknown> = { action };
    if (action === "approve") {
      const draftResult = buildDraftUpdatePayload();
      if (!draftResult.ok) {
        setEditorError(draftResult.error);
        setMutating(null);
        return;
      }
      requestBody = {
        action: "approve",
        ...draftResult.payload,
      };
    }

    try {
      const response = await fetch(
        `/api/v1/recommendations/${selectedBrief.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(requestBody),
        }
      );

      const body = (await response.json().catch(() => null)) as
        | ({ recommendation?: Record<string, unknown> } & ApiProblemBody)
        | null;

      if (!response.ok || !body?.recommendation) {
        setEditorError(
          readProblemMessage(body, "Unable to update brief review status.")
        );
        return;
      }

      const updated = normalizeServerBrief(body.recommendation);
      setBriefs((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item))
      );
      loadBriefIntoEditor(updated);
      setEditorSuccess(
        action === "approve"
          ? "Brief approved. You can now schedule it to the calendar."
          : action === "reject"
            ? "Brief marked as rejected."
            : "Brief reopened for review."
      );
    } catch {
      setEditorError("Network error while updating review status.");
    } finally {
      setMutating(null);
    }
  }

  async function handleSchedule(cloneToAllPlatforms: boolean) {
    if (!canEdit || !selectedBrief) return;
    setMutating(cloneToAllPlatforms ? "clone" : "schedule");
    setEditorError(null);
    setEditorSuccess(null);

    const parsedScheduleDate = scheduleDateTime
      ? new Date(scheduleDateTime)
      : new Date(Date.now() + 24 * 60 * 60 * 1000);
    const isoScheduledFor = Number.isNaN(parsedScheduleDate.getTime())
      ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
      : parsedScheduleDate.toISOString();

    try {
      // Persist any unsaved editor changes before scheduling so edits are never silently discarded.
      if (hasUnsavedEdits) {
        const draftResult = buildDraftUpdatePayload();
        if (!draftResult.ok) {
          setEditorError(draftResult.error);
          return;
        }

        const patchRes = await fetch(
          `/api/v1/recommendations/${selectedBrief.id}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(draftResult.payload),
          }
        );

        const patchBody = (await patchRes.json().catch(() => null)) as
          | ({ recommendation?: Record<string, unknown> } & ApiProblemBody)
          | null;

        if (!patchRes.ok || !patchBody?.recommendation) {
          setEditorError(
            readProblemMessage(
              patchBody,
              "Unable to save brief edits before scheduling."
            )
          );
          return;
        }

        const savedBrief = normalizeServerBrief(patchBody.recommendation);
        setBriefs((prev) =>
          prev.map((item) => (item.id === savedBrief.id ? savedBrief : item))
        );
      }

      const response = await fetch(
        `/api/v1/recommendations/${selectedBrief.id}/schedule`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            scheduledFor: isoScheduledFor,
            cloneToAllPlatforms,
            campaignId: draftCampaignId || null,
          }),
        }
      );

      const body = (await response.json().catch(() => null)) as
        | ({
            recommendation?: Record<string, unknown>;
            scheduledPosts?: Array<{ id: string; platform: string }>;
          } & ApiProblemBody)
        | null;

      if (!response.ok || !body?.recommendation) {
        setEditorError(
          readProblemMessage(body, "Unable to schedule this brief right now.")
        );
        return;
      }

      const updated = normalizeServerBrief(body.recommendation);
      setBriefs((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item))
      );
      loadBriefIntoEditor(updated);
      const createdCount = body.scheduledPosts?.length ?? 1;
      setEditorSuccess(
        cloneToAllPlatforms
          ? `Scheduled to publishing calendar across all ${createdCount} vertical platforms.`
          : "Scheduled to publishing calendar."
      );
    } catch {
      setEditorError("Network error while scheduling brief.");
    } finally {
      setMutating(null);
    }
  }

  function updateBeat(index: number, field: keyof ScriptBeat, value: string) {
    setDraftBeats((prev) =>
      prev.map((beat, i) => (i === index ? { ...beat, [field]: value } : beat))
    );
  }

  function addBeat() {
    setDraftBeats((prev) => [
      ...prev,
      {
        timeRange: `${prev.length * 10}-${(prev.length + 1) * 10}s`,
        spokenLine: "Deliver next clear step or proof point.",
        visualCue: "Cut to close-up vertical screen recording.",
        onScreenText: "Step highlight",
      },
    ]);
  }

  function removeBeat(index: number) {
    setDraftBeats((prev) => {
      if (prev.length <= 1) return prev;
      const next = prev.filter((_, i) => i !== index);
      setPreviewBeatIndex((current) => Math.min(current, next.length - 1));
      return next;
    });
  }

  async function handleCopyHiggsfieldJson() {
    if (!selectedBrief) return;
    try {
      await navigator.clipboard.writeText(
        JSON.stringify(selectedBrief.higgsfieldPrompt, null, 2)
      );
      setCopiedHiggsfield(true);
      window.setTimeout(() => setCopiedHiggsfield(false), 2000);
    } catch {
      setCopiedHiggsfield(true);
    }
  }

  const activePreviewBeat =
    draftBeats[Math.min(previewBeatIndex, Math.max(draftBeats.length - 1, 0))] ??
    null;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--ink)]">
            AI Post Studio
          </h1>
          <p className="mt-1 text-sm text-[var(--ink-secondary)]">
            Draft 9:16 vertical video briefs in {workspace.brandVoice} voice for {workspace.name}, verify 2026 platform guardrails, and approve for scheduling.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--ink-secondary)]">
            Engine:{" "}
            <strong className="font-medium text-[var(--ink)]">
              {initialAiProvider.configured
                ? initialAiProvider.model
                : "Deterministic studio fallback"}
            </strong>
          </span>
          <span className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 font-mono tabular-nums text-[var(--ink-secondary)]">
            Quota: {aiQuota.used}/{aiQuota.limit}
          </span>
        </div>
      </div>

      {/* Generator bar/panel */}
      <section
        aria-label="Generate vertical video brief"
        className="card-surface rounded-xl p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--border)]">
          <div className="flex items-center gap-2">
            <Sparkles
              className="h-4 w-4 text-[var(--accent)]"
              aria-hidden="true"
            />
            <h2 className="text-sm font-semibold text-[var(--ink)]">
              New vertical video brief generator
            </h2>
          </div>
          {!canEdit && (
            <span className="text-xs text-[var(--ink-muted)]">
              Read-only viewer mode
            </span>
          )}
        </div>

        <form onSubmit={handleGenerateBrief} className="mt-4 space-y-4">
          {genError && (
            <div
              role="alert"
              className="rounded-lg border border-[#e7b4b4] bg-[#fdf2f2] px-3.5 py-2.5 text-sm text-[#9b1c1c]"
            >
              {genError}
            </div>
          )}

          <div className="grid gap-3.5 md:grid-cols-2 lg:grid-cols-4">
            <div>
              <label
                htmlFor="studio-gen-platform"
                className="block text-xs font-medium text-[var(--ink-secondary)]"
              >
                Target platform
              </label>
              <select
                id="studio-gen-platform"
                value={genPlatform}
                onChange={(e) => setGenPlatform(e.target.value as SmmPlatform)}
                disabled={!canEdit}
                className="input-field mt-1"
              >
                {PLATFORM_META.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="studio-gen-campaign"
                className="block text-xs font-medium text-[var(--ink-secondary)]"
              >
                Campaign
              </label>
              <select
                id="studio-gen-campaign"
                value={genCampaignId}
                onChange={(e) => setGenCampaignId(e.target.value)}
                disabled={!canEdit}
                className="input-field mt-1"
              >
                <option value="">No linked campaign</option>
                {initialCampaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="studio-gen-trend"
                className="block text-xs font-medium text-[var(--ink-secondary)]"
              >
                Trend signal (optional)
              </label>
              <select
                id="studio-gen-trend"
                value={genTrendId}
                onChange={(e) => setGenTrendId(e.target.value)}
                disabled={!canEdit}
                className="input-field mt-1"
              >
                <option value="">None selected</option>
                {initialTrends.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="studio-gen-hashtag"
                className="block text-xs font-medium text-[var(--ink-secondary)]"
              >
                Tracked hashtag (optional)
              </label>
              <select
                id="studio-gen-hashtag"
                value={genHashtagId}
                onChange={(e) => setGenHashtagId(e.target.value)}
                disabled={!canEdit}
                className="input-field mt-1"
              >
                <option value="">None selected</option>
                {initialHashtags.map((h) => (
                  <option key={h.id} value={h.id}>
                    #{h.tag}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {genClusterTags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-2 text-xs">
              <span className="font-medium text-[var(--accent)]">
                Pre-loaded hashtag cluster from Trend Radar:
              </span>
              {genClusterTags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-border)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink)]"
                >
                  #{tag}
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() =>
                        setGenClusterTags((prev) =>
                          prev.filter((item) => item !== tag)
                        )
                      }
                      aria-label={`Remove #${tag} from cluster`}
                      className="text-[var(--ink-muted)] hover:text-[var(--ink)]"
                    >
                      ×
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}

          <div className="grid gap-3.5 md:grid-cols-3">
            <div className="md:col-span-2">
              <label
                htmlFor="studio-gen-topic"
                className="block text-xs font-medium text-[var(--ink-secondary)]"
              >
                Topic or angle
              </label>
              <input
                id="studio-gen-topic"
                type="text"
                value={genTopic}
                onChange={(e) => setGenTopic(e.target.value)}
                disabled={!canEdit}
                placeholder="e.g., 3-second before-and-after showing automated booking reminders cutting no-shows"
                className="input-field mt-1"
              />
            </div>

            <div className="flex items-end">
              <button
                type="submit"
                disabled={!canEdit || generating}
                className="btn-primary w-full py-2.5"
              >
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                {generating
                  ? "Generating brief..."
                  : "Generate vertical video brief"}
              </button>
            </div>
          </div>

          <div>
            <label
              htmlFor="studio-gen-instructions"
              className="block text-xs font-medium text-[var(--ink-secondary)]"
            >
              Additional direction (optional)
            </label>
            <input
              id="studio-gen-instructions"
              type="text"
              value={genInstructions}
              onChange={(e) => setGenInstructions(e.target.value)}
              disabled={!canEdit}
              placeholder="e.g., Keep total runtime under 35 seconds and focus on mobile UI proof"
              className="input-field mt-1"
            />
          </div>
        </form>
      </section>

      {/* Main Studio Workspace: Queue + Editor + 9:16 Safe-Zone Preview */}
      <div className="grid gap-6 xl:grid-cols-12">
        {/* Left: Brief Queue */}
        <aside
          aria-label="Generated briefs queue"
          className="card-surface flex flex-col rounded-xl p-4 xl:col-span-3"
        >
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--border)]">
            <h2 className="text-sm font-semibold text-[var(--ink)]">
              Briefs ({filteredBriefs.length})
            </h2>
            <label htmlFor="studio-queue-filter" className="sr-only">
              Filter briefs by status
            </label>
            <select
              id="studio-queue-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="input-field w-auto py-1 text-xs"
            >
              <option value="all">All</option>
              <option value="pending_review">Pending</option>
              <option value="approved">Approved</option>
              <option value="scheduled">Scheduled</option>
              <option value="rejected">Rejected</option>
            </select>
          </div>

          {filteredBriefs.length === 0 ? (
            <p className="py-8 text-center text-xs text-[var(--ink-muted)]">
              No briefs match this filter yet. Generate a vertical video brief above.
            </p>
          ) : (
            <ul className="mt-3 space-y-2 max-h-[760px] overflow-y-auto pr-0.5">
              {filteredBriefs.map((brief) => {
                const active = brief.id === selectedBriefId;
                const statusInfo = STATUS_STYLES[brief.status];
                const platLabel =
                  PLATFORM_META.find((p) => p.id === brief.platform)
                    ?.shortLabel ?? brief.platform;

                return (
                  <li key={brief.id}>
                    <button
                      type="button"
                      onClick={() => loadBriefIntoEditor(brief)}
                      className={`w-full rounded-lg border p-3 text-left transition-colors ${
                        active
                          ? "border-[var(--accent)] bg-[var(--accent-soft)]/60"
                          : "border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-subtle)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                          {platLabel}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusInfo.className}`}
                        >
                          {statusInfo.label}
                        </span>
                      </div>
                      <p className="mt-1.5 line-clamp-2 text-sm font-medium text-[var(--ink)]">
                        {brief.title}
                      </p>
                      {brief.campaign && (
                        <p className="mt-1 truncate text-xs text-[var(--ink-muted)]">
                          {brief.campaign.name}
                        </p>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        {/* Center: Active Brief Studio Editor */}
        <section
          aria-label="Active brief editor"
          className="card-surface rounded-xl p-5 xl:col-span-6"
        >
          {!selectedBrief ? (
            <div className="py-16 text-center">
              <Film
                className="mx-auto h-8 w-8 text-[var(--ink-muted)]"
                aria-hidden="true"
              />
              <h2 className="mt-3 text-base font-semibold text-[var(--ink)]">
                Select or generate a brief
              </h2>
              <p className="mt-1 text-sm text-[var(--ink-secondary)]">
                Choose a trend signal, hashtag cluster, or topic above to generate a 9:16 vertical script.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Brief header + HITL status */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-3.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${STATUS_STYLES[selectedBrief.status].className}`}
                  >
                    {STATUS_STYLES[selectedBrief.status].label}
                  </span>
                  <span className="text-xs text-[var(--ink-muted)] font-mono">
                    {selectedBrief.aiModel}
                  </span>
                  <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                    Confidence {Math.round(selectedBrief.confidenceScore * 100)}%
                  </span>
                </div>

                {selectedBrief.status === "scheduled" && (
                  <Link
                    href="/calendar"
                    className="text-xs font-medium text-[var(--accent)] hover:underline"
                  >
                    Open in Calendar
                  </Link>
                )}
              </div>

              {editorError && (
                <div
                  role="alert"
                  className="rounded-lg border border-[#e7b4b4] bg-[#fdf2f2] px-3.5 py-2.5 text-sm text-[#9b1c1c]"
                >
                  {editorError}
                </div>
              )}

              {editorSuccess && (
                <div
                  role="status"
                  className="flex items-center justify-between gap-2 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3.5 py-2.5 text-sm text-[var(--accent)]"
                >
                  <span>{editorSuccess}</span>
                  {selectedBrief.status === "scheduled" && (
                    <Link
                      href="/calendar"
                      className="shrink-0 font-medium underline"
                    >
                      Go to Calendar
                    </Link>
                  )}
                </div>
              )}

              {/* Platform tabs */}
              <div>
                <p className="mb-1.5 text-xs font-medium text-[var(--ink-secondary)]">
                  Target vertical platform
                </p>
                <div
                  role="tablist"
                  aria-label="Brief target platform"
                  className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-1"
                >
                  {PLATFORM_META.map((plat) => {
                    const active = draftPlatform === plat.id;
                    return (
                      <button
                        key={plat.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        disabled={!canEdit}
                        onClick={() => setDraftPlatform(plat.id)}
                        className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                          active
                            ? "bg-[var(--surface)] text-[var(--ink)] shadow-xs"
                            : "text-[var(--ink-secondary)] hover:text-[var(--ink)]"
                        }`}
                      >
                        {plat.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Title + Metadata */}
              <div className="grid gap-3.5 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="brief-title-input"
                    className="block text-xs font-medium text-[var(--ink-secondary)]"
                  >
                    Brief title
                  </label>
                  <input
                    id="brief-title-input"
                    type="text"
                    value={draftTitle}
                    onChange={(e) => setDraftTitle(e.target.value)}
                    disabled={!canEdit}
                    className="input-field mt-1 font-medium"
                  />
                </div>

                <div>
                  <label
                    htmlFor="brief-campaign-select"
                    className="block text-xs font-medium text-[var(--ink-secondary)]"
                  >
                    Linked campaign
                  </label>
                  <select
                    id="brief-campaign-select"
                    value={draftCampaignId}
                    onChange={(e) => setDraftCampaignId(e.target.value)}
                    disabled={!canEdit}
                    className="input-field mt-1"
                  >
                    <option value="">None</option>
                    {initialCampaigns.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label
                      htmlFor="brief-duration-input"
                      className="block text-xs font-medium text-[var(--ink-secondary)]"
                    >
                      Duration (sec)
                    </label>
                    <input
                      id="brief-duration-input"
                      type="number"
                      min={5}
                      max={180}
                      value={draftDuration}
                      onChange={(e) =>
                        setDraftDuration(Number.parseInt(e.target.value, 10) || 45)
                      }
                      disabled={!canEdit}
                      className="input-field mt-1 tabular-nums"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="brief-post-time-input"
                      className="block text-xs font-medium text-[var(--ink-secondary)]"
                    >
                      Best post window
                    </label>
                    <input
                      id="brief-post-time-input"
                      type="text"
                      value={draftPostTime}
                      onChange={(e) => setDraftPostTime(e.target.value)}
                      disabled={!canEdit}
                      className="input-field mt-1"
                    />
                  </div>
                </div>
              </div>

              {/* 0-3s Opening Hook */}
              <div>
                <label
                  htmlFor="brief-hook-input"
                  className="block text-xs font-medium text-[var(--ink-secondary)]"
                >
                  Opening hook (0–3 seconds)
                </label>
                <textarea
                  id="brief-hook-input"
                  rows={2}
                  value={draftHook}
                  onChange={(e) => setDraftHook(e.target.value)}
                  disabled={!canEdit}
                  className="input-field mt-1"
                />
              </div>

              {/* Beat-by-beat script table */}
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <h3 className="text-xs font-semibold text-[var(--ink)]">
                    Beat-by-beat vertical script
                  </h3>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={addBeat}
                      className="btn-secondary py-1 px-2.5 text-xs"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      Add beat
                    </button>
                  )}
                </div>

                <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-[var(--border)] bg-[var(--canvas)] text-[var(--ink-secondary)]">
                        <th className="px-2.5 py-2 font-medium w-20">Time</th>
                        <th className="px-2.5 py-2 font-medium">Spoken line</th>
                        <th className="px-2.5 py-2 font-medium">Visual cue</th>
                        <th className="px-2.5 py-2 font-medium">On-screen text</th>
                        {canEdit && (
                          <th className="px-2 py-2 font-medium w-9">
                            <span className="sr-only">Remove</span>
                          </th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)] bg-[var(--surface)]">
                      {draftBeats.map((beat, idx) => (
                        <tr
                          key={idx}
                          onClick={() => setPreviewBeatIndex(idx)}
                          className={
                            previewBeatIndex === idx
                              ? "bg-[var(--accent-soft)]/35"
                              : ""
                          }
                        >
                          <td className="p-1.5 align-top">
                            <input
                              type="text"
                              aria-label={`Beat ${idx + 1} time range`}
                              value={beat.timeRange}
                              onChange={(e) =>
                                updateBeat(idx, "timeRange", e.target.value)
                              }
                              disabled={!canEdit}
                              className="input-field px-2 py-1 font-mono text-xs"
                            />
                          </td>
                          <td className="p-1.5 align-top">
                            <textarea
                              rows={2}
                              aria-label={`Beat ${idx + 1} spoken line`}
                              value={beat.spokenLine}
                              onChange={(e) =>
                                updateBeat(idx, "spokenLine", e.target.value)
                              }
                              disabled={!canEdit}
                              className="input-field px-2 py-1 text-xs"
                            />
                          </td>
                          <td className="p-1.5 align-top">
                            <textarea
                              rows={2}
                              aria-label={`Beat ${idx + 1} visual cue`}
                              value={beat.visualCue}
                              onChange={(e) =>
                                updateBeat(idx, "visualCue", e.target.value)
                              }
                              disabled={!canEdit}
                              className="input-field px-2 py-1 text-xs"
                            />
                          </td>
                          <td className="p-1.5 align-top">
                            <input
                              type="text"
                              aria-label={`Beat ${idx + 1} on-screen text`}
                              value={beat.onScreenText}
                              onChange={(e) =>
                                updateBeat(idx, "onScreenText", e.target.value)
                              }
                              disabled={!canEdit}
                              className="input-field px-2 py-1 text-xs"
                            />
                          </td>
                          {canEdit && (
                            <td className="p-1.5 align-top text-center">
                              <button
                                type="button"
                                onClick={() => removeBeat(idx)}
                                disabled={draftBeats.length <= 1}
                                aria-label={`Remove beat ${idx + 1}`}
                                className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-subtle)] hover:text-[#9b1c1c] disabled:opacity-40"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Caption, CTA & Hashtags with live 2026 guardrail */}
              <div className="space-y-3.5">
                <div>
                  <label
                    htmlFor="brief-caption-input"
                    className="block text-xs font-medium text-[var(--ink-secondary)]"
                  >
                    Caption
                  </label>
                  <textarea
                    id="brief-caption-input"
                    rows={3}
                    value={draftCaption}
                    onChange={(e) => setDraftCaption(e.target.value)}
                    disabled={!canEdit}
                    className="input-field mt-1"
                  />
                </div>

                <div>
                  <label
                    htmlFor="brief-cta-input"
                    className="block text-xs font-medium text-[var(--ink-secondary)]"
                  >
                    Call to action
                  </label>
                  <input
                    id="brief-cta-input"
                    type="text"
                    value={draftCta}
                    onChange={(e) => setDraftCta(e.target.value)}
                    disabled={!canEdit}
                    className="input-field mt-1"
                  />
                </div>

                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="brief-hashtags-input"
                      className="block text-xs font-medium text-[var(--ink-secondary)]"
                    >
                      Hashtags
                    </label>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                        liveGuardrail.valid
                          ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]"
                          : "border-[#f2dca8] bg-[#fdf4e3] text-[#9a5b09]"
                      }`}
                    >
                      {liveGuardrail.valid ? (
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      {liveGuardrail.badgeText}
                    </span>
                  </div>
                  <input
                    id="brief-hashtags-input"
                    type="text"
                    value={draftHashtagsText}
                    onChange={(e) => setDraftHashtagsText(e.target.value)}
                    disabled={!canEdit}
                    placeholder="#Shorts, #smallbusiness, #localmarketing"
                    className="input-field mt-1 font-mono text-xs"
                  />
                  {liveGuardrail.warnings.length > 0 && (
                    <ul className="mt-1.5 space-y-1 text-xs text-[#9a5b09]">
                      {liveGuardrail.warnings.map((warn, i) => (
                        <li key={i}>{warn}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {/* Collapsible Higgsfield 9:16 scene prompt (Phase 3 ready) */}
              <div className="rounded-lg border border-[var(--border)] bg-[var(--canvas)]">
                <button
                  type="button"
                  onClick={() => setHiggsfieldOpen((prev) => !prev)}
                  aria-expanded={higgsfieldOpen}
                  className="flex w-full items-center justify-between px-4 py-3 text-left text-sm font-medium text-[var(--ink)] hover:bg-[var(--surface-subtle)] rounded-lg"
                >
                  <span className="flex items-center gap-2">
                    {higgsfieldOpen ? (
                      <ChevronDown className="h-4 w-4 text-[var(--ink-secondary)]" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="h-4 w-4 text-[var(--ink-secondary)]" aria-hidden="true" />
                    )}
                    Higgsfield 9:16 scene prompt (Phase 3 ready)
                  </span>
                  <span className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                    {selectedBrief.higgsfieldPrompt.scenes.length} scenes
                  </span>
                </button>

                {higgsfieldOpen && (
                  <div className="border-t border-[var(--border)] px-4 py-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="space-y-0.5">
                        <p className="text-[var(--ink-secondary)]">
                          <strong className="font-medium text-[var(--ink)]">
                            Visual style:
                          </strong>{" "}
                          {selectedBrief.higgsfieldPrompt.visualStyle}
                        </p>
                        <p className="font-mono text-[var(--ink-muted)]">
                          Aspect ratio: {selectedBrief.higgsfieldPrompt.aspectRatio}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleCopyHiggsfieldJson()}
                        className="btn-secondary py-1 px-2.5 text-xs"
                      >
                        {copiedHiggsfield ? (
                          <>
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            Copied JSON
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                            Copy scene JSON
                          </>
                        )}
                      </button>
                    </div>

                    <ol className="space-y-2">
                      {selectedBrief.higgsfieldPrompt.scenes.map((scene, idx) => (
                        <li
                          key={idx}
                          className="rounded-md border border-[var(--border)] bg-[var(--surface)] p-3 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2 text-[var(--ink-secondary)]">
                            <span className="font-semibold text-[var(--ink)]">
                              Scene {idx + 1}
                            </span>
                            <span className="font-mono">
                              {scene.durationSec}s · {scene.cameraMotion}
                            </span>
                          </div>
                          <p className="mt-1 text-[var(--ink-secondary)] leading-relaxed">
                            {scene.prompt}
                          </p>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
              </div>

              {/* Action bar: Save edits, HITL Approve / Reject, Schedule & Clone */}
              {canEdit && (
                <div className="space-y-3 border-t border-[var(--border)] pt-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={mutating !== null}
                      onClick={() => void handleSaveEdits()}
                      className="btn-secondary"
                    >
                      <Save className="h-4 w-4" aria-hidden="true" />
                      {mutating === "save" ? "Saving..." : "Save edits"}
                    </button>

                    {selectedBrief.status !== "scheduled" &&
                      selectedBrief.status !== "approved" && (
                        <button
                          type="button"
                          disabled={mutating !== null}
                          onClick={() => void handleHitlAction("approve")}
                          className="btn-primary"
                        >
                          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                          {mutating === "approve" ? "Approving..." : "Approve"}
                        </button>
                      )}

                    {selectedBrief.status !== "scheduled" &&
                      selectedBrief.status !== "rejected" && (
                        <button
                          type="button"
                          disabled={mutating !== null}
                          onClick={() => void handleHitlAction("reject")}
                          className="btn-secondary text-[#9b1c1c] hover:border-[#e7b4b4]"
                        >
                          <XCircle className="h-4 w-4" aria-hidden="true" />
                          {mutating === "reject" ? "Rejecting..." : "Reject"}
                        </button>
                      )}

                    {selectedBrief.status === "rejected" && (
                      <button
                        type="button"
                        disabled={mutating !== null}
                        onClick={() => void handleHitlAction("reopen")}
                        className="btn-secondary"
                      >
                        <RotateCcw className="h-4 w-4" aria-hidden="true" />
                        Reopen for review
                      </button>
                    )}
                  </div>

                  {/* Scheduling row */}
                  {selectedBrief.status !== "scheduled" && (
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-3.5">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                        <div className="flex-1">
                          <label
                            htmlFor="brief-schedule-datetime"
                            className="block text-xs font-medium text-[var(--ink-secondary)]"
                          >
                            Scheduled publish time
                          </label>
                          <input
                            id="brief-schedule-datetime"
                            type="datetime-local"
                            value={scheduleDateTime}
                            onChange={(e) => setScheduleDateTime(e.target.value)}
                            className="input-field mt-1 text-xs"
                          />
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={
                              mutating !== null ||
                              selectedBrief.status !== "approved"
                            }
                            onClick={() => void handleSchedule(false)}
                            className="btn-primary"
                          >
                            <CalendarPlus className="h-4 w-4" aria-hidden="true" />
                            {mutating === "schedule"
                              ? "Scheduling..."
                              : "Schedule post"}
                          </button>

                          <button
                            type="button"
                            disabled={
                              mutating !== null ||
                              selectedBrief.status !== "approved"
                            }
                            onClick={() => void handleSchedule(true)}
                            className="btn-secondary"
                          >
                            <Layers className="h-4 w-4" aria-hidden="true" />
                            {mutating === "clone"
                              ? "Cloning..."
                              : "Clone to all 3 platforms"}
                          </button>
                        </div>
                      </div>
                      {selectedBrief.status !== "approved" && (
                        <p className="mt-2 text-xs text-[var(--ink-muted)]">
                          Approve this brief in review before scheduling it to the publishing calendar.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>

        {/* Right: 9:16 Safe-Zone Storyboard Preview */}
        <section
          role="region"
          aria-label="9:16 vertical storyboard preview"
          className="card-surface rounded-xl p-4 xl:col-span-3"
        >
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--border)]">
            <h2 className="text-sm font-semibold text-[var(--ink)]">
              9:16 storyboard preview
            </h2>
            <span className="font-mono text-[11px] text-[var(--ink-muted)]">
              1080×1920
            </span>
          </div>

          {!selectedBrief ? (
            <p className="py-12 text-center text-xs text-[var(--ink-muted)]">
              Safe-zone preview appears once a brief is loaded.
            </p>
          ) : (
            <div className="mt-4 space-y-3">
              {/* 9:16 Phone Safe-Zone Frame */}
              <div className="relative mx-auto aspect-[9/16] w-full max-w-[270px] overflow-hidden rounded-2xl border-2 border-[#262a28] bg-gradient-to-b from-[#1e2421] via-[#171918] to-[#111312] p-3 text-white shadow-sm">
                {/* Top safe-zone indicator */}
                <div className="flex items-center justify-between text-[10px] text-white/75 border-b border-dashed border-white/25 pb-2">
                  <span className="font-medium">
                    {PLATFORM_META.find((p) => p.id === draftPlatform)?.label}
                  </span>
                  <span className="font-mono">{draftDuration}s</span>
                </div>

                {/* Safe zone center canvas */}
                <div className="mt-2.5 flex h-[60%] flex-col justify-between rounded-lg border border-dashed border-[#6ee7b7]/50 bg-white/[0.04] p-2.5 pr-9">
                  <span className="inline-block w-fit rounded bg-[#135d3f]/90 px-1.5 py-0.5 text-[10px] font-medium text-white">
                    Safe zone · {activePreviewBeat?.timeRange ?? "0-3s"}
                  </span>

                  <div className="space-y-1.5">
                    <p className="rounded bg-black/55 px-2 py-1 text-xs font-semibold leading-snug text-white">
                      {activePreviewBeat?.onScreenText || draftHook}
                    </p>
                    <p className="line-clamp-3 text-[11px] leading-snug text-white/80">
                      {activePreviewBeat?.visualCue ||
                        "Vertical subject centered inside 9:16 safe margins."}
                    </p>
                  </div>
                </div>

                {/* Right-hand simulated platform UI rail */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute right-2 bottom-24 flex flex-col items-center gap-2 text-[9px] text-white/60"
                >
                  <span className="h-6 w-6 rounded-full border border-white/30 bg-white/10" />
                  <span className="h-6 w-6 rounded-full border border-white/30 bg-white/10" />
                  <span className="h-6 w-6 rounded-full border border-white/30 bg-white/10" />
                </div>

                {/* Bottom caption & hashtags safe margin */}
                <div className="mt-2.5 border-t border-dashed border-white/25 pt-2 pr-8">
                  <p className="line-clamp-2 text-[11px] leading-tight text-white/90">
                    {draftCaption || draftHook}
                  </p>
                  <p className="mt-1 truncate font-mono text-[10px] text-[#86efac]">
                    {parsedDraftHashtags
                      .slice(0, 5)
                      .map((t) => `#${t}`)
                      .join(" ")}
                  </p>
                </div>
              </div>

              {/* Beat switcher pills */}
              {draftBeats.length > 0 && (
                <div>
                  <p className="mb-1.5 text-xs font-medium text-[var(--ink-secondary)]">
                    Preview script beat
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {draftBeats.map((beat, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => setPreviewBeatIndex(idx)}
                        className={`rounded-md border px-2 py-1 font-mono text-[11px] transition-colors ${
                          previewBeatIndex === idx
                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                            : "border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
                        }`}
                      >
                        {beat.timeRange || `Beat ${idx + 1}`}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Spoken line callout */}
              <div className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-3 text-xs">
                <p className="font-medium text-[var(--ink)]">
                  Spoken line ({activePreviewBeat?.timeRange ?? "0-3s"})
                </p>
                <p className="mt-1 leading-relaxed text-[var(--ink-secondary)]">
                  {activePreviewBeat?.spokenLine || draftHook}
                </p>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
