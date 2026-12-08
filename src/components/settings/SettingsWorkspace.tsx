"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  Building2,
  Check,
  Copy,
  KeyRound,
  Layers,
  Plug,
  Tag,
  Users,
  Video,
} from "lucide-react";
import type { SmmRole, UserWorkspaceMembership } from "@/lib/smm/auth";
import type { AiProviderStatus } from "@/lib/smm/gemini";
import type { MediaStorageStatus } from "@/lib/smm/media-storage";
import type { ActiveWorkspaceDetail } from "@/lib/smm/workspace-context";

export interface SettingsTeammate {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  roleName: string;
  isActive: boolean;
  createdAt: string;
}

export interface SettingsCategory {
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

export interface SettingsIntegrationsStatus {
  aiProvider: AiProviderStatus;
  mediaStorage: MediaStorageStatus;
  youtubeApiConfigured: boolean;
}

interface SettingsWorkspaceProps {
  currentUser: {
    id: string;
    email: string;
    name: string;
    role: SmmRole;
  };
  workspace: ActiveWorkspaceDetail;
  initialWorkspaces: UserWorkspaceMembership[];
  initialUsers: SettingsTeammate[];
  initialCategories: SettingsCategory[];
  integrations: SettingsIntegrationsStatus;
}

const BRAND_VOICES = [
  "Direct",
  "Educational",
  "Bold",
  "Witty",
  "Storytelling",
] as const;

const ROLE_OPTIONS: Array<{ value: SmmRole; label: string }> = [
  { value: "workspace_admin", label: "Workspace Admin" },
  { value: "marketer", label: "Marketer" },
  { value: "viewer", label: "Viewer" },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${Math.max(mb, 0.1).toFixed(1)} MB`;
}

function parseCommaList(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
    )
  );
}

export function SettingsWorkspace({
  currentUser,
  workspace,
  initialWorkspaces,
  initialUsers,
  initialCategories,
  integrations,
}: SettingsWorkspaceProps) {
  const router = useRouter();
  const isAdmin = currentUser.role === "workspace_admin";

  // 1. Brand Profile State
  const [profileName, setProfileName] = useState(workspace.name);
  const [brandVoice, setBrandVoice] = useState(workspace.brandVoice);
  const [brandContext, setBrandContext] = useState(workspace.brandContext);
  const [targetAudience, setTargetAudience] = useState(
    workspace.targetAudience
  );
  const [timezone, setTimezone] = useState(workspace.timezone);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // 2. Workspaces State
  const [workspaces, setWorkspaces] =
    useState<UserWorkspaceMembership[]>(initialWorkspaces);
  const [newWsName, setNewWsName] = useState("");
  const [newWsSlug, setNewWsSlug] = useState("");
  const [newWsVoice, setNewWsVoice] = useState<string>("Direct");
  const [newWsTimezone, setNewWsTimezone] = useState(workspace.timezone);
  const [creatingWorkspace, setCreatingWorkspace] = useState(false);
  const [switchingWorkspaceId, setSwitchingWorkspaceId] = useState<
    string | null
  >(null);
  const [workspaceFeedback, setWorkspaceFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // 3. Team State
  const [users, setUsers] = useState<SettingsTeammate[]>(initialUsers);
  const [teammateEmail, setTeammateEmail] = useState("");
  const [teammateFirstName, setTeammateFirstName] = useState("");
  const [teammateLastName, setTeammateLastName] = useState("");
  const [teammateRole, setTeammateRole] = useState<SmmRole>("marketer");
  const [teammatePassword, setTeammatePassword] = useState("");
  const [addingTeammate, setAddingTeammate] = useState(false);
  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null);
  const [teamFeedback, setTeamFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [createdTempPassword, setCreatedTempPassword] = useState<{
    email: string;
    password: string;
  } | null>(null);
  const [copiedTempPassword, setCopiedTempPassword] = useState(false);

  // 4. Trend Categories State
  const [categories, setCategories] =
    useState<SettingsCategory[]>(initialCategories);
  const [catName, setCatName] = useState("");
  const [catDescription, setCatDescription] = useState("");
  const [catKeywords, setCatKeywords] = useState("");
  const [catYoutubeCategoryId, setCatYoutubeCategoryId] = useState("");
  const [catSubreddits, setCatSubreddits] = useState("");
  const [addingCategory, setAddingCategory] = useState(false);
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(
    null
  );
  const [editCatName, setEditCatName] = useState("");
  const [editCatDescription, setEditCatDescription] = useState("");
  const [editCatKeywords, setEditCatKeywords] = useState("");
  const [editCatYoutubeCategoryId, setEditCatYoutubeCategoryId] = useState("");
  const [editCatSubreddits, setEditCatSubreddits] = useState("");
  const [savingCategoryId, setSavingCategoryId] = useState<string | null>(null);
  const [confirmDeleteCategoryId, setConfirmDeleteCategoryId] = useState<
    string | null
  >(null);
  const [deletingCategoryId, setDeletingCategoryId] = useState<string | null>(
    null
  );
  const [togglingCategoryId, setTogglingCategoryId] = useState<string | null>(
    null
  );
  const [categoryFeedback, setCategoryFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  async function handleSaveBrandProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;

    setSavingProfile(true);
    setProfileFeedback(null);

    try {
      const res = await fetch("/api/v1/workspaces/current", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: profileName,
          brandVoice,
          brandContext,
          targetAudience,
          timezone,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        detail?: string;
        workspace?: ActiveWorkspaceDetail;
      };

      if (!res.ok) {
        setProfileFeedback({
          type: "error",
          text: data.detail ?? "Could not save brand profile changes.",
        });
        return;
      }

      if (data.workspace) {
        setWorkspaces((prev) =>
          prev.map((ws) =>
            ws.id === data.workspace!.id
              ? {
                  ...ws,
                  name: data.workspace!.name,
                  brandVoice: data.workspace!.brandVoice,
                  timezone: data.workspace!.timezone,
                }
              : ws
          )
        );
      }

      setProfileFeedback({
        type: "success",
        text: "Brand profile saved.",
      });
      router.refresh();
    } catch {
      setProfileFeedback({
        type: "error",
        text: "Network error while saving brand profile.",
      });
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleCreateWorkspace(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;

    setCreatingWorkspace(true);
    setWorkspaceFeedback(null);

    try {
      const payload: {
        name: string;
        slug?: string;
        brandVoice: string;
        timezone: string;
      } = {
        name: newWsName,
        brandVoice: newWsVoice,
        timezone: newWsTimezone,
      };
      if (newWsSlug.trim()) {
        payload.slug = newWsSlug.trim().toLowerCase();
      }

      const res = await fetch("/api/v1/workspaces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = (await res.json().catch(() => ({}))) as {
        detail?: string;
        categoriesSeeded?: number;
        workspace?: {
          id: string;
          name: string;
          slug: string;
          brandVoice: string;
          timezone: string;
          status: string;
        };
      };

      if (!res.ok || !data.workspace) {
        setWorkspaceFeedback({
          type: "error",
          text: data.detail ?? "Could not create workspace.",
        });
        return;
      }

      const created = data.workspace;
      setWorkspaces((prev) =>
        [
          ...prev,
          {
            id: created.id,
            name: created.name,
            slug: created.slug,
            role: "workspace_admin" as const,
            brandVoice: created.brandVoice,
            timezone: created.timezone,
            status: created.status,
          },
        ].sort((a, b) => a.name.localeCompare(b.name))
      );

      setNewWsName("");
      setNewWsSlug("");
      setWorkspaceFeedback({
        type: "success",
        text: `Workspace "${created.name}" created with ${data.categoriesSeeded ?? 6} starter trend categories.`,
      });
      router.refresh();
    } catch {
      setWorkspaceFeedback({
        type: "error",
        text: "Network error while creating workspace.",
      });
    } finally {
      setCreatingWorkspace(false);
    }
  }

  async function handleSwitchWorkspace(targetId: string) {
    if (targetId === workspace.id) return;
    setSwitchingWorkspaceId(targetId);
    setWorkspaceFeedback(null);

    try {
      const res = await fetch("/api/v1/workspaces/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: targetId }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        detail?: string;
      };
      if (!res.ok) {
        setWorkspaceFeedback({
          type: "error",
          text: data.detail ?? "Unable to switch workspace.",
        });
        return;
      }
      router.refresh();
    } catch {
      setWorkspaceFeedback({
        type: "error",
        text: "Network error while switching workspace.",
      });
    } finally {
      setSwitchingWorkspaceId(null);
    }
  }

  async function handleAddTeammate(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;

    setAddingTeammate(true);
    setTeamFeedback(null);
    setCreatedTempPassword(null);
    setCopiedTempPassword(false);

    try {
      const payload: {
        email: string;
        firstName: string;
        lastName: string;
        roleName: SmmRole;
        password?: string;
      } = {
        email: teammateEmail,
        firstName: teammateFirstName,
        lastName: teammateLastName,
        roleName: teammateRole,
      };
      if (teammatePassword.trim()) {
        payload.password = teammatePassword;
      }

      const res = await fetch("/api/v1/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = (await res.json().catch(() => ({}))) as {
        detail?: string;
        user?: SettingsTeammate;
        initialPassword?: string;
      };

      if (!res.ok || !data.user) {
        setTeamFeedback({
          type: "error",
          text: data.detail ?? "Could not add teammate.",
        });
        return;
      }

      setUsers((prev) => [...prev, data.user!]);
      if (data.initialPassword) {
        setCreatedTempPassword({
          email: data.user.email,
          password: data.initialPassword,
        });
      }

      setTeammateEmail("");
      setTeammateFirstName("");
      setTeammateLastName("");
      setTeammatePassword("");
      setTeamFeedback({
        type: "success",
        text: `Added ${data.user.firstName} ${data.user.lastName} to ${workspace.name}.`,
      });
    } catch {
      setTeamFeedback({
        type: "error",
        text: "Network error while adding teammate.",
      });
    } finally {
      setAddingTeammate(false);
    }
  }

  async function handleUpdateTeammate(
    userId: string,
    patch: { roleName?: SmmRole; isActive?: boolean }
  ) {
    if (!isAdmin) return;
    setUpdatingUserId(userId);
    setTeamFeedback(null);

    try {
      const res = await fetch(`/api/v1/users/${userId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = (await res.json().catch(() => ({}))) as {
        detail?: string;
        user?: SettingsTeammate;
      };

      if (!res.ok || !data.user) {
        setTeamFeedback({
          type: "error",
          text: data.detail ?? "Could not update teammate.",
        });
        return;
      }

      setUsers((prev) =>
        prev.map((u) => (u.id === userId ? data.user! : u))
      );
      setTeamFeedback({
        type: "success",
        text: `Updated ${data.user.email}.`,
      });
      if (userId === currentUser.id) {
        router.refresh();
      }
    } catch {
      setTeamFeedback({
        type: "error",
        text: "Network error while updating teammate.",
      });
    } finally {
      setUpdatingUserId(null);
    }
  }

