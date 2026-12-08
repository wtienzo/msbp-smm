import net from "node:net";
import type { SmmPlatform } from "./post-studio";

export const MAX_VIDEO_FILE_SIZE_BYTES = 104_857_600; // 100 MB ceiling
export const TARGET_VERTICAL_RATIO = 9 / 16; // 0.5625
export const VERTICAL_RATIO_TOLERANCE = 0.03;

export type ExternalMediaUrlValidationResult =
  | {
      ok: true;
      normalizedUrl: string;
      isViewerPage: boolean;
      providerHint: string;
    }
  | {
      ok: false;
      reason: string;
    };

export interface VideoSpecEvaluationInput {
  platform: SmmPlatform;
  width?: number | null;
  height?: number | null;
  durationSec?: number | null;
  fileSizeBytes?: number | null;
}

export interface VideoSpecEvaluationResult {
  aspectRatio: string | null;
  warnings: string[];
}

const YOUTUBE_VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
const DIRECT_VIDEO_EXTENSION_PATTERN = /\.(mp4|mov|webm|m4v)$/i;

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return true;
  const octets = parts.map((p) => Number.parseInt(p, 10));
  if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;

  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a >= 224) return true; // multicast / reserved / broadcast
  return false;
}

function extractMappedIpv4FromIpv6(ip: string): string | null {
  const lower = ip.toLowerCase();

  // Dotted IPv4-mapped form: ::ffff:127.0.0.1
  const dottedMatch = lower.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dottedMatch && net.isIPv4(dottedMatch[1])) {
    return dottedMatch[1];
  }

  // Normalized hex-pair IPv4-mapped form produced by WHATWG URL parser: ::ffff:7f00:1
  const hexMatch = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMatch) {
    const hi = Number.parseInt(hexMatch[1], 16);
    const lo = Number.parseInt(hexMatch[2], 16);
    if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
      const a = (hi >> 8) & 0xff;
      const b = hi & 0xff;
      const c = (lo >> 8) & 0xff;
      const d = lo & 0xff;
      return `${a}.${b}.${c}.${d}`;
    }
  }

  return null;
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower.includes("%")) return true; // Reject scoped zone IDs
  if (lower === "::" || lower === "::1") return true; // unspecified / loopback

  const mappedIpv4 = extractMappedIpv4FromIpv6(lower);
  if (mappedIpv4) {
    return isPrivateOrReservedIpv4(mappedIpv4);
  }

  // Extract first hextet to classify fc00::/7, fe80::/10, fec0::/10, ff00::/8
  const firstSegment = lower.split(":")[0];
  if (firstSegment) {
    const firstVal = Number.parseInt(firstSegment, 16);
    if (!Number.isNaN(firstVal)) {
      if ((firstVal & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
      if ((firstVal & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
      if ((firstVal & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
      if ((firstVal & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    }
  }

  return false;
}

function isBlockedHostname(rawHostname: string): boolean {
  const strippedBrackets =
    rawHostname.startsWith("[") && rawHostname.endsWith("]")
      ? rawHostname.slice(1, -1)
      : rawHostname;
  const host = strippedBrackets.toLowerCase().replace(/\.+$/, "");

  if (!host) return true;

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa")
  ) {
    return true;
  }

  if (net.isIPv4(host)) {
    return isPrivateOrReservedIpv4(host);
  }

  if (net.isIPv6(host)) {
    return isPrivateOrReservedIpv6(host);
  }

  // Reject single-label intranet hostnames (e.g. https://metadata/...)
  if (!host.includes(".")) {
    return true;
  }

  return false;
}

function classifyMediaHost(
  hostname: string,
  pathname: string
): { isViewerPage: boolean; providerHint: string } {
  const host = hostname.toLowerCase();

  if (host === "drive.google.com" || host === "docs.google.com") {
    return { isViewerPage: true, providerHint: "google_drive" };
  }

  if (host === "dropbox.com" || host.endsWith(".dropbox.com")) {
    return { isViewerPage: true, providerHint: "dropbox" };
  }

  if (host === "loom.com" || host.endsWith(".loom.com")) {
    return { isViewerPage: true, providerHint: "loom" };
  }

  if (host === "onedrive.live.com" || host === "1drv.ms") {
    return { isViewerPage: true, providerHint: "onedrive" };
  }

  if (host === "app.frame.io" || host === "frame.io" || host === "f.io") {
    return { isViewerPage: true, providerHint: "frame_io" };
  }

  if (
    host === "youtube.com" ||
    host.endsWith(".youtube.com") ||
    host === "youtu.be"
  ) {
    return { isViewerPage: true, providerHint: "youtube" };
  }

  if (host === "tiktok.com" || host.endsWith(".tiktok.com")) {
    return { isViewerPage: true, providerHint: "tiktok" };
  }

  if (host === "instagram.com" || host.endsWith(".instagram.com")) {
    return { isViewerPage: true, providerHint: "instagram" };
  }

  if (
    host.endsWith(".r2.dev") ||
    host.endsWith(".r2.cloudflarestorage.com")
  ) {
    return { isViewerPage: false, providerHint: "cloudflare_r2" };
  }

  if (DIRECT_VIDEO_EXTENSION_PATTERN.test(pathname)) {
    return { isViewerPage: false, providerHint: "direct_cdn" };
  }

  return { isViewerPage: false, providerHint: "external_https" };
}

/**
 * Strictly validates an external media or published post URL:
 * - Enforces https: ONLY (rejecting javascript:, file:, http:, data:, etc.)
 * - Rejects embedded credentials (user:pass@)
 * - Rejects loopback, RFC1918, link-local, metadata, and intranet hostnames
 * - Classifies cloud viewer-page links (Google Drive, Dropbox, Loom) vs direct CDN streams
 */
export function validateExternalMediaUrl(
  url: string
): ExternalMediaUrlValidationResult {
  if (typeof url !== "string") {
    return { ok: false, reason: "URL must be a non-empty string." };
  }

  const trimmed = url.trim();
  if (!trimmed) {
    return { ok: false, reason: "URL is required." };
  }

  if (trimmed.length > 2048) {
    return { ok: false, reason: "URL must not exceed 2048 characters." };
  }

  if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
    return { ok: false, reason: "URL contains invalid control characters." };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "Provide a valid HTTPS URL." };
  }

  if (parsed.protocol !== "https:") {
    return {
      ok: false,
      reason: `Only HTTPS URLs are permitted (received "${parsed.protocol}").`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      reason: "URLs containing embedded credentials are not permitted.",
    };
  }

  if (isBlockedHostname(parsed.hostname)) {
    return {
      ok: false,
      reason:
        "URL host is not permitted (loopback, private network, or link-local address blocked).",
    };
  }

  const classification = classifyMediaHost(parsed.hostname, parsed.pathname);

  return {
    ok: true,
    normalizedUrl: parsed.toString(),
    isViewerPage: classification.isViewerPage,
    providerHint: classification.providerHint,
  };
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const temp = y;
    y = x % y;
    x = temp;
  }
  return x || 1;
}

/**
 * Evaluates short-form vertical video technical specs against 2026 platform rules:
 * - 9:16 vertical aspect ratio (within tolerance)
 * - Instagram Reels: 5–90 seconds for Reels feed eligibility
 * - YouTube Shorts: <= 180 seconds (3 minutes)
 * - TikTok: 3–180 seconds short-form recommendation
 * - 100 MB (104,857,600 bytes) file size ceiling
 */
export function evaluateVideoSpecs(
  params: VideoSpecEvaluationInput
): VideoSpecEvaluationResult {
  const warnings: string[] = [];
  let aspectRatio: string | null = null;

  if (
    typeof params.width === "number" &&
    typeof params.height === "number" &&
    Number.isFinite(params.width) &&
    Number.isFinite(params.height) &&
    params.width > 0 &&
    params.height > 0
  ) {
    const ratio = params.width / params.height;
    const isNineBySixteen =
      Math.abs(ratio - TARGET_VERTICAL_RATIO) <= VERTICAL_RATIO_TOLERANCE;

    if (isNineBySixteen) {
      aspectRatio = "9:16";
    } else {
      const divisor = gcd(params.width, params.height);
      const wNorm = Math.round(params.width / divisor);
      const hNorm = Math.round(params.height / divisor);
      aspectRatio = `${wNorm}:${hNorm}`;
      warnings.push(
        `Video aspect ratio is ${aspectRatio} (${params.width}x${params.height}); short-form feeds require 9:16 vertical framing (e.g. 1080x1920).`
      );
    }
  }

  if (
    typeof params.durationSec === "number" &&
    Number.isFinite(params.durationSec)
  ) {
    if (params.platform === "instagram_reels") {
      if (params.durationSec < 5) {
        warnings.push(
          `Duration (${params.durationSec}s) is shorter than the 5–90s Instagram Reels eligibility window.`
        );
      } else if (params.durationSec > 90) {
        warnings.push(
          `Duration (${params.durationSec}s) exceeds the 90s Instagram Reels feed eligibility limit (5–90s).`
        );
      }
    } else if (params.platform === "youtube_shorts") {
      if (params.durationSec <= 0) {
        warnings.push("Video duration must be greater than 0 seconds.");
      } else if (params.durationSec > 180) {
        warnings.push(
          `Duration (${params.durationSec}s) exceeds the 180s YouTube Shorts maximum length.`
        );
      }
    } else if (params.platform === "tiktok") {
      if (params.durationSec < 3) {
        warnings.push(
          `Duration (${params.durationSec}s) is below the 3s minimum recommended for TikTok clips.`
        );
      } else if (params.durationSec > 180) {
        warnings.push(
          `Duration (${params.durationSec}s) exceeds the 180s short-form target for TikTok.`
        );
      }
    }
  }

  if (
    typeof params.fileSizeBytes === "number" &&
    Number.isFinite(params.fileSizeBytes) &&
    params.fileSizeBytes > MAX_VIDEO_FILE_SIZE_BYTES
  ) {
    const sizeMb = (params.fileSizeBytes / (1024 * 1024)).toFixed(1);
    warnings.push(
      `File size (${sizeMb} MB) exceeds the 100 MB (104,857,600 bytes) maximum upload limit.`
    );
  }

  return { aspectRatio, warnings };
}

/**
 * Extracts a canonical 11-character YouTube video ID from:
 * - https://youtube.com/shorts/<id>
 * - https://youtu.be/<id>
 * - https://www.youtube.com/watch?v=<id>
 */
export function extractYouTubeVideoId(url: string): string | null {
  if (typeof url !== "string" || !url.trim()) return null;

  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }

  const host = parsed.hostname.toLowerCase();

  if (host === "youtu.be" || host === "www.youtu.be") {
    const seg = parsed.pathname.split("/").filter(Boolean)[0] ?? "";
    return YOUTUBE_VIDEO_ID_PATTERN.test(seg) ? seg : null;
  }

  if (
    host === "youtube.com" ||
    host === "www.youtube.com" ||
    host === "m.youtube.com"
  ) {
    const segments = parsed.pathname.split("/").filter(Boolean);

    if (
      (segments[0] === "shorts" ||
        segments[0] === "embed" ||
        segments[0] === "live") &&
      segments[1] &&
      YOUTUBE_VIDEO_ID_PATTERN.test(segments[1])
    ) {
      return segments[1];
    }

    if (segments[0] === "watch") {
      const vParam = parsed.searchParams.get("v")?.trim() ?? "";
      return YOUTUBE_VIDEO_ID_PATTERN.test(vParam) ? vParam : null;
    }
  }

  return null;
}
