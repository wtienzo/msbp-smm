import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { withCronAdminRls, withTenantRls } from "@/lib/prisma";
import { safeJsonParse } from "@/lib/smm/api-helpers";
import { publishSmmEvent } from "@/lib/smm/event-bus";
import { SMM_PLATFORMS, type SmmPlatform } from "@/lib/smm/post-studio";
import { evaluateMediaForDirectPublish } from "./media-gate";
import {
  type SocialFetch,
  getFreshSocialAccessToken,
  markSocialAccountExpired,
} from "./oauth-providers";
import { executePlatformPublish, sanitizeUpstreamError } from "./publishers";

const BACKOFF_MINUTES = [5, 20, 60] as const;
const MAX_PUBLISH_ATTEMPTS = 3;
const STALE_LEASE_MS = 10 * 60 * 1000; // 10 minutes
const ASYNC_CONTAINER_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes

function normalizePlatform(value: string): SmmPlatform {
  return (SMM_PLATFORMS as readonly string[]).includes(value)
    ? (value as SmmPlatform)
    : "youtube_shorts";
}

function timingSafeCompareStrings(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a).digest();
  const hashB = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function verifySingleQStashJwt(
  token: string,
  signingKey: string,
  rawBody?: string
): boolean {
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return false;

  const expectedSig = crypto
    .createHmac("sha256", signingKey)
    .update(`${headerB64}.${payloadB64}`)
    .digest("base64url");

  if (!timingSafeCompareStrings(sigB64, expectedSig)) {
    return false;
  }

  let payload: {
    iss?: string;
    exp?: number;
    nbf?: number;
    body?: string;
  };
  try {
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    return false;
  }

  if (payload.iss !== "Upstash") return false;
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp === "number" && payload.exp < nowSec) return false;
  if (typeof payload.nbf === "number" && payload.nbf > nowSec + 30) return false;

  if (typeof rawBody === "string" && typeof payload.body === "string") {
    const bodyHash = crypto
      .createHash("sha256")
      .update(rawBody)
      .digest("base64url");
    if (!timingSafeCompareStrings(payload.body, bodyHash)) {
      return false;
    }
  }

  return true;
}

/**
 * Verifies either `Authorization: Bearer <CRON_SECRET>` or Upstash QStash
 * HMAC-SHA256 `Upstash-Signature` JWT (current or next signing key).
 */
export function verifyQStashOrCronAuth(
  request: NextRequest,
  rawBody?: string
): boolean {
  const cronSecret = process.env.CRON_SECRET?.trim();
  const authHeader = request.headers.get("authorization")?.trim() ?? "";
  if (cronSecret && authHeader.startsWith("Bearer ")) {
    const provided = authHeader.slice("Bearer ".length).trim();
    if (provided && timingSafeCompareStrings(provided, cronSecret)) {
      return true;
    }
  }

  const qstashSig = request.headers.get("upstash-signature")?.trim();
  if (qstashSig) {
    const keys = [
      process.env.QSTASH_CURRENT_SIGNING_KEY?.trim(),
      process.env.QSTASH_NEXT_SIGNING_KEY?.trim(),
    ].filter((k): k is string => Boolean(k));

    for (const key of keys) {
      if (verifySingleQStashJwt(qstashSig, key, rawBody)) {
        return true;
      }
    }
  }

  return false;
}

export interface DispatchDirectPublishResult {
  ok: boolean;
  status: number;
  code?: string;
  postStatus?: string;
  publishedCapability?: string | null;
  externalPostId?: string | null;
  externalPostUrl?: string | null;
  detail: string;
}

/**
 * Atomically claims a ScheduledPost, validates the Media Delivery Gate and OAuth token,
 * invokes the platform adapter, and transitions status + emits outbox events.
 */
