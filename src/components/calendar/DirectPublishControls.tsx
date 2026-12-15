"use client";

import { useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Inbox,
  RefreshCw,
  Send,
  Zap,
} from "lucide-react";
import type { SmmPlatform } from "@/lib/smm/post-studio";
import type { SanitizedSocialAccount } from "@/lib/smm/social/oauth-providers";
import type { CalendarPostItem } from "./CalendarWorkspace";

interface DirectPublishControlsProps {
  post: CalendarPostItem;
  account: SanitizedSocialAccount | null;
  canEdit: boolean;
  onPostUpdated: (updated: CalendarPostItem) => void;
}

const VIEWER_HOST_SUBSTRINGS = [
  "drive.google.com",
  "docs.google.com",
  "dropbox.com",
  "loom.com",
  "onedrive.live.com",
  "1drv.ms",
  "frame.io",
  "vimeo.com",
  "canva.com",
];

function evaluateClientMediaReadiness(post: CalendarPostItem): {
  ok: boolean;
  label: string;
  detail: string;
} {
  const media = post.mediaAsset;
  if (!media) {
    return {
      ok: false,
      label: "No video attached",
      detail:
        "Attach a Cloudflare R2 upload or a direct HTTPS .mp4/.mov URL before direct publishing.",
    };
  }
  if (
    media.storageProvider === "cloudflare_r2" ||
    media.storageProvider === "local_dev"
  ) {
    return {
      ok: true,
      label: "Direct video asset ready",
      detail: `Hosted via ${media.storageProvider === "cloudflare_r2" ? "Cloudflare R2" : "local workspace storage"}.`,
    };
  }

  try {
    const parsed = new URL(media.publicUrl);
    const host = parsed.hostname.toLowerCase();
    const isViewer = VIEWER_HOST_SUBSTRINGS.some(
      (v) => host === v || host.endsWith(`.${v}`)
    );
    if (isViewer) {
      return {
        ok: false,
        label: "Viewer link not supported for direct API publish",
        detail:
          "Google Drive, Dropbox, and Loom links return HTML viewer pages. Upload to Cloudflare R2, attach a direct HTTPS .mp4/.mov CDN URL, or use Assisted manual publish.",
      };
    }
    const lowerPath = parsed.pathname.toLowerCase();
    if (
      !lowerPath.endsWith(".mp4") &&
      !lowerPath.endsWith(".mov") &&
      !lowerPath.endsWith(".webm") &&
      !lowerPath.endsWith(".m4v")
    ) {
      return {
        ok: false,
        label: "Direct .mp4/.mov file URL required",
        detail:
          "Direct API publish requires a raw video file URL ending in .mp4, .mov, .webm, or .m4v.",
      };
    }
    return {
      ok: true,
      label: "Direct HTTPS video URL ready",
      detail: media.fileName || parsed.hostname,
    };
  } catch {
    return {
      ok: false,
      label: "Invalid media URL",
      detail: "Replace the attached URL with a valid HTTPS .mp4/.mov link.",
    };
  }
}

