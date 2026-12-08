"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  CalendarDays,
  Check,
  Copy,
  FolderKanban,
  Link2,
  Pencil,
  Plus,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import type { SmmRole } from "@/lib/smm/auth";
import type { SmmPlatform } from "@/lib/smm/post-studio";

export interface CampaignCategoryOption {
  id: string;
  slug: string;
  name: string;
}

export interface CampaignItem {
  id: string;
  name: string;
  goal: string;
  description: string;
  categoryId: string | null;
  category: CampaignCategoryOption | null;
  targetPlatforms: SmmPlatform[];
  utmCampaign: string;
  status: string;
  startDate: string | null;
  endDate: string | null;
  createdAt: string;
  recommendationCount: number;
  scheduledPostCount: number;
  publishedPostCount: number;
}

export interface CampaignsWorkspaceProps {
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
  initialCampaigns: CampaignItem[];
  initialCategories: CampaignCategoryOption[];
}

interface ApiProblemBody {
  detail?: string;
  validation_errors?: Array<{ field?: string; reason?: string }>;
}

const GOAL_LABELS: Record<string, string> = {
  awareness: "Awareness",
  traffic: "Website traffic",
  lead_gen: "Lead generation",
  product_launch: "Product launch",
};

const STATUS_BADGE: Record<string, { label: string; className: string }> = {
  active: {
    label: "Active",
    className:
      "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)]",
  },
  draft: {
    label: "Draft",
    className:
      "bg-[var(--surface-subtle)] text-[var(--ink-secondary)] border-[var(--border)]",
  },
  paused: {
    label: "Paused",
    className: "bg-[#fdf4e3] text-[#9a5b09] border-[#f2dca8]",
  },
  completed: {
    label: "Completed",
    className: "bg-[#eef2f6] text-[#334155] border-[#cbd5e1]",
  },
};

const PLATFORM_OPTIONS: Array<{ id: SmmPlatform; label: string }> = [
  { id: "youtube_shorts", label: "YouTube Shorts" },
  { id: "tiktok", label: "TikTok" },
  { id: "instagram_reels", label: "Instagram Reels" },
];

const PLATFORM_LABEL_MAP: Record<string, string> = {
  youtube_shorts: "YouTube Shorts",
  tiktok: "TikTok",
  instagram_reels: "Instagram Reels",
};

function readProblemMessage(body: ApiProblemBody | null, fallback: string): string {
  return body?.validation_errors?.[0]?.reason || body?.detail || fallback;
}

function previewUtmSlug(name: string): string {
  const cleaned = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `smm_${cleaned || "campaign"}`.slice(0, 64);
}

function buildUtmUrl(
  baseInput: string,
  source: string,
  utmCampaign: string
): string | null {
  try {
    const trimmed = baseInput.trim() || "https://msbp.io";
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    parsed.searchParams.set("utm_source", source);
    parsed.searchParams.set("utm_medium", "short_video");
    parsed.searchParams.set("utm_campaign", utmCampaign);
    return parsed.toString();
  } catch {
    return null;
  }
}

function formatDateWindow(startIso: string | null, endIso: string | null): string {
  if (!startIso && !endIso) return "Ongoing window";
  const fmt = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    }).format(d);
  };
  if (startIso && endIso) return `${fmt(startIso)} – ${fmt(endIso)}`;
  if (startIso) return `Starts ${fmt(startIso)}`;
  return `Ends ${fmt(endIso!)}`;
}

function toDateInputValue(iso: string | null): string {
  if (!iso) return "";
  return iso.slice(0, 10);
}