export async function dispatchDirectPublishForPost(params: {
  tenantId: string;
  postId: string;
  trigger: "manual_now" | "cron_worker";
  fetchImpl?: SocialFetch;
}): Promise<DispatchDirectPublishResult> {
  const { tenantId, postId, trigger, fetchImpl } = params;

  // 1. Load post + media snapshot under tenant RLS
  const snapshot = await withTenantRls(tenantId, (tx) =>
    tx.scheduledPost.findFirst({
      where: { id: postId, tenantId },
      include: { mediaAsset: true },
    })
  );

  if (!snapshot) {
    return {
      ok: false,
      status: 404,
      code: "ERR-4040",
      detail: "Scheduled post does not exist in this workspace.",
    };
  }

  // Review Focus #3b: Never re-upload a post already delivered to TikTok Inbox Drafts
  if (
    snapshot.publishedCapability === "inbox_draft" &&
    snapshot.status === "ready"
  ) {
    return {
      ok: false,
      status: 409,
      code: "ERR-4091",
      postStatus: snapshot.status,
      detail:
        "This post was already sent to your TikTok app Inbox as a draft. Open TikTok to finish posting, or reschedule the post to send a new upload.",
    };
  }

  if (snapshot.status === "published") {
    return {
      ok: false,
      status: 409,
      code: "ERR-4090",
      postStatus: "published",
      detail: "This post has already been published.",
    };
  }

  // Check async container 30-minute timeout if polling an existing Instagram job
  const isAsyncPoll =
    snapshot.status === "publishing" && Boolean(snapshot.platformJobId);
  if (
    isAsyncPoll &&
    Date.now() - snapshot.updatedAt.getTime() > ASYNC_CONTAINER_TIMEOUT_MS
  ) {
    const timeoutMsg =
      "Instagram video processing exceeded the 30-minute timeout. Retry direct publish or use Assisted Manual Publish.";
    await withTenantRls(tenantId, async (tx) => {
      await tx.scheduledPost.updateMany({
        where: { id: postId, tenantId, status: "publishing" },
        data: { status: "failed", lastError: timeoutMsg, nextRetryAt: null },
      });
      await publishSmmEvent({
        tenantId,
        eventType: "smm.post.publish_failed.v1",
        payload: {
          scheduledPostId: postId,
          platform: snapshot.platform,
          reason: timeoutMsg,
        },
      });
    });
    return {
      ok: false,
      status: 504,
      code: "ERR-5040",
      postStatus: "failed",
      detail: timeoutMsg,
    };
  }

  // 2. Review Focus #3a: Enforce Media Delivery Gate BEFORE claiming
  const mediaGate = await evaluateMediaForDirectPublish(snapshot.mediaAsset);
  if (!mediaGate.ok) {
    return {
      ok: false,
      status: 422,
      code: mediaGate.code,
      postStatus: snapshot.status,
      detail: mediaGate.reason,
    };
  }

  const platform = normalizePlatform(snapshot.platform);

  // 3. Atomic claim inside PostgreSQL RLS transaction (prevents concurrent double-publish!)
  const claimed = await withTenantRls(tenantId, async (tx) => {
    if (isAsyncPoll) {
      const updated = await tx.scheduledPost.updateMany({
        where: {
          id: postId,
          tenantId,
          status: "publishing",
          platformJobId: snapshot.platformJobId,
          updatedAt: snapshot.updatedAt,
        },
        data: {
          updatedAt: new Date(),
        },
      });
      return updated.count === 1;
    }

    const claimableStatuses =
      trigger === "manual_now"
        ? ["draft", "ready", "scheduled", "failed"]
        : ["scheduled"];

    const updated = await tx.scheduledPost.updateMany({
      where: {
        id: postId,
        tenantId,
        status: { in: claimableStatuses },
      },
      data: {
        status: "publishing",
        publishMode: "api_direct",
        lastError: null,
        nextRetryAt: null,
      },
    });
    return updated.count === 1;
  });

  if (!claimed) {
    return {
      ok: false,
      status: 409,
      code: "ERR-4090",
      postStatus: "publishing",
      detail: "This post is already being published by another worker.",
    };
  }

  // 4. Resolve decrypted fresh OAuth token
  const tokenRes = await getFreshSocialAccessToken({
    tenantId,
    platform,
    fetchImpl,
  });

  if (!tokenRes.ok) {
    const safeDetail = sanitizeUpstreamError(tokenRes.detail);
    await withTenantRls(tenantId, async (tx) => {
      await tx.scheduledPost.updateMany({
        where: { id: postId, tenantId },
        data: {
          status: "failed",
          lastError: safeDetail,
          nextRetryAt: null,
        },
      });
      await publishSmmEvent({
        tenantId,
        eventType: "smm.post.publish_failed.v1",
        payload: {
          scheduledPostId: postId,
          platform,
          reason: safeDetail,
        },
      });
    });

    return {
      ok: false,
      status: tokenRes.reason === "not_connected" ? 409 : 401,
      code: tokenRes.reason === "not_connected" ? "ERR-4092" : "ERR-4011",
      postStatus: "failed",
      detail: safeDetail,
    };
  }

  // 5. Invoke platform publisher
  const hashtags = safeJsonParse<string[]>(snapshot.hashtagsJson, []);
  const platformOptions = safeJsonParse<Record<string, unknown>>(
    snapshot.platformOptionsJson,
    {}
  );

  let outcome;
  try {
    outcome = await executePlatformPublish({
      platform,
      accessToken: tokenRes.accessToken,
      externalAccountId: tokenRes.externalAccountId,
      publishCapability: tokenRes.publishCapability,
      accountMetadata: tokenRes.metadata,
      post: {
        id: snapshot.id,
        title: snapshot.title,
        caption: snapshot.caption,
        hashtags,
        cta: snapshot.cta,
        platformJobId: snapshot.platformJobId,
        platformOptions,
      },
      media: {
        deliveryUrl: mediaGate.deliveryUrl,
        mimeType: snapshot.mediaAsset?.mimeType ?? "video/mp4",
        fileSizeBytes: snapshot.mediaAsset?.fileSizeBytes ?? null,
        localFilePath: mediaGate.localFilePath,
      },
      fetchImpl,
    });
  } catch (err) {
    outcome = {
      state: "retryable_error" as const,
      error: sanitizeUpstreamError(
        err instanceof Error ? err.message : "Network error during publish.",
        [tokenRes.accessToken]
      ),
    };
  }

  // 6. Apply outcome to database + emit events
  if (outcome.state === "published") {
    const publishedAt = new Date();
    await withTenantRls(tenantId, async (tx) => {
      await tx.scheduledPost.updateMany({
        where: { id: postId, tenantId },
        data: {
          status: "published",
          publishedAt,
          externalPostId: outcome.externalPostId,
          externalPostUrl: outcome.externalPostUrl,
          publishedCapability: outcome.publishedCapability,
          lastError: null,
          nextRetryAt: null,
        },
      });
      await publishSmmEvent({
        tenantId,
        eventType: "smm.post.published.v1",
        payload: {
          scheduledPostId: postId,
          platform,
          publishMode: "api_direct",
          publishedCapability: outcome.publishedCapability,
          externalPostId: outcome.externalPostId,
          externalPostUrl: outcome.externalPostUrl,
          publishedAt: publishedAt.toISOString(),
        },
      });
    });
    return {
      ok: true,
      status: 200,
      postStatus: "published",
      publishedCapability: outcome.publishedCapability,
      externalPostId: outcome.externalPostId,
      externalPostUrl: outcome.externalPostUrl,
      detail: `Published directly to ${platform}.`,
    };
  }

  if (outcome.state === "inbox_draft") {
    await withTenantRls(tenantId, async (tx) => {
      await tx.scheduledPost.updateMany({
        where: { id: postId, tenantId },
        data: {
          status: "ready",
          platformJobId: outcome.platformJobId,
          publishedCapability: "inbox_draft",
          lastError: null,
          nextRetryAt: null,
        },
      });
    });
    return {
      ok: true,
      status: 200,
      postStatus: "ready",
      publishedCapability: "inbox_draft",
      detail: outcome.detail,
    };
  }

  if (outcome.state === "processing") {
    await withTenantRls(tenantId, async (tx) => {
      await tx.scheduledPost.updateMany({
        where: { id: postId, tenantId },
        data: {
          status: "publishing",
          platformJobId: outcome.platformJobId,
          lastError: null,
        },
      });
    });
    return {
      ok: true,
      status: 202,
      postStatus: "publishing",
      detail: outcome.detail,
    };
  }

  if (outcome.state === "retryable_error") {
    const nextAttempt = snapshot.publishAttempts + 1;
    const safeErr = sanitizeUpstreamError(outcome.error, [tokenRes.accessToken]);

    if (nextAttempt >= MAX_PUBLISH_ATTEMPTS) {
      await withTenantRls(tenantId, async (tx) => {
        await tx.scheduledPost.updateMany({
          where: { id: postId, tenantId },
          data: {
            status: "failed",
            publishAttempts: nextAttempt,
            lastError: safeErr,
            nextRetryAt: null,
          },
        });
        await publishSmmEvent({
          tenantId,
          eventType: "smm.post.publish_failed.v1",
          payload: {
            scheduledPostId: postId,
            platform,
            attempts: nextAttempt,
            reason: safeErr,
          },
        });
      });
      return {
        ok: false,
        status: 502,
        code: "ERR-5020",
        postStatus: "failed",
        detail: safeErr,
      };
    }

    const delayMinutes = BACKOFF_MINUTES[nextAttempt - 1] ?? 60;
    const nextRetryAt = new Date(Date.now() + delayMinutes * 60_000);

    await withTenantRls(tenantId, async (tx) => {
      await tx.scheduledPost.updateMany({
        where: { id: postId, tenantId },
        data: {
          status: "scheduled",
          publishAttempts: nextAttempt,
          nextRetryAt,
          lastError: safeErr,
        },
      });
    });

    return {
      ok: false,
      status: 503,
      code: "ERR-5030",
      postStatus: "scheduled",
      detail: `${safeErr} Scheduled retry #${nextAttempt} in ${delayMinutes} minutes.`,
    };
  }

  // Permanent error (including Review Focus #5 token expiry)
  const safeErr = sanitizeUpstreamError(outcome.error, [tokenRes.accessToken]);
  if (outcome.tokenExpired) {
    await markSocialAccountExpired({
      tenantId,
      platform,
      reason: safeErr,
    });
  }

  await withTenantRls(tenantId, async (tx) => {
    await tx.scheduledPost.updateMany({
      where: { id: postId, tenantId },
      data: {
        status: "failed",
        lastError: safeErr,
        nextRetryAt: null,
      },
    });
    await publishSmmEvent({
      tenantId,
      eventType: "smm.post.publish_failed.v1",
      payload: {
        scheduledPostId: postId,
        platform,
        tokenExpired: Boolean(outcome.tokenExpired),
        reason: safeErr,
      },
    });
  });

  return {
    ok: false,
    status: outcome.tokenExpired ? 401 : 422,
    code: outcome.tokenExpired ? "ERR-4011" : "ERR-4222",
    postStatus: "failed",
    detail: safeErr,
  };
}