export function DirectPublishControls({
  post,
  account,
  canEdit,
  onPostUpdated,
}: DirectPublishControlsProps) {
  const [busy, setBusy] = useState<"mode" | "publish" | "options" | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error" | "info";
    text: string;
  } | null>(null);

  const isDirectMode = post.publishMode === "api_direct";
  const accountConnected = account?.status === "connected";
  const accountExpired = account?.status === "expired";
  const isTikTokDirect =
    post.platform === "tiktok" && account?.publishCapability === "direct";
  const isTikTokInboxDelivered =
    post.platform === "tiktok" &&
    post.publishedCapability === "inbox_draft" &&
    post.status === "ready";

  const mediaCheck = evaluateClientMediaReadiness(post);
  const hashtagCheckOk =
    post.platform === "instagram_reels" ? post.hashtags.length <= 5 : true;

  const platformOptions = post.platformOptions ?? {};
  const tiktokPrivacy =
    typeof platformOptions.tiktokPrivacyLevel === "string"
      ? platformOptions.tiktokPrivacyLevel
      : "SELF_ONLY";
  const allowComment = platformOptions.allowComment !== false;
  const allowDuet = platformOptions.allowDuet !== false;
  const allowStitch = platformOptions.allowStitch !== false;

  const canDirectPublishNow =
    canEdit &&
    accountConnected &&
    mediaCheck.ok &&
    post.status !== "published" &&
    post.status !== "publishing" &&
    !isTikTokInboxDelivered;

  async function refreshSinglePost(postId: string) {
    const res = await fetch(`/api/v1/posts/${postId}`);
    if (!res.ok) return;
    const data = (await res.json().catch(() => null)) as {
      post?: CalendarPostItem;
    } | null;
    if (data?.post) {
      onPostUpdated(data.post);
    }
  }

  async function handleSwitchMode(nextMode: "assisted_manual" | "api_direct") {
    if (!canEdit || nextMode === post.publishMode) return;
    setBusy("mode");
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/posts/${post.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publishMode: nextMode }),
      });
      const data = (await res.json().catch(() => null)) as {
        post?: CalendarPostItem;
        detail?: string;
      } | null;
      if (!res.ok || !data?.post) {
        setFeedback({
          type: "error",
          text:
            data?.detail ??
            "Could not switch publish mode for this post.",
        });
        return;
      }
      onPostUpdated(data.post);
      setFeedback({
        type: "info",
        text:
          nextMode === "api_direct"
            ? "Switched to Direct auto-publish."
            : "Switched back to Assisted manual publish.",
      });
    } catch {
      setFeedback({
        type: "error",
        text: "Network error while updating publish mode.",
      });
    } finally {
      setBusy(null);
    }
  }

  async function handleUpdateTikTokOptions(patch: Record<string, unknown>) {
    if (!canEdit) return;
    setBusy("options");
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/posts/${post.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platformOptions: {
            ...platformOptions,
            ...patch,
          },
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        post?: CalendarPostItem;
        detail?: string;
      } | null;
      if (res.ok && data?.post) {
        onPostUpdated(data.post);
      } else {
        setFeedback({
          type: "error",
          text: data?.detail ?? "Could not save TikTok publishing options.",
        });
      }
    } finally {
      setBusy(null);
    }
  }

  async function handleDirectPublishNow() {
    if (!canEdit) return;
    setBusy("publish");
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/posts/${post.id}/direct-publish`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": `dp-${post.id}-${Date.now()}`,
        },
        body: JSON.stringify({}),
      });
      const data = (await res.json().catch(() => null)) as {
        detail?: string;
        postStatus?: string;
        publishedCapability?: string | null;
      } | null;

      await refreshSinglePost(post.id);

      if (!res.ok) {
        setFeedback({
          type: "error",
          text: data?.detail ?? "Direct publish did not succeed.",
        });
        return;
      }

      setFeedback({
        type: "success",
        text:
          data?.detail ??
          (data?.publishedCapability === "inbox_draft"
            ? "Delivered to your TikTok app Inbox as a draft."
            : "Published directly to your connected channel."),
      });
    } catch {
      setFeedback({
        type: "error",
        text: "Network error while triggering direct publish.",
      });
    } finally {
      setBusy(null);
    }
  }

  const platformLabel: Record<SmmPlatform, string> = {
    youtube_shorts: "YouTube Shorts",
    instagram_reels: "Instagram Reels",
    tiktok: "TikTok",
  };

  return (
    <section
      aria-label="Direct auto-publish controls"
      className="space-y-3 rounded-xl border border-[var(--border)] bg-[var(--canvas)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Zap className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-[var(--ink)]">
            Publishing mode
          </h3>
        </div>

        {canEdit ? (
          <div
            role="group"
            aria-label="Publishing mode switcher"
            className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5 text-xs"
          >
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleSwitchMode("assisted_manual")}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                !isDirectMode
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "text-[var(--ink-secondary)] hover:text-[var(--ink)]"
              }`}
            >
              Assisted manual
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleSwitchMode("api_direct")}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                isDirectMode
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "text-[var(--ink-secondary)] hover:text-[var(--ink)]"
              }`}
            >
              Direct auto-publish
            </button>
          </div>
        ) : (
          <span className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
            {isDirectMode ? "Direct auto-publish" : "Assisted manual"}
          </span>
        )}
      </div>

      {/* Live delivery state banners */}
      {isTikTokInboxDelivered && (
        <div className="flex items-start gap-2 rounded-lg border border-[#f2dca8] bg-[#fdf4e3] p-3 text-xs text-[#8a5208]">
          <Inbox className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-semibold">Delivered to TikTok Inbox</p>
            <p className="mt-0.5">
              Your video is waiting inside the TikTok mobile app Inbox as a
              draft. Open TikTok to add sound and tap Post.
            </p>
          </div>
        </div>
      )}

      {post.status === "publishing" && (
        <div className="flex items-start gap-2 rounded-lg border border-[#bfdbfe] bg-[#e8f0fe] p-3 text-xs text-[#1e40af]">
          <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-semibold">Publishing in progress</p>
            <p className="mt-0.5">
              {post.platform === "instagram_reels"
                ? "Instagram is encoding your Reel container. The background worker will finalize publishing automatically."
                : "Uploading your video to the connected channel."}
            </p>
          </div>
        </div>
      )}

      {post.status === "failed" && (
        <div className="space-y-2 rounded-lg border border-[#f3c5c5] bg-[#fdf2f2] p-3 text-xs text-[#8f2020]">
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-semibold">Direct publish failed</p>
              <p className="mt-0.5">
                {post.lastError ||
                  "The upstream platform rejected this upload. Check your media or connection in Settings."}
              </p>
            </div>
          </div>
          {canEdit && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={busy !== null || !canDirectPublishNow}
                onClick={() => void handleDirectPublishNow()}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#a62828] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#8c1f1f] disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Retry direct publish
              </button>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void handleSwitchMode("assisted_manual")}
                className="rounded-md border border-[#e7b4b4] bg-white px-2.5 py-1 text-xs font-medium text-[#8f2020] hover:bg-[#fff8f8]"
              >
                Switch to Assisted Manual
              </button>
            </div>
          )}
        </div>
      )}

      {/* Pre-flight readiness checklist */}
      <ul className="space-y-2 text-xs">
        <li className="flex items-start gap-2">
          {accountConnected ? (
            <CheckCircle2
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
              aria-hidden="true"
            />
          ) : (
            <AlertCircle
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#9a5b09]"
              aria-hidden="true"
            />
          )}
          <div className="min-w-0">
            <span className="font-medium text-[var(--ink)]">
              {accountConnected
                ? `${platformLabel[post.platform]} connected (${account.accountHandle})`
                : accountExpired
                  ? `${platformLabel[post.platform]} token expired`
                  : `${platformLabel[post.platform]} not connected`}
            </span>
            {!accountConnected && (
              <p className="text-[var(--ink-secondary)]">
                Ask a workspace admin to connect this channel in{" "}
                <Link
                  href="/settings"
                  className="font-medium text-[var(--accent)] underline"
                >
                  Settings
                </Link>
                .
              </p>
            )}
          </div>
        </li>

        <li className="flex items-start gap-2">
          {mediaCheck.ok ? (
            <CheckCircle2
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
              aria-hidden="true"
            />
          ) : (
            <AlertCircle
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#9a5b09]"
              aria-hidden="true"
            />
          )}
          <div className="min-w-0">
            <span className="font-medium text-[var(--ink)]">
              {mediaCheck.label}
            </span>
            <p className="text-[var(--ink-secondary)]">{mediaCheck.detail}</p>
          </div>
        </li>

        <li className="flex items-start gap-2">
          {hashtagCheckOk ? (
            <CheckCircle2
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]"
              aria-hidden="true"
            />
          ) : (
            <AlertCircle
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#9a5b09]"
              aria-hidden="true"
            />
          )}
          <span className="text-[var(--ink-secondary)]">
            {hashtagCheckOk
              ? "Hashtags & vertical format checks clear."
              : "Instagram Reels supports up to 5 hashtags for optimal reach."}
          </span>
        </li>
      </ul>

      {/* TikTok Direct Post compliance controls (only when TikTok Direct Post is enabled) */}
      {isTikTokDirect && canEdit && (
        <div className="space-y-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 text-xs">
          <p className="font-semibold text-[var(--ink)]">
            TikTok Direct Post settings
          </p>
          <div>
            <label
              htmlFor="tiktok-privacy-level"
              className="block font-medium text-[var(--ink-secondary)]"
            >
              Who can view this video
            </label>
            <select
              id="tiktok-privacy-level"
              value={tiktokPrivacy}
              disabled={busy !== null}
              onChange={(e) =>
                void handleUpdateTikTokOptions({
                  tiktokPrivacyLevel: e.target.value,
                })
              }
              className="input-field mt-1 text-xs"
            >
              <option value="SELF_ONLY">Only me (private draft)</option>
              <option value="MUTUAL_FOLLOW_FRIENDS">Friends</option>
              <option value="FOLLOWER_OF_CREATOR">Followers</option>
              <option value="PUBLIC_TO_EVERYONE">Everyone (public)</option>
            </select>
          </div>
          <div className="flex flex-wrap gap-3 pt-1">
            <label className="inline-flex items-center gap-1.5 text-[var(--ink)]">
              <input
                type="checkbox"
                checked={allowComment}
                disabled={busy !== null}
                onChange={(e) =>
                  void handleUpdateTikTokOptions({
                    allowComment: e.target.checked,
                  })
                }
                className="h-3.5 w-3.5 accent-[var(--accent)]"
              />
              Allow comments
            </label>
            <label className="inline-flex items-center gap-1.5 text-[var(--ink)]">
              <input
                type="checkbox"
                checked={allowDuet}
                disabled={busy !== null}
                onChange={(e) =>
                  void handleUpdateTikTokOptions({
                    allowDuet: e.target.checked,
                  })
                }
                className="h-3.5 w-3.5 accent-[var(--accent)]"
              />
              Allow duet
            </label>
            <label className="inline-flex items-center gap-1.5 text-[var(--ink)]">
              <input
                type="checkbox"
                checked={allowStitch}
                disabled={busy !== null}
                onChange={(e) =>
                  void handleUpdateTikTokOptions({
                    allowStitch: e.target.checked,
                  })
                }
                className="h-3.5 w-3.5 accent-[var(--accent)]"
              />
              Allow stitch
            </label>
          </div>
        </div>
      )}

      {feedback && (
        <p
          role={feedback.type === "error" ? "alert" : "status"}
          className={`rounded-lg border px-3 py-2 text-xs ${
            feedback.type === "error"
              ? "border-[#f3c5c5] bg-[#fdf2f2] text-[#8f2020]"
              : "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]"
          }`}
        >
          {feedback.text}
        </p>
      )}

      {canEdit && post.status !== "published" && !isTikTokInboxDelivered && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            disabled={!canDirectPublishNow || busy !== null}
            onClick={() => void handleDirectPublishNow()}
            className="btn-primary text-xs disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            {busy === "publish"
              ? "Publishing..."
              : post.platform === "tiktok" && !isTikTokDirect
                ? "Send to TikTok Inbox"
                : "Publish now"}
          </button>
          {!mediaCheck.ok && (
            <span className="text-[11px] text-[#9a5b09]">
              Direct publish blocked until a direct MP4/R2 video is attached.
            </span>
          )}
        </div>
      )}
    </section>
  );
}
