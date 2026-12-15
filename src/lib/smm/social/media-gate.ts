import fs from "node:fs/promises";
import {
  createPresignedGetUrl,
  isLocalDevMediaAllowed,
  resolveSafeLocalFilePath,
} from "@/lib/smm/media-storage";
import { validateExternalMediaUrl } from "@/lib/smm/video-specs";
import { isSocialSandboxAllowed } from "./oauth-providers";

export interface DirectPublishMediaAsset {
  id: string;
  storageProvider: string;
  storageKey: string;
  publicUrl: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number | null;
}

export type MediaDeliveryGateResult =
  | {
      ok: true;
      deliveryUrl: string;
      sourceProvider: "cloudflare_r2" | "external_url" | "local_dev";
      localFilePath?: string;
    }
  | {
      ok: false;
      code: "ERR-4221";
      reason: string;
    };

const BLOCKED_VIEWER_HOSTS = new Set([
  "drive.google.com",
  "docs.google.com",
  "dropbox.com",
  "www.dropbox.com",
  "dl.dropboxusercontent.com",
  "loom.com",
  "www.loom.com",
  "youtube.com",
  "www.youtube.com",
  "youtu.be",
  "vimeo.com",
  "www.vimeo.com",
  "tiktok.com",
  "www.tiktok.com",
  "instagram.com",
  "www.instagram.com",
  "onedrive.live.com",
  "1drv.ms",
  "icloud.com",
  "www.icloud.com",
  "box.com",
  "app.box.com",
  "wetransfer.com",
  "canva.com",
  "www.canva.com",
  "app.frame.io",
  "frame.io",
]);

const DIRECT_VIDEO_EXTENSIONS = [".mp4", ".mov", ".webm", ".m4v"];

function hasBlockedViewerHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (BLOCKED_VIEWER_HOSTS.has(lower)) return true;
  for (const blocked of BLOCKED_VIEWER_HOSTS) {
    if (lower.endsWith(`.${blocked}`)) return true;
  }
  return false;
}

function hasDirectVideoExtension(pathname: string): boolean {
  const lower = pathname.toLowerCase();
  return DIRECT_VIDEO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/**
 * Validates whether a MediaAsset can be fetched directly by social publishing APIs
 * (YouTube resumable upload, Meta Reels `video_url`, TikTok `FILE_UPLOAD`).
 * Rejects HTML share/viewer pages (Google Drive, Dropbox, Loom, etc.) with ERR-4221.
 */
export async function evaluateMediaForDirectPublish(
  mediaAsset: DirectPublishMediaAsset | null
): Promise<MediaDeliveryGateResult> {
  if (!mediaAsset) {
    return {
      ok: false,
      code: "ERR-4221",
      reason:
        "Attach a video uploaded to Cloudflare R2 or a direct HTTPS .mp4/.mov CDN URL before using Direct API Publishing.",
    };
  }

  if (mediaAsset.storageProvider === "cloudflare_r2") {
    if (!mediaAsset.storageKey) {
      return {
        ok: false,
        code: "ERR-4221",
        reason: "Cloudflare R2 media asset is missing a storage key.",
      };
    }

    try {
      // Fresh 30-minute presigned GET URL so Meta/TikTok/YouTube pull cleanly without expiring mid-job
      const deliveryUrl = await createPresignedGetUrl(
        mediaAsset.storageKey,
        1800
      );
      return {
        ok: true,
        deliveryUrl,
        sourceProvider: "cloudflare_r2",
      };
    } catch {
      return {
        ok: false,
        code: "ERR-4221",
        reason:
          "Cloudflare R2 credentials are required to sign direct-publish media downloads. Configure R2 or use Assisted Manual publish.",
      };
    }
  }

  if (mediaAsset.storageProvider === "local_dev") {
    if (!isLocalDevMediaAllowed() && !isSocialSandboxAllowed()) {
      return {
        ok: false,
        code: "ERR-4221",
        reason:
          "Local development media cannot be direct-published in production. Upload the video to Cloudflare R2 or attach a direct HTTPS .mp4/.mov CDN URL.",
      };
    }

    const localFilePath = resolveSafeLocalFilePath(mediaAsset.storageKey);
    if (!localFilePath) {
      return {
        ok: false,
        code: "ERR-4221",
        reason: "Local media asset has an invalid storage key.",
      };
    }

    if (!isSocialSandboxAllowed()) {
      try {
        await fs.access(localFilePath);
      } catch {
        return {
          ok: false,
          code: "ERR-4221",
          reason:
            "Local media file could not be found on disk. Re-upload the video before publishing.",
        };
      }
    }

    return {
      ok: true,
      deliveryUrl: mediaAsset.publicUrl,
      sourceProvider: "local_dev",
      localFilePath,
    };
  }

  // external_url validation
  const urlCheck = validateExternalMediaUrl(mediaAsset.publicUrl);
  if (!urlCheck.ok) {
    return {
      ok: false,
      code: "ERR-4221",
      reason: urlCheck.reason,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(urlCheck.normalizedUrl);
  } catch {
    return {
      ok: false,
      code: "ERR-4221",
      reason: "External media URL is not a valid HTTPS URL.",
    };
  }

  if (hasBlockedViewerHost(parsed.hostname)) {
    return {
      ok: false,
      code: "ERR-4221",
      reason:
        "Share links (Google Drive, Dropbox, Loom, etc.) return HTML viewer pages and cannot be direct-published. Upload to Cloudflare R2, attach a direct .mp4/.mov CDN URL, or use Assisted Manual Publish.",
    };
  }

  if (!hasDirectVideoExtension(parsed.pathname)) {
    return {
      ok: false,
      code: "ERR-4221",
      reason:
        "External URLs for Direct API Publishing must point directly to a raw video file (.mp4, .mov, .webm, or .m4v).",
    };
  }

  return {
    ok: true,
    deliveryUrl: urlCheck.normalizedUrl,
    sourceProvider: "external_url",
  };
}