  async function handleAddCategory(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;

    setAddingCategory(true);
    setCategoryFeedback(null);

    try {
      const res = await fetch("/api/v1/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: catName,
          description: catDescription,
          keywords: parseCommaList(catKeywords),
          youtubeCategoryId: catYoutubeCategoryId.trim() || null,
          subreddits: parseCommaList(catSubreddits),
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        detail?: string;
        category?: SettingsCategory;
      };

      if (!res.ok || !data.category) {
        setCategoryFeedback({
          type: "error",
          text: data.detail ?? "Could not create trend category.",
        });
        return;
      }

      setCategories((prev) => [...prev, data.category!]);
      setCatName("");
      setCatDescription("");
      setCatKeywords("");
      setCatYoutubeCategoryId("");
      setCatSubreddits("");
      setCategoryFeedback({
        type: "success",
        text: `Added trend category "${data.category.name}".`,
      });
    } catch {
      setCategoryFeedback({
        type: "error",
        text: "Network error while creating trend category.",
      });
    } finally {
      setAddingCategory(false);
    }
  }

  function startEditCategory(category: SettingsCategory) {
    setConfirmDeleteCategoryId(null);
    setCategoryFeedback(null);
    setEditingCategoryId(category.id);
    setEditCatName(category.name);
    setEditCatDescription(category.description);
    setEditCatKeywords(category.keywords.join(", "));
    setEditCatYoutubeCategoryId(category.youtubeCategoryId ?? "");
    setEditCatSubreddits(category.subreddits.join(", "));
  }

