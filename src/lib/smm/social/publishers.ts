import fs from "node:fs/promises";
import type { SmmPlatform } from "@/lib/smm/post-studio";
import {
  type SocialFetch,
  getMetaGraphVersion,
  isSocialSandboxAllowed,
} from "./oauth-providers";

export type PlatformPublishOutcome =
  | {
      state: "published";
      externalPostId: string;
      externalPostUrl: string;
      publishedCapability: "direct";
    }
  | {
      state: "inbox_draft";
      platformJobId: string;
      publishedCapability: "inbox_draft";
      detail: string;
    }
  | {
      state: "processing";
      platformJobId: string;
      detail: string;
    }
  | {
      state: "retryable_error";
      error: string;
    }
  | {
      state: "permanent_error";
      error: string;
      tokenExpired?: boolean;
    };

export interface ExecutePlatformPublishParams {
  platform: SmmPlatform;
  accessToken: string;
  externalAccountId: string;
  publishCapability: string;
  accountMetadata: Record<string, unknown>;
  post: {
    id: string;
    title: string;
    caption: string;
    hashtags: string[];
    cta: string;
    platformJobId: string | null;
    platformOptions: Record<string, unknown>;
  };
  media: {
    deliveryUrl: string;
    mimeType: string;
    fileSizeBytes: number | null;
    localFilePath?: string;
  };
  fetchImpl?: SocialFetch;
}

/**
 * Strips access tokens, Bearer strings, and query token params before writing
 * error details into ScheduledPost.lastError or SocialAccountConnection.lastError.
 */