export function CampaignsWorkspace({
  currentUser,
  workspace,
  initialCampaigns,
  initialCategories,
}: CampaignsWorkspaceProps) {
  const canEdit =
    currentUser.role === "workspace_admin" || currentUser.role === "marketer";

  const [campaigns, setCampaigns] = useState<CampaignItem[]>(initialCampaigns);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [goalFilter, setGoalFilter] = useState<string>("all");

  // Per-campaign UTM link builder state
  const [expandedUtmId, setExpandedUtmId] = useState<string | null>(null);
  const [utmLandingById, setUtmLandingById] = useState<Record<string, string>>({});
  const [utmSourceById, setUtmSourceById] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Create / Edit drawer state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [nameInput, setNameInput] = useState("");
  const [goalInput, setGoalInput] = useState("awareness");
  const [statusInput, setStatusInput] = useState("active");
  const [categoryIdInput, setCategoryIdInput] = useState("");
  const [platformsInput, setPlatformsInput] = useState<SmmPlatform[]>([
    "youtube_shorts",
    "tiktok",
    "instagram_reels",
  ]);
  const [utmInput, setUtmInput] = useState("");
  const [startDateInput, setStartDateInput] = useState("");
  const [endDateInput, setEndDateInput] = useState("");
  const [descriptionInput, setDescriptionInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!drawerOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setDrawerOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawerOpen]);

  const filteredCampaigns = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return campaigns.filter((c) => {
      if (statusFilter !== "all" && c.status !== statusFilter) return false;
      if (goalFilter !== "all" && c.goal !== goalFilter) return false;
      if (q) {
        const hay = `${c.name} ${c.description} ${c.utmCampaign} ${c.category?.name ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [campaigns, searchQuery, statusFilter, goalFilter]);

  const summaryStats = useMemo(() => {
    let active = 0;
    let briefs = 0;
    let scheduled = 0;
    let published = 0;
    for (const c of campaigns) {
      if (c.status === "active") active += 1;
      briefs += c.recommendationCount;
      scheduled += c.scheduledPostCount;
      published += c.publishedPostCount;
    }
    return { active, briefs, scheduled, published };
  }, [campaigns]);

  function openCreateDrawer() {
    setEditingId(null);
    setNameInput("");
    setGoalInput("awareness");
    setStatusInput("active");
    setCategoryIdInput("");
    setPlatformsInput(["youtube_shorts", "tiktok", "instagram_reels"]);
    setUtmInput("");
    setStartDateInput("");
    setEndDateInput("");
    setDescriptionInput("");
    setFormError(null);
    setDrawerOpen(true);
  }

  function openEditDrawer(campaign: CampaignItem) {
    setEditingId(campaign.id);
    setNameInput(campaign.name);
    setGoalInput(campaign.goal);
    setStatusInput(campaign.status);
    setCategoryIdInput(campaign.categoryId ?? "");
    setPlatformsInput(
      campaign.targetPlatforms.length > 0
        ? campaign.targetPlatforms
        : ["youtube_shorts", "tiktok", "instagram_reels"]
    );
    setUtmInput(campaign.utmCampaign);
    setStartDateInput(toDateInputValue(campaign.startDate));
    setEndDateInput(toDateInputValue(campaign.endDate));
    setDescriptionInput(campaign.description);
    setFormError(null);
    setDrawerOpen(true);
  }

  function togglePlatformSelection(platform: SmmPlatform) {
    setPlatformsInput((prev) => {
      if (prev.includes(platform)) {
        if (prev.length === 1) return prev;
        return prev.filter((p) => p !== platform);
      }
      return [...prev, platform];
    });
  }

  async function handleSubmitCampaign(event: React.FormEvent) {
    event.preventDefault();
    if (!canEdit) return;

    setSubmitting(true);
    setFormError(null);

    const payload: Record<string, unknown> = {
      name: nameInput.trim(),
      goal: goalInput,
      status: statusInput,
      description: descriptionInput.trim(),
      categoryId: categoryIdInput ? categoryIdInput : null,
      targetPlatforms: platformsInput,
      startDate: startDateInput ? `${startDateInput}T00:00:00.000Z` : null,
      endDate: endDateInput ? `${endDateInput}T23:59:59.000Z` : null,
    };

    if (utmInput.trim()) {
      payload.utmCampaign = utmInput.trim().toLowerCase();
    }

    try {
      const endpoint = editingId
        ? `/api/v1/campaigns/${editingId}`
        : "/api/v1/campaigns";
      const method = editingId ? "PATCH" : "POST";

      const response = await fetch(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const body = (await response.json().catch(() => null)) as
        | ({
            campaign?: {
              id: string;
              name: string;
              goal: string;
              description: string;
              categoryId: string | null;
              category?: CampaignCategoryOption | null;
              targetPlatforms: SmmPlatform[];
              utmCampaign: string;
              status: string;
              startDate: string | null;
              endDate: string | null;
              createdAt: string;
              recommendationCount?: number;
              scheduledPostCount?: number;
            };
          } & ApiProblemBody)
        | null;

      if (!response.ok || !body?.campaign) {
        setFormError(
          readProblemMessage(
            body,
            editingId
              ? "Unable to update campaign right now."
              : "Unable to create campaign right now."
          )
        );
        return;
      }

      const saved = body.campaign;
      const existingPublished = editingId
        ? campaigns.find((c) => c.id === editingId)?.publishedPostCount ?? 0
        : 0;

      const normalized: CampaignItem = {
        id: saved.id,
        name: saved.name,
        goal: saved.goal,
        description: saved.description,
        categoryId: saved.categoryId,
        category: saved.category ?? null,
        targetPlatforms: saved.targetPlatforms,
        utmCampaign: saved.utmCampaign,
        status: saved.status,
        startDate: saved.startDate ? String(saved.startDate) : null,
        endDate: saved.endDate ? String(saved.endDate) : null,
        createdAt: String(saved.createdAt),
        recommendationCount: saved.recommendationCount ?? 0,
        scheduledPostCount: saved.scheduledPostCount ?? 0,
        publishedPostCount: existingPublished,
      };

      setCampaigns((prev) =>
        editingId
          ? prev.map((item) => (item.id === editingId ? normalized : item))
          : [normalized, ...prev]
      );
      setDrawerOpen(false);
    } catch {
      setFormError("Network error while saving campaign. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCopyText(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(key);
      window.setTimeout(() => {
        setCopiedId((current) => (current === key ? null : current));
      }, 2000);
    } catch {
      setCopiedId(key);
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {/* Page header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--ink)]">
            Campaigns
          </h1>
          <p className="mt-1 text-sm text-[var(--ink-secondary)]">
            Coordinate vertical video sprints, deterministic UTM attribution links, and Brief-to-Published progress for {workspace.name}.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          {!canEdit && (
            <span className="rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)]">
              Read-only viewer mode
            </span>
          )}
          {canEdit && (
            <button
              type="button"
              onClick={openCreateDrawer}
              className="btn-primary"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              + New campaign
            </button>
          )}
        </div>
      </div>

      {/* Summary KPI strip */}
      <section
        aria-label="Campaign funnel summary"
        className="grid grid-cols-2 gap-3 sm:grid-cols-4"
      >
        <div className="card-surface rounded-xl p-4">
          <p className="text-xs font-medium text-[var(--ink-secondary)]">
            Active campaigns
          </p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--ink)]">
            {summaryStats.active}
          </p>
          <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
            {campaigns.length} total in workspace
          </p>
        </div>
        <div className="card-surface rounded-xl p-4">
          <p className="text-xs font-medium text-[var(--ink-secondary)]">
            AI briefs linked
          </p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--ink)]">
            {summaryStats.briefs}
          </p>
          <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
            Drafted in AI Post Studio
          </p>
        </div>
        <div className="card-surface rounded-xl p-4">
          <p className="text-xs font-medium text-[var(--ink-secondary)]">
            Scheduled posts
          </p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--ink)]">
            {summaryStats.scheduled}
          </p>
          <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
            Queued in Calendar
          </p>
        </div>
        <div className="card-surface rounded-xl p-4">
          <p className="text-xs font-medium text-[var(--ink-secondary)]">
            Published videos
          </p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-[var(--accent)]">
            {summaryStats.published}
          </p>
          <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
            Tracked in Post Activity
          </p>
        </div>
      </section>

      {/* Filter toolbar */}
      <div className="card-surface flex flex-col gap-3 rounded-xl p-4 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-muted)]"
            aria-hidden="true"
          />
          <label htmlFor="campaign-search" className="sr-only">
            Search campaigns
          </label>
          <input
            id="campaign-search"
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by campaign name, goal, or utm_campaign..."
            className="input-field pl-9"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div>
            <label htmlFor="campaign-status-filter" className="sr-only">
              Filter by status
            </label>
            <select
              id="campaign-status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="input-field w-auto min-w-[130px]"
            >
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="draft">Draft</option>
              <option value="paused">Paused</option>
              <option value="completed">Completed</option>
            </select>
          </div>

          <div>
            <label htmlFor="campaign-goal-filter" className="sr-only">
              Filter by goal
            </label>
            <select
              id="campaign-goal-filter"
              value={goalFilter}
              onChange={(e) => setGoalFilter(e.target.value)}
              className="input-field w-auto min-w-[150px]"
            >
              <option value="all">All goals</option>
              <option value="awareness">Awareness</option>
              <option value="traffic">Website traffic</option>
              <option value="lead_gen">Lead generation</option>
              <option value="product_launch">Product launch</option>
            </select>
          </div>
        </div>
      </div>

      {/* Campaign list */}
      {filteredCampaigns.length === 0 ? (
        <div className="card-surface rounded-xl px-6 py-12 text-center">
          <FolderKanban
            className="mx-auto h-8 w-8 text-[var(--ink-muted)]"
            aria-hidden="true"
          />
          <h2 className="mt-3 text-base font-semibold text-[var(--ink)]">
            No matching campaigns
          </h2>
          <p className="mt-1 text-sm text-[var(--ink-secondary)]">
            {campaigns.length === 0
              ? "Create your first campaign to track deterministic UTM links and short-form video funnel progress."
              : "Adjust your search or status filter to view other campaigns."}
          </p>
          {canEdit && campaigns.length === 0 && (
            <button
              type="button"
              onClick={openCreateDrawer}
              className="btn-primary mt-4"
            >
              + New campaign
            </button>
          )}
        </div>
      ) : (
        <div className="grid gap-4">
          {filteredCampaigns.map((campaign) => {
            const statusMeta =
              STATUS_BADGE[campaign.status] ?? STATUS_BADGE.draft;
            const isUtmOpen = expandedUtmId === campaign.id;
            const landingUrl = utmLandingById[campaign.id] ?? "https://msbp.io";
            const utmSource = utmSourceById[campaign.id] ?? "youtube_shorts";
            const builtUtmUrl = buildUtmUrl(
              landingUrl,
              utmSource,
              campaign.utmCampaign
            );

            return (
              <article
                key={campaign.id}
                className="card-surface rounded-xl p-5"
              >
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0 flex-1 space-y-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg font-semibold text-[var(--ink)]">
                        {campaign.name}
                      </h2>
                      <span
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${statusMeta.className}`}
                      >
                        {statusMeta.label}
                      </span>
                      <span className="inline-flex items-center rounded-full border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
                        {GOAL_LABELS[campaign.goal] ?? campaign.goal}
                      </span>
                      {campaign.category && (
                        <span className="inline-flex items-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-xs text-[var(--ink-secondary)]">
                          {campaign.category.name}
                        </span>
                      )}
                    </div>

                    {campaign.description && (
                      <p className="text-sm leading-relaxed text-[var(--ink-secondary)]">
                        {campaign.description}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs text-[var(--ink-secondary)]">
                      <span className="inline-flex items-center gap-1.5 rounded-md border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-1 font-mono text-xs text-[var(--accent)]">
                        utm_campaign={campaign.utmCampaign}
                      </span>
                      <span className="rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2 py-1">
                        {formatDateWindow(campaign.startDate, campaign.endDate)}
                      </span>
                      {campaign.targetPlatforms.map((platform) => (
                        <span
                          key={platform}
                          className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[var(--ink-secondary)]"
                        >
                          {PLATFORM_LABEL_MAP[platform] ?? platform}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Funnel counters: Briefs -> Scheduled -> Published */}
                  <div className="flex shrink-0 items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--canvas)] px-3.5 py-2.5">
                    <div className="text-center px-2">
                      <p className="text-base font-semibold tabular-nums text-[var(--ink)]">
                        {campaign.recommendationCount}
                      </p>
                      <p className="text-xs text-[var(--ink-muted)]">Briefs</p>
                    </div>
                    <span
                      aria-hidden="true"
                      className="text-xs text-[var(--ink-muted)]"
                    >
                      →
                    </span>
                    <div className="text-center px-2">
                      <p className="text-base font-semibold tabular-nums text-[var(--ink)]">
                        {campaign.scheduledPostCount}
                      </p>
                      <p className="text-xs text-[var(--ink-muted)]">
                        Scheduled
                      </p>
                    </div>
                    <span
                      aria-hidden="true"
                      className="text-xs text-[var(--ink-muted)]"
                    >
                      →
                    </span>
                    <div className="text-center px-2">
                      <p className="text-base font-semibold tabular-nums text-[var(--accent)]">
                        {campaign.publishedPostCount}
                      </p>
                      <p className="text-xs text-[var(--ink-muted)]">
                        Published
                      </p>
                    </div>
                  </div>
                </div>

                {/* Action strip */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedUtmId(isUtmOpen ? null : campaign.id)
                      }
                      aria-expanded={isUtmOpen}
                      className="btn-secondary py-1.5 text-xs"
                    >
                      <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                      {isUtmOpen ? "Hide UTM builder" : "UTM link builder"}
                    </button>

                    <Link
                      href={`/studio?campaignId=${encodeURIComponent(campaign.id)}`}
                      className="btn-secondary py-1.5 text-xs"
                    >
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      Open in AI Studio
                    </Link>

                    <Link
                      href={`/calendar?campaignId=${encodeURIComponent(campaign.id)}`}
                      className="btn-secondary py-1.5 text-xs"
                    >
                      <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
                      View in Calendar
                    </Link>
                  </div>

                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => openEditDrawer(campaign)}
                      className="btn-secondary py-1.5 text-xs"
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      Edit campaign
                    </button>
                  )}
                </div>

                {/* Expandable UTM link builder */}
                {isUtmOpen && (
                  <div className="mt-3.5 rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-4">
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div className="sm:col-span-2">
                        <label
                          htmlFor={`utm-landing-${campaign.id}`}
                          className="block text-xs font-medium text-[var(--ink-secondary)]"
                        >
                          Landing page URL (HTTPS)
                        </label>
                        <input
                          id={`utm-landing-${campaign.id}`}
                          type="url"
                          value={landingUrl}
                          onChange={(e) =>
                            setUtmLandingById((prev) => ({
                              ...prev,
                              [campaign.id]: e.target.value,
                            }))
                          }
                          placeholder="https://msbp.io/demo"
                          className="input-field mt-1 font-mono text-xs"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor={`utm-source-${campaign.id}`}
                          className="block text-xs font-medium text-[var(--ink-secondary)]"
                        >
                          Platform source
                        </label>
                        <select
                          id={`utm-source-${campaign.id}`}
                          value={utmSource}
                          onChange={(e) =>
                            setUtmSourceById((prev) => ({
                              ...prev,
                              [campaign.id]: e.target.value,
                            }))
                          }
                          className="input-field mt-1 text-xs"
                        >
                          <option value="youtube_shorts">YouTube Shorts</option>
                          <option value="tiktok">TikTok</option>
                          <option value="instagram_reels">
                            Instagram Reels
                          </option>
                          <option value="social">All social</option>
                        </select>
                      </div>
                    </div>

                    <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                      <div className="min-w-0 flex-1 overflow-x-auto rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-mono text-xs text-[var(--ink)]">
                        {builtUtmUrl ??
                          "Enter a valid HTTPS landing URL to build an attribution link."}
                      </div>
                      <button
                        type="button"
                        disabled={!builtUtmUrl}
                        onClick={() => {
                          if (builtUtmUrl) {
                            void handleCopyText(
                              `utm-${campaign.id}`,
                              builtUtmUrl
                            );
                          }
                        }}
                        className="btn-primary shrink-0 py-2 text-xs"
                      >
                        {copiedId === `utm-${campaign.id}` ? (
                          <>
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                            Copy UTM link
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Create / Edit Campaign Drawer */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#171918]/40 backdrop-blur-[1px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="campaign-drawer-title"
            className="flex h-full w-full max-w-lg flex-col bg-[var(--surface)] shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] px-6 py-4">
              <div>
                <h2
                  id="campaign-drawer-title"
                  className="text-lg font-semibold text-[var(--ink)]"
                >
                  {editingId ? "Edit campaign" : "Create campaign"}
                </h2>
                <p className="text-xs text-[var(--ink-secondary)]">
                  Deterministic UTM parameters are generated automatically from the campaign name.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close drawer"
                className="rounded-lg p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <form
              onSubmit={handleSubmitCampaign}
              className="flex flex-1 flex-col overflow-y-auto px-6 py-5"
            >
              <div className="space-y-4">
                {formError && (
                  <div
                    role="alert"
                    className="rounded-lg border border-[#e7b4b4] bg-[#fdf2f2] px-3.5 py-2.5 text-sm text-[#9b1c1c]"
                  >
                    {formError}
                  </div>
                )}

                <div>
                  <label
                    htmlFor="campaign-name-input"
                    className="block text-sm font-medium text-[var(--ink)]"
                  >
                    Campaign name
                  </label>
                  <input
                    id="campaign-name-input"
                    type="text"
                    required
                    minLength={2}
                    maxLength={120}
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    placeholder="Spring Booking Push"
                    className="input-field mt-1.5"
                  />
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="campaign-goal-input"
                      className="block text-sm font-medium text-[var(--ink)]"
                    >
                      Goal
                    </label>
                    <select
                      id="campaign-goal-input"
                      value={goalInput}
                      onChange={(e) => setGoalInput(e.target.value)}
                      className="input-field mt-1.5"
                    >
                      <option value="awareness">Awareness</option>
                      <option value="traffic">Website traffic</option>
                      <option value="lead_gen">Lead generation</option>
                      <option value="product_launch">Product launch</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="campaign-status-input"
                      className="block text-sm font-medium text-[var(--ink)]"
                    >
                      Status
                    </label>
                    <select
                      id="campaign-status-input"
                      value={statusInput}
                      onChange={(e) => setStatusInput(e.target.value)}
                      className="input-field mt-1.5"
                    >
                      <option value="active">Active</option>
                      <option value="draft">Draft</option>
                      <option value="paused">Paused</option>
                      <option value="completed">Completed</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="campaign-category-input"
                    className="block text-sm font-medium text-[var(--ink)]"
                  >
                    Category (optional)
                  </label>
                  <select
                    id="campaign-category-input"
                    value={categoryIdInput}
                    onChange={(e) => setCategoryIdInput(e.target.value)}
                    className="input-field mt-1.5"
                  >
                    <option value="">No linked category</option>
                    {initialCategories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                  </select>
                </div>

                <fieldset>
                  <legend className="text-sm font-medium text-[var(--ink)]">
                    Target platforms
                  </legend>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {PLATFORM_OPTIONS.map((opt) => {
                      const checked = platformsInput.includes(opt.id);
                      return (
                        <label
                          key={opt.id}
                          className={`inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition-colors ${
                            checked
                              ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                              : "border-[var(--border)] bg-[var(--surface)] text-[var(--ink-secondary)]"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => togglePlatformSelection(opt.id)}
                            className="h-3.5 w-3.5 accent-[var(--accent)]"
                          />
                          {opt.label}
                        </label>
                      );
                    })}
                  </div>
                </fieldset>

                <div>
                  <label
                    htmlFor="campaign-utm-input"
                    className="block text-sm font-medium text-[var(--ink)]"
                  >
                    UTM campaign slug (optional)
                  </label>
                  <input
                    id="campaign-utm-input"
                    type="text"
                    value={utmInput}
                    onChange={(e) => setUtmInput(e.target.value)}
                    placeholder={previewUtmSlug(nameInput)}
                    className="input-field mt-1.5 font-mono text-xs"
                  />
                  <p className="mt-1 text-xs text-[var(--ink-muted)]">
                    Leave blank to auto-generate{" "}
                    <code className="font-mono text-[var(--accent)]">
                      {previewUtmSlug(nameInput)}
                    </code>
                    .
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="campaign-start-date"
                      className="block text-sm font-medium text-[var(--ink)]"
                    >
                      Start date
                    </label>
                    <input
                      id="campaign-start-date"
                      type="date"
                      value={startDateInput}
                      onChange={(e) => setStartDateInput(e.target.value)}
                      className="input-field mt-1.5"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="campaign-end-date"
                      className="block text-sm font-medium text-[var(--ink)]"
                    >
                      End date
                    </label>
                    <input
                      id="campaign-end-date"
                      type="date"
                      value={endDateInput}
                      onChange={(e) => setEndDateInput(e.target.value)}
                      className="input-field mt-1.5"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="campaign-description-input"
                    className="block text-sm font-medium text-[var(--ink)]"
                  >
                    Description
                  </label>
                  <textarea
                    id="campaign-description-input"
                    rows={3}
                    maxLength={1000}
                    value={descriptionInput}
                    onChange={(e) => setDescriptionInput(e.target.value)}
                    placeholder="Key messaging angle, target audience segment, and conversion goal..."
                    className="input-field mt-1.5"
                  />
                </div>
              </div>

              <div className="mt-6 flex items-center justify-end gap-2.5 border-t border-[var(--border)] pt-4">
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  className="btn-secondary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="btn-primary"
                >
                  {submitting
                    ? "Saving..."
                    : editingId
                      ? "Save changes"
                      : "Create campaign"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
