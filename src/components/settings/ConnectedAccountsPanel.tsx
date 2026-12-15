"use client";

import { useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  Link2,
  RefreshCw,
  ShieldCheck,
  Unlink,
} from "lucide-react";
import type { SmmPlatform } from "@/lib/smm/post-studio";
import type {
  AvailableInstagramAccount,
  SanitizedSocialAccount,
} from "@/lib/smm/social/oauth-providers";

interface ConnectedAccountsPanelProps {
  initialAccounts: SanitizedSocialAccount[];
  isAdmin: boolean;
}

const PLATFORM_LABELS: Record<
  SmmPlatform,
  { name: string; subtitle: string; connectLabel: string }
> = {
  youtube_shorts: {
    name: "YouTube Shorts",
    subtitle: "Direct resumable Shorts upload + Data & Analytics metrics sync.",
    connectLabel: "Connect YouTube",
  },
  instagram_reels: {
    name: "Instagram Reels",
    subtitle:
      "Business/Creator Reels auto-publish, Graph v27 Insights (views & reach), and budgeted hashtag search.",
    connectLabel: "Connect Instagram",
  },
  tiktok: {
    name: "TikTok",
    subtitle:
      "Chunked video upload to TikTok Inbox drafts (or Direct Post when approved) + Display stats sync.",
    connectLabel: "Connect TikTok",
  },
};