  function cancelEditCategory() {
    setEditingCategoryId(null);
    setEditCatName("");
    setEditCatDescription("");
    setEditCatKeywords("");
    setEditCatYoutubeCategoryId("");
    setEditCatSubreddits("");
  }

  async function handleSaveCategory(e: React.FormEvent, categoryId: string) {
    e.preventDefault();
    if (!isAdmin) return;

    setSavingCategoryId(categoryId);
    setCategoryFeedback(null);

    try {
      const res = await fetch(`/api/v1/categories/${categoryId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editCatName,
          description: editCatDescription,
          keywords: parseCommaList(editCatKeywords),
          youtubeCategoryId: editCatYoutubeCategoryId.trim() || null,
          subreddits: parseCommaList(editCatSubreddits),
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        detail?: string;
        category?: SettingsCategory;
      };

      if (!res.ok || !data.category) {
        setCategoryFeedback({
          type: "error",
          text: data.detail ?? "Could not save trend category changes.",
        });
        return;
      }

      setCategories((prev) =>
        prev.map((c) => (c.id === categoryId ? data.category! : c))
      );
      cancelEditCategory();
      setCategoryFeedback({
        type: "success",
        text: `Saved changes to "${data.category.name}".`,
      });
    } catch {
      setCategoryFeedback({
        type: "error",
        text: "Network error while saving trend category.",
      });
    } finally {
      setSavingCategoryId(null);
    }
  }

  async function handleDeleteCategory(category: SettingsCategory) {
    if (!isAdmin) return;
    setDeletingCategoryId(category.id);
    setCategoryFeedback(null);

    try {
      const res = await fetch(`/api/v1/categories/${category.id}`, {
        method: "DELETE",
      });

      const data = (await res.json().catch(() => ({}))) as {
        detail?: string;
        deleted?: boolean;
      };

      if (!res.ok) {
        setCategoryFeedback({
          type: "error",
          text: data.detail ?? "Could not delete trend category.",
        });
        return;
      }

      setCategories((prev) => prev.filter((c) => c.id !== category.id));
      if (editingCategoryId === category.id) {
        cancelEditCategory();
      }
      setConfirmDeleteCategoryId(null);
      setCategoryFeedback({
        type: "success",
        text: `Deleted trend category "${category.name}".`,
      });
    } catch {
      setCategoryFeedback({
        type: "error",
        text: "Network error while deleting trend category.",
      });
    } finally {
      setDeletingCategoryId(null);
    }
  }

  async function handleToggleCategory(category: SettingsCategory) {
    if (!isAdmin) return;
    setTogglingCategoryId(category.id);
    setCategoryFeedback(null);

    try {
      const res = await fetch(`/api/v1/categories/${category.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !category.isActive }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        detail?: string;
        category?: SettingsCategory;
      };

      if (!res.ok || !data.category) {
        setCategoryFeedback({
          type: "error",
          text: data.detail ?? "Could not update category status.",
        });
        return;
      }

      setCategories((prev) =>
        prev.map((c) => (c.id === category.id ? data.category! : c))
      );
    } catch {
      setCategoryFeedback({
        type: "error",
        text: "Network error while updating category.",
      });
    } finally {
      setTogglingCategoryId(null);
    }
  }

  async function handleCopyTempPassword() {
    if (!createdTempPassword) return;
    try {
      await navigator.clipboard.writeText(createdTempPassword.password);
      setCopiedTempPassword(true);
    } catch {
      setCopiedTempPassword(false);
    }
  }

  const storageStatusLabel = integrations.mediaStorage.r2Configured
    ? "Cloudflare R2 connected"
    : integrations.mediaStorage.activeUploadProvider === "local_dev"
      ? "Local dev uploads and external URLs"
      : "External HTTPS URLs active (R2 optional)";