export function sanitizeUpstreamError(
  raw: string,
  secrets: string[] = []
): string {
  let clean = raw || "Upstream platform publishing request failed.";
  for (const secret of secrets) {
    if (secret && secret.length >= 6) {
      clean = clean.split(secret).join("[REDACTED]");
    }
  }
  clean = clean
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/access_token=[^&\s"']+/gi, "access_token=[REDACTED]")
    .replace(/refresh_token=[^&\s"']+/gi, "refresh_token=[REDACTED]")
    .replace(/client_secret=[^&\s"']+/gi, "client_secret=[REDACTED]");
  return clean.slice(0, 280);
}

function formatHashtagsLine(hashtags: string[], ensureShorts = false): string {
  const cleaned = hashtags
    .map((t) => t.trim().replace(/^#+/, ""))
    .filter(Boolean);
  if (
    ensureShorts &&
    !cleaned.some((t) => t.toLowerCase() === "shorts")
  ) {
    cleaned.unshift("Shorts");
  }
  return cleaned.map((t) => `#${t}`).join(" ");
}

function buildFullCaption(
  caption: string,
  cta: string,
  hashtags: string[],
  ensureShorts = false
): string {
  const parts = [
    caption.trim(),
    cta.trim(),
    formatHashtagsLine(hashtags, ensureShorts),
  ].filter(Boolean);
  return parts.join("\n\n");
}

async function loadVideoBytes(
  media: ExecutePlatformPublishParams["media"],
  fetchFn: SocialFetch
): Promise<Uint8Array> {
  if (media.localFilePath) {
    const buf = await fs.readFile(media.localFilePath);
    return new Uint8Array(buf);
  }
  const res = await fetchFn(media.deliveryUrl);
  if (!res.ok) {
    throw new Error(`Unable to fetch source media bytes (HTTP ${res.status}).`);
  }
  const arr = await res.arrayBuffer();
  return new Uint8Array(arr);
}

async function publishToYouTubeShorts(
  params: ExecutePlatformPublishParams,
  fetchFn: SocialFetch
): Promise<PlatformPublishOutcome> {
  const { accessToken, accountMetadata, post, media } = params;
  const videoBytes = await loadVideoBytes(media, fetchFn);

  const requestedPrivacy =
    typeof post.platformOptions.privacyStatus === "string"
      ? post.platformOptions.privacyStatus
      : typeof accountMetadata.defaultPrivacy === "string"
        ? accountMetadata.defaultPrivacy
        : "private";
  const privacyStatus = ["private", "unlisted", "public"].includes(
    requestedPrivacy
  )
    ? requestedPrivacy
    : "private";

  const hasShortsInTitle = /#shorts\b/i.test(post.title);
  const titleWithGuard = hasShortsInTitle
    ? post.title.slice(0, 100)
    : `${post.title.slice(0, 91)} #Shorts`.trim();
  const description = buildFullCaption(
    post.caption,
    post.cta,
    post.hashtags,
    true
  );

  const initRes = await fetchFn(
    "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "content-type": "application/json; charset=UTF-8",
        "x-upload-content-length": String(videoBytes.byteLength),
        "x-upload-content-type": media.mimeType || "video/mp4",
      },
      body: JSON.stringify({
        snippet: {
          title: titleWithGuard,
          description,
          categoryId: "22",
        },
        status: {
          privacyStatus,
          selfDeclaredMadeForKids: false,
        },
      }),
    }
  );

  if (initRes.status === 401) {
    return {
      state: "permanent_error",
      error: "YouTube authorization expired. Reconnect YouTube in Settings.",
      tokenExpired: true,
    };
  }
  if (initRes.status === 429 || initRes.status >= 500) {
    return {
      state: "retryable_error",
      error: `YouTube upload API temporarily unavailable (HTTP ${initRes.status}).`,
    };
  }
  if (!initRes.ok) {
    const errText = await initRes.text().catch(() => "");
    return {
      state: "permanent_error",
      error: sanitizeUpstreamError(
        `YouTube upload init failed (HTTP ${initRes.status}): ${errText}`,
        [accessToken]
      ),
    };
  }

  const uploadLocation = initRes.headers.get("location");
  if (!uploadLocation) {
    return {
      state: "retryable_error",
      error: "YouTube did not return a resumable upload session URL.",
    };
  }

  const putRes = await fetchFn(uploadLocation, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "content-type": media.mimeType || "video/mp4",
      "content-length": String(videoBytes.byteLength),
    },
    body: Buffer.from(videoBytes),
  });

  if (putRes.status === 401) {
    return {
      state: "permanent_error",
      error: "YouTube authorization expired during upload. Reconnect YouTube in Settings.",
      tokenExpired: true,
    };
  }
  if (putRes.status === 429 || putRes.status >= 500) {
    return {
      state: "retryable_error",
      error: `YouTube video transfer interrupted (HTTP ${putRes.status}).`,
    };
  }
  if (!putRes.ok) {
    const errText = await putRes.text().catch(() => "");
    return {
      state: "permanent_error",
      error: sanitizeUpstreamError(
        `YouTube video upload failed (HTTP ${putRes.status}): ${errText}`,
        [accessToken]
      ),
    };
  }

  const putJson = (await putRes.json().catch(() => ({}))) as { id?: string };
  if (!putJson.id) {
    return {
      state: "permanent_error",
      error: "YouTube upload succeeded without returning a video ID.",
    };
  }

  return {
    state: "published",
    externalPostId: putJson.id,
    externalPostUrl: `https://youtube.com/shorts/${putJson.id}`,
    publishedCapability: "direct",
  };
}

function isMetaTokenExpiredPayload(
  status: number,
  body: { error?: { code?: number; message?: string } } | null
): boolean {
  return status === 401 || body?.error?.code === 190;
}

async function publishToInstagramReels(
  params: ExecutePlatformPublishParams,
  fetchFn: SocialFetch
): Promise<PlatformPublishOutcome> {
  const { accessToken, externalAccountId, post, media } = params;
  const version = getMetaGraphVersion();

  let containerId = post.platformJobId?.trim() || "";

  if (!containerId) {
    const caption = buildFullCaption(post.caption, post.cta, post.hashtags);
    const createParams = new URLSearchParams({
      media_type: "REELS",
      video_url: media.deliveryUrl,
      caption,
      share_to_feed: "true",
      access_token: accessToken,
    });

    const createRes = await fetchFn(
      `https://graph.facebook.com/${version}/${encodeURIComponent(externalAccountId)}/media`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: createParams,
      }
    );

    const createJson = (await createRes.json().catch(() => null)) as {
      id?: string;
      error?: { code?: number; message?: string };
    } | null;

    if (isMetaTokenExpiredPayload(createRes.status, createJson)) {
      return {
        state: "permanent_error",
        error: sanitizeUpstreamError(
          createJson?.error?.message ||
            "Instagram authorization expired. Reconnect Instagram in Settings.",
          [accessToken]
        ),
        tokenExpired: true,
      };
    }
    if (createRes.status === 429 || createRes.status >= 500) {
      return {
        state: "retryable_error",
        error: `Instagram container API temporarily unavailable (HTTP ${createRes.status}).`,
      };
    }
    if (!createRes.ok || !createJson?.id) {
      return {
        state: "permanent_error",
        error: sanitizeUpstreamError(
          createJson?.error?.message ||
            `Instagram container creation failed (HTTP ${createRes.status}).`,
          [accessToken]
        ),
      };
    }
    containerId = createJson.id;
  }

  // Step 2: Poll container status (whether newly created or existing platformJobId)
  const statusRes = await fetchFn(
    `https://graph.facebook.com/${version}/${encodeURIComponent(containerId)}?` +
      new URLSearchParams({
        fields: "status_code,status",
        access_token: accessToken,
      }).toString()
  );

  const statusJson = (await statusRes.json().catch(() => null)) as {
    status_code?: string;
    status?: string;
    error?: { code?: number; message?: string };
  } | null;

  if (isMetaTokenExpiredPayload(statusRes.status, statusJson)) {
    return {
      state: "permanent_error",
      error: sanitizeUpstreamError(
        statusJson?.error?.message ||
          "Instagram authorization expired while checking video container.",
        [accessToken]
      ),
      tokenExpired: true,
    };
  }
  if (statusRes.status === 429 || statusRes.status >= 500) {
    return {
      state: "processing",
      platformJobId: containerId,
      detail: "Instagram container status check deferred due to temporary Meta API error.",
    };
  }

  const statusCode = (statusJson?.status_code || "").toUpperCase();
  if (statusCode === "IN_PROGRESS" || statusCode === "PUBLISHED_PENDING") {
    return {
      state: "processing",
      platformJobId: containerId,
      detail: "Instagram is still encoding your Reel container.",
    };
  }
  if (statusCode === "ERROR" || statusCode === "EXPIRED") {
    return {
      state: "permanent_error",
      error: sanitizeUpstreamError(
        statusJson?.status ||
          `Instagram Reel container failed with status ${statusCode}.`,
        [accessToken]
      ),
    };
  }

  // Step 3: Publish finished container
  const publishRes = await fetchFn(
    `https://graph.facebook.com/${version}/${encodeURIComponent(externalAccountId)}/media_publish`,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        creation_id: containerId,
        access_token: accessToken,
      }),
    }
  );
  const publishJson = (await publishRes.json().catch(() => null)) as {
    id?: string;
    error?: { code?: number; message?: string };
  } | null;

  if (isMetaTokenExpiredPayload(publishRes.status, publishJson)) {
    return {
      state: "permanent_error",
      error: sanitizeUpstreamError(
        publishJson?.error?.message ||
          "Instagram authorization expired during publish.",
        [accessToken]
      ),
      tokenExpired: true,
    };
  }
  if (publishRes.status === 429 || publishRes.status >= 500) {
    return {
      state: "retryable_error",
      error: `Instagram media_publish temporarily unavailable (HTTP ${publishRes.status}).`,
    };
  }
  if (!publishRes.ok || !publishJson?.id) {
    return {
      state: "permanent_error",
      error: sanitizeUpstreamError(
        publishJson?.error?.message ||
          `Instagram media_publish failed (HTTP ${publishRes.status}).`,
        [accessToken]
      ),
    };
  }

  // Optional permalink lookup (never rely on media_url due to Meta July 2026 rules)
  let permalink = `https://www.instagram.com/reel/${publishJson.id}/`;
  try {
    const metaRes = await fetchFn(
      `https://graph.facebook.com/${version}/${encodeURIComponent(publishJson.id)}?` +
        new URLSearchParams({
          fields: "permalink",
          access_token: accessToken,
        }).toString()
    );
    if (metaRes.ok) {
      const metaJson = (await metaRes.json()) as { permalink?: string };
      if (metaJson.permalink) {
        permalink = metaJson.permalink;
      }
    }
  } catch {
    // Non-fatal fallback URL
  }

  return {
    state: "published",
    externalPostId: publishJson.id,
    externalPostUrl: permalink,
    publishedCapability: "direct",
  };
}