function statusBadge(account: SanitizedSocialAccount): {
  label: string;
  toneClass: string;
} {
  if (account.status === "connected") {
    if (account.publishCapability === "inbox_draft") {
      return {
        label: "Connected (Inbox draft)",
        toneClass:
          "border-[#f2dca8] bg-[#fdf4e3] text-[#8a5208]",
      };
    }
    return {
      label: "Connected (Direct publish)",
      toneClass:
        "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]",
    };
  }
  if (account.status === "expired") {
    return {
      label: "Token expired",
      toneClass: "border-[#f3c5c5] bg-[#fdf2f2] text-[#a62828]",
    };
  }
  if (!account.configured && !account.sandboxEnabled) {
    return {
      label: "Setup required",
      toneClass:
        "border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]",
    };
  }
  return {
    label: "Not connected",
    toneClass:
      "border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]",
  };
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Never";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

export function ConnectedAccountsPanel({
  initialAccounts,
  isAdmin,
}: ConnectedAccountsPanelProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [accountOverrides, setAccountOverrides] = useState<
    Partial<Record<SmmPlatform, SanitizedSocialAccount>>
  >({});
  const [busyPlatform, setBusyPlatform] = useState<SmmPlatform | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const accounts = useMemo(
    () =>
      initialAccounts.map((acc) => accountOverrides[acc.platform] ?? acc),
    [initialAccounts, accountOverrides]
  );

  const oauthFeedback = useMemo<{
    type: "success" | "error";
    text: string;
  } | null>(() => {
    const connected = searchParams.get("connected");
    const oauthError = searchParams.get("oauthError");
    const errPlatform = searchParams.get("platform");
    if (connected && connected in PLATFORM_LABELS) {
      const label = PLATFORM_LABELS[connected as SmmPlatform].name;
      return {
        type: "success",
        text: `${label} connected and encrypted in this workspace's token vault.`,
      };
    }
    if (oauthError) {
      const label =
        errPlatform && errPlatform in PLATFORM_LABELS
          ? PLATFORM_LABELS[errPlatform as SmmPlatform].name
          : "Social account";
      return {
        type: "error",
        text: `${label} connection did not complete: ${oauthError}`,
      };
    }
    return null;
  }, [searchParams]);

  const feedback = actionFeedback ?? oauthFeedback;

  async function handlePatchAccount(
    platform: SmmPlatform,
    body: {
      defaultPrivacy?: "private" | "unlisted" | "public";
      selectedIgAccountId?: string;
    }
  ) {
    if (!isAdmin) return;
    setBusyPlatform(platform);
    setActionFeedback(null);
    try {
      const res = await fetch(`/api/v1/social/accounts/${platform}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => null)) as {
        account?: SanitizedSocialAccount;
        detail?: string;
      } | null;

      if (!res.ok || !data?.account) {
        setActionFeedback({
          type: "error",
          text: data?.detail ?? "Could not update social account settings.",
        });
        return;
      }

      setAccountOverrides((prev) => ({
        ...prev,
        [platform]: data.account!,
      }));
      setActionFeedback({
        type: "success",
        text: `Saved ${PLATFORM_LABELS[platform].name} settings.`,
      });
      router.refresh();
    } catch {
      setActionFeedback({
        type: "error",
        text: "Network error while saving social account settings.",
      });
    } finally {
      setBusyPlatform(null);
    }
  }

  async function handleDisconnect(platform: SmmPlatform) {
    if (!isAdmin) return;
    setBusyPlatform(platform);
    setActionFeedback(null);
    try {
      const res = await fetch(`/api/v1/social/accounts/${platform}`, {
        method: "DELETE",
      });
      const data = (await res.json().catch(() => null)) as {
        account?: SanitizedSocialAccount;
        detail?: string;
      } | null;

      if (!res.ok || !data?.account) {
        setActionFeedback({
          type: "error",
          text: data?.detail ?? "Could not disconnect social account.",
        });
        return;
      }

      setAccountOverrides((prev) => ({
        ...prev,
        [platform]: data.account!,
      }));
      setActionFeedback({
        type: "success",
        text: `Disconnected ${PLATFORM_LABELS[platform].name} and wiped stored OAuth tokens.`,
      });
      router.refresh();
    } catch {
      setActionFeedback({
        type: "error",
        text: "Network error while disconnecting social account.",
      });
    } finally {
      setBusyPlatform(null);
    }
  }

  return (
    <div
      className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4"
      aria-label="Connected social accounts"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-[var(--ink)]">
            <Link2 className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            <h3 className="text-base font-semibold">
              Connected social accounts
            </h3>
          </div>
          <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
            Authorize official OAuth 2.0 channels for direct auto-publishing,
            live multi-platform analytics sync, and budgeted Instagram hashtag
            discovery. Tokens are encrypted with AES-256-GCM inside your
            workspace vault.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-2.5 py-1 text-xs font-medium text-[var(--accent)]">
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          Encrypted vault
        </span>
      </div>

      {!isAdmin && (
        <p className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] px-3.5 py-2.5 text-xs text-[var(--ink-secondary)]">
          Only workspace admins can connect, reconfigure, or disconnect social
          accounts. Ask a workspace admin if a channel needs re-authorization.
        </p>
      )}

      {feedback && (
        <div
          role={feedback.type === "error" ? "alert" : "status"}
          className={`flex items-start gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
            feedback.type === "error"
              ? "border-[#f3c5c5] bg-[#fdf2f2] text-[#8f2020]"
              : "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]"
          }`}
        >
          {feedback.type === "error" ? (
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {accounts.map((account) => {
          const meta = PLATFORM_LABELS[account.platform];
          const badge = statusBadge(account);
          const isBusy = busyPlatform === account.platform;
          const canConnect =
            isAdmin && (account.configured || account.sandboxEnabled);
          const defaultPrivacy =
            typeof account.metadata.defaultPrivacy === "string"
              ? account.metadata.defaultPrivacy
              : "private";
          const availableIgAccounts = Array.isArray(
            account.metadata.availableAccounts
          )
            ? (account.metadata.availableAccounts as AvailableInstagramAccount[])
            : [];

          return (
            <article
              key={account.platform}
              className="flex flex-col justify-between gap-4 rounded-xl border border-[var(--border)] bg-[var(--canvas)] p-4"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-semibold text-[var(--ink)]">
                      {meta.name}
                    </h4>
                    <p className="mt-0.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
                      {meta.subtitle}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${badge.toneClass}`}
                  >
                    {badge.label}
                  </span>
                </div>

                {account.status === "connected" ||
                account.status === "expired" ? (
                  <dl className="space-y-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[var(--ink-secondary)]">Account</dt>
                      <dd className="font-mono font-medium text-[var(--ink)]">
                        {account.accountHandle || account.externalAccountId}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[var(--ink-secondary)]">Last synced</dt>
                      <dd className="text-[var(--ink)]">
                        {formatDateTime(account.lastSyncedAt)}
                      </dd>
                    </div>
                    {account.scopes.length > 0 && (
                      <div className="flex items-start justify-between gap-2">
                        <dt className="text-[var(--ink-secondary)]">Scopes</dt>
                        <dd className="text-right font-mono text-[11px] text-[var(--ink-secondary)]">
                          {account.scopes.length} granted
                        </dd>
                      </div>
                    )}
                  </dl>
                ) : (
                  <p className="text-xs text-[var(--ink-secondary)]">
                    {!account.configured && !account.sandboxEnabled
                      ? `Add ${account.missingEnvVars.join(", ")} in environment settings to enable OAuth.`
                      : "No channel linked yet. Assisted manual publish kits remain available anytime."}
                  </p>
                )}

                {account.lastError && (
                  <p className="rounded-md border border-[#f3c5c5] bg-[#fdf2f2] px-2.5 py-2 text-xs text-[#8f2020]">
                    {account.lastError}
                  </p>
                )}

                {/* YouTube default privacy selector */}
                {account.platform === "youtube_shorts" &&
                  account.status === "connected" && (
                    <div className="space-y-1">
                      <label
                        htmlFor="youtube-default-privacy"
                        className="block text-xs font-medium text-[var(--ink)]"
                      >
                        Default upload visibility
                      </label>
                      <select
                        id="youtube-default-privacy"
                        aria-label="YouTube default upload visibility"
                        value={defaultPrivacy}
                        disabled={!isAdmin || isBusy}
                        onChange={(e) =>
                          handlePatchAccount("youtube_shorts", {
                            defaultPrivacy: e.target.value as
                              | "private"
                              | "unlisted"
                              | "public",
                          })
                        }
                        className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-60"
                      >
                        <option value="private">
                          Private (recommended for review)
                        </option>
                        <option value="unlisted">Unlisted</option>
                        <option value="public">Public</option>
                      </select>
                    </div>
                  )}

                {/* Instagram multi-account picker + 30/7d hashtag budget meter */}
                {account.platform === "instagram_reels" &&
                  account.status === "connected" && (
                    <div className="space-y-2.5">
                      {availableIgAccounts.length > 1 && (
                        <div className="space-y-1">
                          <label
                            htmlFor="instagram-active-account"
                            className="block text-xs font-medium text-[var(--ink)]"
                          >
                            Active Instagram account
                          </label>
                          <select
                            id="instagram-active-account"
                            aria-label="Active Instagram Business account"
                            value={account.externalAccountId}
                            disabled={!isAdmin || isBusy}
                            onChange={(e) =>
                              handlePatchAccount("instagram_reels", {
                                selectedIgAccountId: e.target.value,
                              })
                            }
                            className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-60"
                          >
                            {availableIgAccounts.map((ig) => (
                              <option key={ig.id} value={ig.id}>
                                {ig.handle}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {account.igHashtagBudget && (
                        <div className="space-y-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-[var(--ink-secondary)]">
                              Instagram hashtag budget (7d)
                            </span>
                            <span className="font-mono font-medium text-[var(--ink)] tabular-nums">
                              {account.igHashtagBudget.used7d} /{" "}
                              {account.igHashtagBudget.limit7d} tags used
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
                            <div
                              className="h-full rounded-full bg-[var(--accent)]"
                              style={{
                                width: `${Math.min(
                                  100,
                                  Math.round(
                                    (account.igHashtagBudget.used7d /
                                      account.igHashtagBudget.limit7d) *
                                      100
                                  )
                                )}%`,
                              }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  )}
              </div>

              {isAdmin && (
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border)]">
                  {account.status === "connected" ? (
                    <>
                      <a
                        href={`/api/v1/social/oauth/${account.platform}/start`}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[var(--ink)] hover:bg-[var(--surface-subtle)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        Reconnect
                      </a>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleDisconnect(account.platform)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#f3c5c5] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[#a62828] hover:bg-[#fdf2f2] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#a62828] disabled:opacity-60"
                      >
                        <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                        Disconnect {meta.name}
                      </button>
                    </>
                  ) : (
                    <a
                      href={
                        canConnect
                          ? `/api/v1/social/oauth/${account.platform}/start`
                          : undefined
                      }
                      aria-disabled={!canConnect}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                        canConnect
                          ? "bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)]"
                          : "pointer-events-none border border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] opacity-70"
                      }`}
                    >
                      <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                      {account.status === "expired"
                        ? `Reconnect ${meta.name}`
                        : meta.connectLabel}
                    </a>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}