  return (
    <div className="space-y-8">
      {/* Page Header */}
      <div className="border-b border-[var(--border)] pb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--ink)]">
          Workspace settings
        </h1>
        <p className="mt-1.5 max-w-2xl text-sm text-[var(--ink-secondary)]">
          Manage brand context for AI Post Studio, create isolated workspaces,
          assign teammate roles, configure trend categories, and inspect
          platform connectors.
        </p>
      </div>

      {/* Section 1: Workspace Brand Profile */}
      <section className="card-surface rounded-xl p-6 space-y-5">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2.5">
            <Building2
              className="h-5 w-5 text-[var(--accent)]"
              aria-hidden="true"
            />
            <div>
              <h2 className="text-base font-semibold text-[var(--ink)]">
                Workspace brand profile
              </h2>
              <p className="text-xs text-[var(--ink-secondary)]">
                Guides Gemini script hooks, captions, and scheduling timezone
              </p>
            </div>
          </div>
          <span className="font-mono text-xs text-[var(--ink-muted)]">
            {workspace.slug}
          </span>
        </div>

        {!isAdmin && (
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-subtle)] px-4 py-3 text-xs text-[var(--ink-secondary)]">
            Only workspace administrators can edit brand profile settings,
            manage teammates, or modify trend categories.
          </div>
        )}

        {profileFeedback && (
          <div
            role={profileFeedback.type === "error" ? "alert" : "status"}
            className={`rounded-lg border px-3.5 py-2.5 text-xs ${
              profileFeedback.type === "success"
                ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]"
                : "border-[#f8c6c2] bg-[#feeceb] text-[#b42318]"
            }`}
          >
            {profileFeedback.text}
          </div>
        )}

        <form onSubmit={handleSaveBrandProfile} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label
                htmlFor="profile-name"
                className="mb-1.5 block text-xs font-medium text-[var(--ink)]"
              >
                Workspace name
              </label>
              <input
                id="profile-name"
                type="text"
                required
                disabled={!isAdmin}
                value={profileName}
                onChange={(e) => setProfileName(e.target.value)}
                className="input-field"
              />
            </div>

            <div>
              <label
                htmlFor="profile-brand-voice"
                className="mb-1.5 block text-xs font-medium text-[var(--ink)]"
              >
                Brand voice
              </label>
              <select
                id="profile-brand-voice"
                disabled={!isAdmin}
                value={brandVoice}
                onChange={(e) => setBrandVoice(e.target.value)}
                className="input-field"
              >
                {BRAND_VOICES.map((voice) => (
                  <option key={voice} value={voice}>
                    {voice}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="profile-timezone"
                className="mb-1.5 block text-xs font-medium text-[var(--ink)]"
              >
                Timezone
              </label>
              <input
                id="profile-timezone"
                type="text"
                required
                disabled={!isAdmin}
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                placeholder="America/New_York"
                className="input-field font-mono"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="profile-target-audience"
              className="mb-1.5 block text-xs font-medium text-[var(--ink)]"
            >
              Target audience
            </label>
            <input
              id="profile-target-audience"
              type="text"
              disabled={!isAdmin}
              value={targetAudience}
              onChange={(e) => setTargetAudience(e.target.value)}
              placeholder="Small business owners, local service operators, and marketers"
              className="input-field"
            />
          </div>

          <div>
            <label
              htmlFor="profile-brand-context"
              className="mb-1.5 block text-xs font-medium text-[var(--ink)]"
            >
              Brand context
            </label>
            <textarea
              id="profile-brand-context"
              rows={3}
              disabled={!isAdmin}
              value={brandContext}
              onChange={(e) => setBrandContext(e.target.value)}
              placeholder="Describe what your business offers, proof points, and topics to emphasize in vertical video scripts."
              className="input-field"
            />
          </div>

          {isAdmin && (
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingProfile}
                className="btn-primary"
              >
                {savingProfile ? "Saving changes..." : "Save brand profile"}
              </button>
            </div>
          )}
        </form>
      </section>

      {/* Section 2: Workspaces & Team */}
      <section className="card-surface rounded-xl p-6 space-y-6">
        <div className="flex items-center gap-2.5">
          <Users
            className="h-5 w-5 text-[var(--accent)]"
            aria-hidden="true"
          />
          <div>
            <h2 className="text-base font-semibold text-[var(--ink)]">
              Workspaces and team
            </h2>
            <p className="text-xs text-[var(--ink-secondary)]">
              Every workspace is isolated under PostgreSQL 16 Row-Level Security
            </p>
          </div>
        </div>

        {/* Authorized Workspaces + Create New Workspace */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-5">
            <h3 className="text-sm font-semibold text-[var(--ink)]">
              Your workspaces
            </h3>
            <ul className="space-y-2">
              {workspaces.map((ws) => {
                const isCurrent = ws.id === workspace.id;
                return (
                  <li
                    key={ws.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--canvas)] px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-[var(--ink)]">
                        {ws.name}
                      </div>
                      <div className="truncate font-mono text-[11px] text-[var(--ink-muted)]">
                        {ws.slug}
                      </div>
                    </div>
                    {isCurrent ? (
                      <span className="shrink-0 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--accent)]">
                        Active
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={switchingWorkspaceId === ws.id}
                        onClick={() => handleSwitchWorkspace(ws.id)}
                        className="btn-secondary py-1 px-2.5 text-xs"
                      >
                        {switchingWorkspaceId === ws.id
                          ? "Switching..."
                          : "Switch"}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>

          {isAdmin && (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-4 space-y-4 lg:col-span-7">
              <div>
                <h3 className="text-sm font-semibold text-[var(--ink)]">
                  Create new workspace
                </h3>
                <p className="text-xs text-[var(--ink-secondary)]">
                  Provisions a fresh isolated tenant with 6 starter trend
                  categories.
                </p>
              </div>

              {workspaceFeedback && (
                <div
                  role={workspaceFeedback.type === "error" ? "alert" : "status"}
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    workspaceFeedback.type === "success"
                      ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "border-[#f8c6c2] bg-[#feeceb] text-[#b42318]"
                  }`}
                >
                  {workspaceFeedback.text}
                </div>
              )}

              <form onSubmit={handleCreateWorkspace} className="space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="new-workspace-name"
                      className="mb-1 block text-xs font-medium text-[var(--ink)]"
                    >
                      New workspace name
                    </label>
                    <input
                      id="new-workspace-name"
                      type="text"
                      required
                      minLength={2}
                      value={newWsName}
                      onChange={(e) => setNewWsName(e.target.value)}
                      placeholder="Niche Test Restaurants"
                      className="input-field"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="new-workspace-slug"
                      className="mb-1 block text-xs font-medium text-[var(--ink)]"
                    >
                      Workspace URL slug (optional)
                    </label>
                    <input
                      id="new-workspace-slug"
                      type="text"
                      value={newWsSlug}
                      onChange={(e) => setNewWsSlug(e.target.value)}
                      placeholder="niche-test-restaurants"
                      className="input-field font-mono"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="new-workspace-voice"
                      className="mb-1 block text-xs font-medium text-[var(--ink)]"
                    >
                      New workspace brand voice
                    </label>
                    <select
                      id="new-workspace-voice"
                      value={newWsVoice}
                      onChange={(e) => setNewWsVoice(e.target.value)}
                      className="input-field"
                    >
                      {BRAND_VOICES.map((voice) => (
                        <option key={voice} value={voice}>
                          {voice}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="new-workspace-timezone"
                      className="mb-1 block text-xs font-medium text-[var(--ink)]"
                    >
                      New workspace timezone
                    </label>
                    <input
                      id="new-workspace-timezone"
                      type="text"
                      value={newWsTimezone}
                      onChange={(e) => setNewWsTimezone(e.target.value)}
                      className="input-field font-mono"
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={creatingWorkspace}
                    className="btn-primary"
                  >
                    {creatingWorkspace
                      ? "Creating workspace..."
                      : "Create workspace"}
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>

        {/* Teammates Management (workspace_admin only) */}
        {isAdmin && (
          <div className="border-t border-[var(--border)] pt-6 space-y-5">
            <div>
              <h3 className="text-sm font-semibold text-[var(--ink)]">
                Workspace teammates
              </h3>
              <p className="text-xs text-[var(--ink-secondary)]">
                Add teammates and control workspace administrator, marketer, or
                read-only viewer access.
              </p>
            </div>

            {teamFeedback && (
              <div
                role={teamFeedback.type === "error" ? "alert" : "status"}
                className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                  teamFeedback.type === "success"
                    ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "border-[#f8c6c2] bg-[#feeceb] text-[#b42318]"
                }`}
              >
                {teamFeedback.text}
              </div>
            )}

            {createdTempPassword && (
              <div
                role="status"
                className="rounded-lg border border-[#f2dca8] bg-[#fdf4e3] p-4 space-y-2"
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-[#9a5b09]">
                  <KeyRound className="h-4 w-4" aria-hidden="true" />
                  One-time temporary password for {createdTempPassword.email}
                </div>
                <p className="text-xs text-[#7c4907]">
                  Share this temporary password securely. It is shown once and
                  cannot be retrieved later.
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <code className="rounded-md border border-[#f2dca8] bg-white px-3 py-1.5 font-mono text-xs font-semibold text-[var(--ink)]">
                    {createdTempPassword.password}
                  </code>
                  <button
                    type="button"
                    onClick={handleCopyTempPassword}
                    className="btn-secondary py-1.5 px-3 text-xs"
                  >
                    {copiedTempPassword ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        Copy password
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}

            {/* Add Teammate Form */}
            <form
              onSubmit={handleAddTeammate}
              className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-4 space-y-3"
            >
              <div className="text-xs font-semibold text-[var(--ink)]">
                Add teammate
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <div>
                  <label
                    htmlFor="teammate-email"
                    className="mb-1 block text-xs font-medium text-[var(--ink)]"
                  >
                    Teammate email
                  </label>
                  <input
                    id="teammate-email"
                    type="email"
                    required
                    value={teammateEmail}
                    onChange={(e) => setTeammateEmail(e.target.value)}
                    placeholder="viewer@yourbusiness.com"
                    className="input-field"
                  />
                </div>
                <div>
                  <label
                    htmlFor="teammate-first-name"
                    className="mb-1 block text-xs font-medium text-[var(--ink)]"
                  >
                    First name
                  </label>
                  <input
                    id="teammate-first-name"
                    type="text"
                    required
                    value={teammateFirstName}
                    onChange={(e) => setTeammateFirstName(e.target.value)}
                    placeholder="Jordan"
                    className="input-field"
                  />
                </div>
                <div>
                  <label
                    htmlFor="teammate-last-name"
                    className="mb-1 block text-xs font-medium text-[var(--ink)]"
                  >
                    Last name
                  </label>
                  <input
                    id="teammate-last-name"
                    type="text"
                    required
                    value={teammateLastName}
                    onChange={(e) => setTeammateLastName(e.target.value)}
                    placeholder="Lee"
                    className="input-field"
                  />
                </div>
                <div>
                  <label
                    htmlFor="teammate-role"
                    className="mb-1 block text-xs font-medium text-[var(--ink)]"
                  >
                    Teammate role
                  </label>
                  <select
                    id="teammate-role"
                    value={teammateRole}
                    onChange={(e) =>
                      setTeammateRole(e.target.value as SmmRole)
                    }
                    className="input-field"
                  >
                    {ROLE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="teammate-password"
                    className="mb-1 block text-xs font-medium text-[var(--ink)]"
                  >
                    Initial password (optional)
                  </label>
                  <input
                    id="teammate-password"
                    type="password"
                    minLength={8}
                    value={teammatePassword}
                    onChange={(e) => setTeammatePassword(e.target.value)}
                    placeholder="Auto-generate"
                    className="input-field"
                  />
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={addingTeammate}
                  className="btn-primary"
                >
                  {addingTeammate ? "Adding teammate..." : "Add teammate"}
                </button>
              </div>
            </form>

            {/* Teammates Table */}
            <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
              <table className="w-full border-collapse text-left text-sm">
                <thead className="bg-[var(--surface-subtle)] text-xs font-medium text-[var(--ink-secondary)]">
                  <tr>
                    <th className="px-4 py-2.5">Teammate</th>
                    <th className="px-4 py-2.5">Email</th>
                    <th className="px-4 py-2.5">Role</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)] bg-[var(--surface)]">
                  {users.map((member) => {
                    const isSelf = member.id === currentUser.id;
                    const busy = updatingUserId === member.id;
                    return (
                      <tr key={member.id}>
                        <td className="px-4 py-3 font-medium text-[var(--ink)]">
                          {member.firstName} {member.lastName}
                          {isSelf && (
                            <span className="ml-2 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                              You
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-[var(--ink-secondary)]">
                          {member.email}
                        </td>
                        <td className="px-4 py-3">
                          <select
                            aria-label={`Role for ${member.email}`}
                            disabled={busy}
                            value={member.roleName}
                            onChange={(e) =>
                              handleUpdateTeammate(member.id, {
                                roleName: e.target.value as SmmRole,
                              })
                            }
                            className="rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink)]"
                          >
                            {ROLE_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${
                              member.isActive
                                ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]"
                            }`}
                          >
                            {member.isActive ? "Active" : "Inactive"}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            disabled={busy || isSelf}
                            onClick={() =>
                              handleUpdateTeammate(member.id, {
                                isActive: !member.isActive,
                              })
                            }
                            className="btn-secondary py-1 px-2.5 text-xs"
                          >
                            {member.isActive ? "Deactivate" : "Reactivate"}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Section 3: Trend Categories */}
      <section className="card-surface rounded-xl p-6 space-y-5">
        <div className="flex items-center gap-2.5">
          <Tag className="h-5 w-5 text-[var(--accent)]" aria-hidden="true" />
          <div>
            <h2 className="text-base font-semibold text-[var(--ink)]">
              Trend categories
            </h2>
            <p className="text-xs text-[var(--ink-secondary)]">
              Customize industry niches monitored by Google Trends, News RSS,
              and YouTube Shorts feeds
            </p>
          </div>
        </div>

        {categoryFeedback && (
          <div
            role={categoryFeedback.type === "error" ? "alert" : "status"}
            className={`rounded-lg border px-3.5 py-2.5 text-xs ${
              categoryFeedback.type === "success"
                ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]"
                : "border-[#f8c6c2] bg-[#feeceb] text-[#b42318]"
            }`}
          >
            {categoryFeedback.text}
          </div>
        )}

        {isAdmin && (
          <form
            onSubmit={handleAddCategory}
            className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-4 space-y-3"
          >
            <div className="text-xs font-semibold text-[var(--ink)]">
              Add trend category
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div>
                <label
                  htmlFor="category-name"
                  className="mb-1 block text-xs font-medium text-[var(--ink)]"
                >
                  Category name
                </label>
                <input
                  id="category-name"
                  type="text"
                  required
                  minLength={2}
                  value={catName}
                  onChange={(e) => setCatName(e.target.value)}
                  placeholder="Local Bakeries"
                  className="input-field"
                />
              </div>
              <div>
                <label
                  htmlFor="category-keywords"
                  className="mb-1 block text-xs font-medium text-[var(--ink)]"
                >
                  Keywords (comma-separated)
                </label>
                <input
                  id="category-keywords"
                  type="text"
                  value={catKeywords}
                  onChange={(e) => setCatKeywords(e.target.value)}
                  placeholder="sourdough, bakery promos, morning cafe"
                  className="input-field"
                />
              </div>
              <div>
                <label
                  htmlFor="category-description"
                  className="mb-1 block text-xs font-medium text-[var(--ink)]"
                >
                  Category description
                </label>
                <input
                  id="category-description"
                  type="text"
                  value={catDescription}
                  onChange={(e) => setCatDescription(e.target.value)}
                  placeholder="Artisan pastry drops and neighborhood cafe specials"
                  className="input-field"
                />
              </div>
              <div>
                <label
                  htmlFor="category-youtube-id"
                  className="mb-1 block text-xs font-medium text-[var(--ink)]"
                >
                  YouTube category ID (optional)
                </label>
                <input
                  id="category-youtube-id"
                  type="text"
                  maxLength={20}
                  value={catYoutubeCategoryId}
                  onChange={(e) => setCatYoutubeCategoryId(e.target.value)}
                  placeholder="26"
                  className="input-field font-mono"
                />
              </div>
              <div className="md:col-span-2">
                <label
                  htmlFor="category-subreddits"
                  className="mb-1 block text-xs font-medium text-[var(--ink)]"
                >
                  Subreddits (comma-separated, optional)
                </label>
                <input
                  id="category-subreddits"
                  type="text"
                  value={catSubreddits}
                  onChange={(e) => setCatSubreddits(e.target.value)}
                  placeholder="Baking, Coffee"
                  className="input-field"
                />
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={addingCategory}
                className="btn-primary"
              >
                {addingCategory ? "Adding category..." : "Add category"}
              </button>
            </div>
          </form>
        )}

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {categories.map((cat) => {
            const isEditing = isAdmin && editingCategoryId === cat.id;
            const isConfirmingDelete =
              isAdmin && confirmDeleteCategoryId === cat.id;
            const isBusy =
              togglingCategoryId === cat.id ||
              savingCategoryId === cat.id ||
              deletingCategoryId === cat.id;

            return (
              <div
                key={cat.id}
                className="flex flex-col justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-4"
              >
                {isEditing ? (
                  <form
                    onSubmit={(e) => handleSaveCategory(e, cat.id)}
                    className="space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--ink)]">
                        Edit category
                      </span>
                      <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                        {cat.slug}
                      </span>
                    </div>

                    <div className="space-y-2.5">
                      <div>
                        <label
                          htmlFor={`edit-category-name-${cat.id}`}
                          className="mb-1 block text-xs font-medium text-[var(--ink)]"
                        >
                          Edit category name
                        </label>
                        <input
                          id={`edit-category-name-${cat.id}`}
                          type="text"
                          required
                          minLength={2}
                          value={editCatName}
                          onChange={(e) => setEditCatName(e.target.value)}
                          className="input-field"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor={`edit-category-description-${cat.id}`}
                          className="mb-1 block text-xs font-medium text-[var(--ink)]"
                        >
                          Edit category description
                        </label>
                        <input
                          id={`edit-category-description-${cat.id}`}
                          type="text"
                          value={editCatDescription}
                          onChange={(e) =>
                            setEditCatDescription(e.target.value)
                          }
                          className="input-field"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor={`edit-category-keywords-${cat.id}`}
                          className="mb-1 block text-xs font-medium text-[var(--ink)]"
                        >
                          Edit keywords (comma-separated)
                        </label>
                        <input
                          id={`edit-category-keywords-${cat.id}`}
                          type="text"
                          value={editCatKeywords}
                          onChange={(e) => setEditCatKeywords(e.target.value)}
                          className="input-field"
                        />
                      </div>

                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <div>
                          <label
                            htmlFor={`edit-category-youtube-id-${cat.id}`}
                            className="mb-1 block text-xs font-medium text-[var(--ink)]"
                          >
                            Edit YouTube category ID (optional)
                          </label>
                          <input
                            id={`edit-category-youtube-id-${cat.id}`}
                            type="text"
                            maxLength={20}
                            value={editCatYoutubeCategoryId}
                            onChange={(e) =>
                              setEditCatYoutubeCategoryId(e.target.value)
                            }
                            placeholder="26"
                            className="input-field font-mono"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor={`edit-category-subreddits-${cat.id}`}
                            className="mb-1 block text-xs font-medium text-[var(--ink)]"
                          >
                            Edit subreddits (comma-separated, optional)
                          </label>
                          <input
                            id={`edit-category-subreddits-${cat.id}`}
                            type="text"
                            value={editCatSubreddits}
                            onChange={(e) =>
                              setEditCatSubreddits(e.target.value)
                            }
                            placeholder="Baking, Coffee"
                            className="input-field"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] pt-3">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={cancelEditCategory}
                        className="btn-secondary py-1 px-2.5 text-xs"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={isBusy}
                        className="btn-primary py-1 px-3 text-xs"
                      >
                        {savingCategoryId === cat.id
                          ? "Saving..."
                          : "Save category"}
                      </button>
                    </div>
                  </form>
                ) : (
                  <>
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-semibold text-[var(--ink)]">
                            {cat.name}
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                              {cat.slug}
                            </span>
                            {cat.youtubeCategoryId && (
                              <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-secondary)]">
                                YouTube #{cat.youtubeCategoryId}
                              </span>
                            )}
                          </div>
                        </div>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                            cat.isActive
                              ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]"
                              : "border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]"
                          }`}
                        >
                          {cat.isActive ? "Active" : "Paused"}
                        </span>
                      </div>

                      {cat.description && (
                        <p className="text-xs text-[var(--ink-secondary)]">
                          {cat.description}
                        </p>
                      )}

                      {(cat.keywords.length > 0 ||
                        cat.subreddits.length > 0) && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {cat.keywords.map((kw) => (
                            <span
                              key={kw}
                              className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)]"
                            >
                              {kw}
                            </span>
                          ))}
                          {cat.subreddits.map((sub) => (
                            <span
                              key={sub}
                              className="rounded-md border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[11px] text-[var(--accent)]"
                            >
                              r/{sub}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-2.5 text-xs text-[var(--ink-muted)]">
                      <span className="tabular-nums">
                        {cat.signalCount} signals, {cat.hashtagCount} hashtags
                      </span>
                      {isAdmin && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {isConfirmingDelete ? (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleDeleteCategory(cat)}
                                className="rounded-md border border-[#f8c6c2] bg-[#b42318] px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-[#912018] cursor-pointer disabled:opacity-55"
                              >
                                {deletingCategoryId === cat.id
                                  ? "Deleting..."
                                  : "Confirm delete"}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmDeleteCategoryId(null)}
                                className="btn-secondary py-1 px-2.5 text-xs"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                aria-label={`Edit ${cat.name}`}
                                disabled={isBusy}
                                onClick={() => startEditCategory(cat)}
                                className="btn-secondary py-1 px-2.5 text-xs"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleToggleCategory(cat)}
                                className="btn-secondary py-1 px-2.5 text-xs"
                              >
                                {cat.isActive ? "Pause" : "Activate"}
                              </button>
                              <button
                                type="button"
                                aria-label={`Delete ${cat.name}`}
                                disabled={isBusy}
                                onClick={() => {
                                  setEditingCategoryId(null);
                                  setConfirmDeleteCategoryId(cat.id);
                                }}
                                className="rounded-md border border-[#f8c6c2] bg-[var(--surface)] px-2.5 py-1 text-xs font-medium text-[#b42318] transition-colors hover:bg-[#feeceb] cursor-pointer disabled:opacity-55"
                              >
                                Delete
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Section 4: Integrations & Roadmap Connectors */}
      <section className="card-surface rounded-xl p-6 space-y-6">
        <div className="flex items-center gap-2.5">
          <Plug className="h-5 w-5 text-[var(--accent)]" aria-hidden="true" />
          <div>
            <h2 className="text-base font-semibold text-[var(--ink)]">
              Integrations and roadmap connectors
            </h2>
            <p className="text-xs text-[var(--ink-secondary)]">
              Live zero-cost v1 connector health and upcoming Phase 2 and Phase
              3 automation seams
            </p>
          </div>
        </div>

        {/* Live v1 Integration Health */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[var(--ink)]">
                Gemini 2.5 Flash
              </span>
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                  integrations.aiProvider.configured
                    ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "border-[#f2dca8] bg-[#fdf4e3] text-[#9a5b09]"
                }`}
              >
                {integrations.aiProvider.configured
                  ? "Connected"
                  : "Deterministic fallback"}
              </span>
            </div>
            <p className="text-xs text-[var(--ink-secondary)]">
              Active model:{" "}
              <span className="font-mono text-[var(--ink)]">
                {integrations.aiProvider.model}
              </span>
              . Powers AI Post Studio scripts, hashtag optimization, and weekly
              retrospectives.
            </p>
          </div>

          <div className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[var(--ink)]">
                YouTube Data API v3
              </span>
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                  integrations.youtubeApiConfigured
                    ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]"
                }`}
              >
                {integrations.youtubeApiConfigured
                  ? "Connected"
                  : "Optional key not set"}
              </span>
            </div>
            <p className="text-xs text-[var(--ink-secondary)]">
              Supplies YouTube Shorts trend ingestion and 1-unit batch stats
              sync for published Shorts.
            </p>
          </div>

          <div className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[var(--ink)]">
                Google Trends &amp; News RSS
              </span>
              <span className="rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                Active (zero-cost RSS)
              </span>
            </div>
            <p className="text-xs text-[var(--ink-secondary)]">
              Continuously monitors daily general trends and category news
              signals without requiring an API key.
            </p>
          </div>

          <div className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-semibold text-[var(--ink)]">
                External URL + Cloudflare R2 storage
              </span>
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                  integrations.mediaStorage.r2Configured
                    ? "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]"
                }`}
              >
                {storageStatusLabel}
              </span>
            </div>
            <p className="text-xs text-[var(--ink-secondary)]">
              Workspace media quota:{" "}
              <span className="font-mono text-[var(--ink)] tabular-nums">
                {formatBytes(workspace.storageUsedBytes)} /{" "}
                {formatBytes(workspace.storageQuotaBytes)}
              </span>
              . Supports Google Drive, Dropbox, and direct R2 uploads.
            </p>
          </div>
        </div>

        {/* Phase 2 & Phase 3 Roadmap Cards */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface-subtle)] p-5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[var(--ink)]">
                <Layers
                  className="h-4 w-4 text-[var(--accent)]"
                  aria-hidden="true"
                />
                <h3 className="text-sm font-semibold">
                  Phase 2: Direct Auto-Publishing OAuth &amp; Instagram Hashtag
                  Search
                </h3>
              </div>
              <span className="shrink-0 rounded-full border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]">
                Roadmap
              </span>
            </div>
            <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
              Connect verified YouTube Data API v3 upload OAuth, TikTok Content
              Posting API, and Meta Instagram Graph API accounts for one-click
              auto-publishing and live Instagram hashtag search. Version 1 ships
              with zero-cost Assisted Publish Kits and full schema readiness.
            </p>
          </div>

          <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--surface-subtle)] p-5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[var(--ink)]">
                <Video
                  className="h-4 w-4 text-[var(--accent)]"
                  aria-hidden="true"
                />
                <h3 className="text-sm font-semibold">
                  Phase 3: Higgsfield AI Video Generation (api.higgsfield.ai)
                </h3>
              </div>
              <span className="shrink-0 rounded-full border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]">
                Roadmap
              </span>
            </div>
            <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
              Trigger automated 9:16 vertical video rendering directly from AI
              Post Studio briefs via{" "}
              <span className="font-mono text-[var(--ink)]">
                api.higgsfield.ai
              </span>
              . Every v1 recommendation already stores structured{" "}
              <span className="font-mono text-[var(--ink)]">
                higgsfieldPromptJson
              </span>{" "}
              scene cues ready for Phase 3 activation.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