function canUseTikTokPullFromUrl(deliveryUrl: string): boolean {
  const verifiedDomain = process.env.TIKTOK_VERIFIED_MEDIA_DOMAIN?.trim().toLowerCase();
  if (!verifiedDomain) return false;
  try {
    const host = new URL(deliveryUrl).hostname.toLowerCase();
    return host === verifiedDomain || host.endsWith(`.${verifiedDomain}`);
  } catch {
    return false;
  }
}

async function publishToTikTok(
  params: ExecutePlatformPublishParams,
  fetchFn: SocialFetch
): Promise<PlatformPublishOutcome> {
  const { accessToken, publishCapability, post, media } = params;
  const useDirectPost = publishCapability === "direct";
  const usePullFromUrl = canUseTikTokPullFromUrl(media.deliveryUrl);

  let videoBytes: Uint8Array | null = null;
  if (!usePullFromUrl) {
    videoBytes = await loadVideoBytes(media, fetchFn);
  }

  const sourceInfo = usePullFromUrl
    ? {
        source: "PULL_FROM_URL",
        video_url: media.deliveryUrl,
      }
    : {
        source: "FILE_UPLOAD",
        video_size: videoBytes!.byteLength,
        chunk_size: videoBytes!.byteLength,
        total_chunk_count: 1,
      };

  const initEndpoint = useDirectPost
    ? "https://open.tiktokapis.com/v2/post/publish/video/init/"
    : "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/";

  const caption = buildFullCaption(
    post.caption || post.title,
    post.cta,
    post.hashtags
  ).slice(0, 2200);

  const privacyLevel =
    typeof post.platformOptions.tiktokPrivacyLevel === "string"
      ? post.platformOptions.tiktokPrivacyLevel
      : "SELF_ONLY";
  const allowComment = post.platformOptions.allowComment !== false;
  const allowDuet = post.platformOptions.allowDuet !== false;
  const allowStitch = post.platformOptions.allowStitch !== false;

  const initBody = useDirectPost
    ? {
        post_info: {
          title: caption,
          privacy_level: privacyLevel,
          disable_comment: !allowComment,
          disable_duet: !allowDuet,
          disable_stitch: !allowStitch,
        },
        source_info: sourceInfo,
      }
    : {
        source_info: sourceInfo,
      };

  const initRes = await fetchFn(initEndpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "content-type": "application/json; charset=UTF-8",
    },
    body: JSON.stringify(initBody),
  });

  const initJson = (await initRes.json().catch(() => null)) as {
    data?: { publish_id?: string; upload_url?: string };
    error?: { code?: string; message?: string };
  } | null;

  if (
    initRes.status === 401 ||
    initJson?.error?.code === "access_token_invalid"
  ) {
    return {
      state: "permanent_error",
      error: sanitizeUpstreamError(
        initJson?.error?.message ||
          "TikTok authorization expired. Reconnect TikTok in Settings.",
        [accessToken]
      ),
      tokenExpired: true,
    };
  }
  if (initRes.status === 429 || initRes.status >= 500) {
    return {
      state: "retryable_error",
      error: `TikTok publish init temporarily unavailable (HTTP ${initRes.status}).`,
    };
  }
  if (
    !initRes.ok ||
    (initJson?.error?.code && initJson.error.code !== "ok") ||
    !initJson?.data?.publish_id
  ) {
    return {
      state: "permanent_error",
      error: sanitizeUpstreamError(
        initJson?.error?.message ||
          `TikTok publish init failed (HTTP ${initRes.status}).`,
        [accessToken]
      ),
    };
  }

  // Transfer video bytes via FILE_UPLOAD if required
  if (!usePullFromUrl && videoBytes && initJson.data.upload_url) {
    const total = videoBytes.byteLength;
    const putRes = await fetchFn(initJson.data.upload_url, {
      method: "PUT",
      headers: {
        "content-type": media.mimeType || "video/mp4",
        "content-length": String(total),
        "content-range": `bytes 0-${Math.max(0, total - 1)}/${total}`,
      },
      body: Buffer.from(videoBytes),
    });

    if (putRes.status === 429 || putRes.status >= 500) {
      return {
        state: "retryable_error",
        error: `TikTok video chunk upload interrupted (HTTP ${putRes.status}).`,
      };
    }
    if (!putRes.ok) {
      return {
        state: "permanent_error",
        error: `TikTok video chunk upload failed (HTTP ${putRes.status}).`,
      };
    }
  }

  if (useDirectPost) {
    return {
      state: "published",
      externalPostId: initJson.data.publish_id,
      externalPostUrl: "https://www.tiktok.com/",
      publishedCapability: "direct",
    };
  }

  return {
    state: "inbox_draft",
    platformJobId: initJson.data.publish_id,
    publishedCapability: "inbox_draft",
    detail:
      "Uploaded to your TikTok app Inbox as a draft. Open TikTok to add sound and tap Post.",
  };
}