/**
 * Cron worker sweep across active workspaces (under `withCronAdminRls` only to enumerate
 * due IDs and recover stale leases; all per-post mutations run inside `withTenantRls(tenantId)`).
 */
export async function processDueScheduledPosts(params?: {
  limit?: number;
  fetchImpl?: SocialFetch;
}): Promise<{
  processedAt: string;
  candidatesFound: number;
  staleRecovered: number;
  results: Array<{
    tenantId: string;
    postId: string;
    outcome: string;
    detail: string;
  }>;
}> {
  const limit = Math.min(Math.max(params?.limit ?? 20, 1), 50);
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - STALE_LEASE_MS);

  const { staleRecovered, candidates } = await withCronAdminRls(async (tx) => {
    // 1. Recover stale leases (publishing with no platformJobId older than 10 min)
    const staleRows = await tx.scheduledPost.findMany({
      where: {
        publishMode: "api_direct",
        status: "publishing",
        platformJobId: null,
        updatedAt: { lt: staleCutoff },
      },
      select: { id: true, tenantId: true, publishAttempts: true, platform: true },
      take: limit,
    });

    let recoveredCount = 0;
    for (const stale of staleRows) {
      if (stale.publishAttempts >= MAX_PUBLISH_ATTEMPTS) {
        const res = await tx.scheduledPost.updateMany({
          where: { id: stale.id, status: "publishing", platformJobId: null },
          data: {
            status: "failed",
            lastError:
              "Publish worker timed out across maximum attempts. Retry manually or use Assisted Manual Publish.",
            nextRetryAt: null,
          },
        });
        recoveredCount += res.count;
      } else {
        const res = await tx.scheduledPost.updateMany({
          where: { id: stale.id, status: "publishing", platformJobId: null },
          data: {
            status: "scheduled",
            nextRetryAt: null,
            lastError: "Recovered from stale publish worker lease; retrying.",
          },
        });
        recoveredCount += res.count;
      }
    }

    // 2. Enumerate due scheduled posts & in-progress async container polls
    const dueRows = await tx.scheduledPost.findMany({
      where: {
        publishMode: "api_direct",
        OR: [
          {
            status: "scheduled",
            scheduledFor: { lte: now },
            OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
          },
          {
            status: "publishing",
            platformJobId: { not: null },
          },
        ],
      },
      orderBy: { scheduledFor: "asc" },
      select: { id: true, tenantId: true },
      take: limit,
    });

    return { staleRecovered: recoveredCount, candidates: dueRows };
  });

  const results: Array<{
    tenantId: string;
    postId: string;
    outcome: string;
    detail: string;
  }> = [];

  for (const item of candidates) {
    const res = await dispatchDirectPublishForPost({
      tenantId: item.tenantId,
      postId: item.id,
      trigger: "cron_worker",
      fetchImpl: params?.fetchImpl,
    });
    results.push({
      tenantId: item.tenantId,
      postId: item.id,
      outcome: res.postStatus ?? (res.ok ? "ok" : "error"),
      detail: res.detail,
    });
  }

  return {
    processedAt: new Date().toISOString(),
    candidatesFound: candidates.length,
    staleRecovered,
    results,
  };
}