/**
 * Executes a single platform publish step (or async container poll for Instagram).
 * Uses deterministic sandbox responses when `SMM_SOCIAL_SANDBOX="true"` and no custom `fetchImpl` is supplied.
 */
export async function executePlatformPublish(
  params: ExecutePlatformPublishParams
): Promise<PlatformPublishOutcome> {
  if (isSocialSandboxAllowed() && !params.fetchImpl) {
    const suffix = params.post.id.replace(/[^a-zA-Z0-9]/g, "").slice(-8) || "demo0001";
    if (params.platform === "youtube_shorts") {
      const vid = `sbx${suffix}`.slice(0, 11);
      return {
        state: "published",
        externalPostId: vid,
        externalPostUrl: `https://youtube.com/shorts/${vid}`,
        publishedCapability: "direct",
      };
    }
    if (params.platform === "instagram_reels") {
      const igId = `17900${suffix}`;
      return {
        state: "published",
        externalPostId: igId,
        externalPostUrl: `https://www.instagram.com/reel/sbx${suffix}/`,
        publishedCapability: "direct",
      };
    }
    if (params.publishCapability === "direct") {
      return {
        state: "published",
        externalPostId: `tt_sbx_dir_${suffix}`,
        externalPostUrl: "https://www.tiktok.com/",
        publishedCapability: "direct",
      };
    }
    return {
      state: "inbox_draft",
      platformJobId: `tt_sbx_inbox_${suffix}`,
      publishedCapability: "inbox_draft",
      detail:
        "Uploaded to your TikTok app Inbox as a draft. Open TikTok to add sound and tap Post.",
    };
  }

  const fetchFn = params.fetchImpl ?? fetch;

  if (params.platform === "youtube_shorts") {
    return publishToYouTubeShorts(params, fetchFn);
  }
  if (params.platform === "instagram_reels") {
    return publishToInstagramReels(params, fetchFn);
  }
  return publishToTikTok(params, fetchFn);
}
