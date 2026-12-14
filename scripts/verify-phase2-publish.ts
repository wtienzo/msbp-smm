import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { NextRequest } from "next/server";
import { prisma, withTenantRls } from "@/lib/prisma";
import { SESSION_COOKIE_NAME, signSessionToken } from "@/lib/smm/auth";
import {
  getLocalMediaDirectory,
  resolveSafeLocalFilePath,
} from "@/lib/smm/media-storage";
import { encryptSocialTokens } from "@/lib/smm/social/token-vault";
import { evaluateMediaForDirectPublish } from "@/lib/smm/social/media-gate";
import {
  dispatchDirectPublishForPost,
  processDueScheduledPosts,
  verifyQStashOrCronAuth,
} from "@/lib/smm/social/publish-dispatcher";
import { POST as directPublishPOST } from "@/app/api/v1/posts/[id]/direct-publish/route";
import { POST as cronPublishDuePOST } from "@/app/api/v1/cron/publish-due/route";

const TEST_TENANT_ID = "ws_phase2_publish_test";
const TEST_ADMIN_ID = "usr_phase2_publish_admin";
const TEST_VIEWER_ID = "usr_phase2_publish_viewer";

function makeSessionCookie(userId: string, role: "workspace_admin" | "marketer" | "viewer") {
  const token = signSessionToken({
    sub: userId,
    email: `${role}@publish.test`,
    name: `Test ${role}`,
    role,
    tenant_id: TEST_TENANT_ID,
    authorized_tenants: [TEST_TENANT_ID],
  });
  return `${SESSION_COOKIE_NAME}=${token}`;
}

function makeSignedQStashJwt(params: {
  signingKey: string;
  url: string;
  body: string;
}) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const bodyHash = crypto.createHash("sha256").update(params.body).digest("base64url");
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      iss: "Upstash",
      sub: params.url,
      exp: now + 300,
      nbf: now - 10,
      iat: now,
      jti: `msg_${crypto.randomUUID()}`,
      body: bodyHash,
    })
  ).toString("base64url");
  const sig = crypto
    .createHmac("sha256", params.signingKey)
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${sig}`;
}

async function seedFixture() {
  await withTenantRls(TEST_TENANT_ID, async (tx) => {
    await tx.workspace.upsert({
      where: { id: TEST_TENANT_ID },
      create: {
        id: TEST_TENANT_ID,
        name: "Phase 2 Publish Test Workspace",
        slug: "phase2-publish-test",
      },
      update: {},
    });

    await tx.workspaceUser.upsert({
      where: { id: TEST_ADMIN_ID },
      create: {
        id: TEST_ADMIN_ID,
        tenantId: TEST_TENANT_ID,
        email: "workspace_admin@publish.test",
        firstName: "Pub",
        lastName: "Admin",
        roleName: "workspace_admin",
        passwordHash: "scrypt$00$00",
        isActive: true,
      },
      update: { isActive: true, roleName: "workspace_admin" },
    });

    await tx.workspaceUser.upsert({
      where: { id: TEST_VIEWER_ID },
      create: {
        id: TEST_VIEWER_ID,
        tenantId: TEST_TENANT_ID,
        email: "viewer@publish.test",
        firstName: "Pub",
        lastName: "Viewer",
        roleName: "viewer",
        passwordHash: "scrypt$00$00",
        isActive: true,
      },
      update: { isActive: true, roleName: "viewer" },
    });

    // Clean prior test posts & events
    await tx.scheduledPost.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
    await tx.mediaAsset.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
    await tx.socialAccountConnection.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
    await tx.smmDomainEvent.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
  });

  // Create a tiny real local video file for local_dev upload tests
  const localKey = `${TEST_TENANT_ID}__sample-clip.mp4`;
  await fs.mkdir(getLocalMediaDirectory(), { recursive: true });
  const localPath = resolveSafeLocalFilePath(localKey);
  assert(localPath, "localPath must resolve cleanly");
  await fs.writeFile(localPath, Buffer.from("00000018667479706d703432", "hex"));

  const media = await withTenantRls(TEST_TENANT_ID, async (tx) => {
    const localAsset = await tx.mediaAsset.create({
      data: {
        tenantId: TEST_TENANT_ID,
        source: "upload",
        storageProvider: "local_dev",
        storageKey: localKey,
        publicUrl: `/api/v1/media/local/${localKey}`,
        fileName: "sample-clip.mp4",
        mimeType: "video/mp4",
        fileSizeBytes: 12,
        durationSec: 18,
        width: 1080,
        height: 1920,
        aspectRatio: "9:16",
      },
    });

    const cdnAsset = await tx.mediaAsset.create({
      data: {
        tenantId: TEST_TENANT_ID,
        source: "external_url",
        storageProvider: "external_url",
        storageKey: "",
        publicUrl: "https://cdn.example.com/videos/demo-reel.mp4",
        fileName: "demo-reel.mp4",
        mimeType: "video/mp4",
        fileSizeBytes: 2400000,
        durationSec: 25,
        width: 1080,
        height: 1920,
        aspectRatio: "9:16",
      },
    });

    const driveAsset = await tx.mediaAsset.create({
      data: {
        tenantId: TEST_TENANT_ID,
        source: "external_url",
        storageProvider: "external_url",
        storageKey: "",
        publicUrl: "https://drive.google.com/file/d/abc12345/view?usp=sharing",
        fileName: "drive-link.mp4",
        mimeType: "video/mp4",
      },
    });

    return { localAsset, cdnAsset, driveAsset, localPath };
  });

  return media;
}

async function seedSocialConnection(params: {
  platform: "youtube_shorts" | "instagram_reels" | "tiktok";
  accessToken: string;
  publishCapability: "direct" | "inbox_draft";
  externalAccountId: string;
  metadata?: Record<string, unknown>;
}) {
  const encryptedTokens = encryptSocialTokens({
    tenantId: TEST_TENANT_ID,
    platform: params.platform,
    tokens: {
      accessToken: params.accessToken,
      refreshToken: "refresh-token-value",
      tokenType: "Bearer",
    },
  });

  await withTenantRls(TEST_TENANT_ID, async (tx) => {
    await tx.socialAccountConnection.upsert({
      where: {
        tenantId_platform: {
          tenantId: TEST_TENANT_ID,
          platform: params.platform,
        },
      },
      create: {
        tenantId: TEST_TENANT_ID,
        platform: params.platform,
        accountHandle: `@test_${params.platform}`,
        externalAccountId: params.externalAccountId,
        status: "connected",
        publishCapability: params.publishCapability,
        scopesJson: JSON.stringify(["publish"]),
        encryptedTokens,
        accountMetadataJson: JSON.stringify(params.metadata ?? {}),
        tokenExpiresAt: new Date(Date.now() + 30 * 24 * 3600_000),
      },
      update: {
        status: "connected",
        publishCapability: params.publishCapability,
        externalAccountId: params.externalAccountId,
        encryptedTokens,
        accountMetadataJson: JSON.stringify(params.metadata ?? {}),
        tokenExpiresAt: new Date(Date.now() + 30 * 24 * 3600_000),
        lastError: null,
      },
    });
  });
}

async function main() {
  const { localAsset, cdnAsset, driveAsset, localPath } = await seedFixture();

  try {
    // 1. Review Focus #3a: Media Delivery Gate
    const nullGate = await evaluateMediaForDirectPublish(null);
    assert.equal(nullGate.ok, false);
    if (!nullGate.ok) assert.equal(nullGate.code, "ERR-4221");

    const driveGate = await evaluateMediaForDirectPublish(driveAsset);
    assert.equal(driveGate.ok, false);
    if (!driveGate.ok) assert.equal(driveGate.code, "ERR-4221");

    const dropboxGate = await evaluateMediaForDirectPublish({
      ...driveAsset,
      publicUrl: "https://www.dropbox.com/s/xyz123/video.mp4?dl=0",
    });
    assert.equal(dropboxGate.ok, false);
    if (!dropboxGate.ok) assert.equal(dropboxGate.code, "ERR-4221");

    const loomGate = await evaluateMediaForDirectPublish({
      ...driveAsset,
      publicUrl: "https://www.loom.com/share/abc987654",
    });
    assert.equal(loomGate.ok, false);
    if (!loomGate.ok) assert.equal(loomGate.code, "ERR-4221");

    const cdnGate = await evaluateMediaForDirectPublish(cdnAsset);
    assert.equal(cdnGate.ok, true);
    if (cdnGate.ok) {
      assert.equal(cdnGate.sourceProvider, "external_url");
      assert.equal(cdnGate.deliveryUrl, cdnAsset.publicUrl);
    }

    const localGate = await evaluateMediaForDirectPublish(localAsset);
    assert.equal(localGate.ok, true);
    if (localGate.ok) {
      assert.equal(localGate.sourceProvider, "local_dev");
      assert.equal(localGate.localFilePath, localPath);
    }

    // Also test R2 presigned GET generation with mock R2 env vars
    const origR2 = {
      id: process.env.R2_ACCOUNT_ID,
      key: process.env.R2_ACCESS_KEY_ID,
      sec: process.env.R2_SECRET_ACCESS_KEY,
      bucket: process.env.R2_BUCKET_NAME,
    };
    process.env.R2_ACCOUNT_ID = "acc123456";
    process.env.R2_ACCESS_KEY_ID = "test_access_key";
    process.env.R2_SECRET_ACCESS_KEY = "test_secret_key";
    process.env.R2_BUCKET_NAME = "smm-media";
    const r2Gate = await evaluateMediaForDirectPublish({
      ...cdnAsset,
      storageProvider: "cloudflare_r2",
      storageKey: `${TEST_TENANT_ID}/clip.mp4`,
      publicUrl: `r2://${TEST_TENANT_ID}/clip.mp4`,
    });
    process.env.R2_ACCOUNT_ID = origR2.id;
    process.env.R2_ACCESS_KEY_ID = origR2.key;
    process.env.R2_SECRET_ACCESS_KEY = origR2.sec;
    process.env.R2_BUCKET_NAME = origR2.bucket;
    assert.equal(r2Gate.ok, true);
    if (r2Gate.ok) {
      assert.equal(r2Gate.sourceProvider, "cloudflare_r2");
      assert.ok(r2Gate.deliveryUrl.includes("X-Amz-Signature="), "R2 must return fresh presigned GET URL");
    }
    console.log("  [PASS] Check 1/7: Media Delivery Gate blocks viewer links (ERR-4221) and admits R2/local_dev/CDN");

    // 2. Review Focus #3b: TikTok inbox_draft re-upload guard (409 ERR-4091)
    await seedSocialConnection({
      platform: "tiktok",
      accessToken: "tk-access-token-secret",
      publishCapability: "inbox_draft",
      externalAccountId: "tk_open_123",
    });

    const inboxPost = await withTenantRls(TEST_TENANT_ID, (tx) =>
      tx.scheduledPost.create({
        data: {
          tenantId: TEST_TENANT_ID,
          mediaAssetId: localAsset.id,
          platform: "tiktok",
          publishMode: "api_direct",
          status: "ready",
          publishedCapability: "inbox_draft",
          platformJobId: "tt_inbox_job_01",
          scheduledFor: new Date(),
          title: "Already in TikTok Inbox",
          caption: "Caption",
          hashtagsJson: JSON.stringify(["viral"]),
        },
      })
    );

    const guardReq = new NextRequest(
      `http://localhost:3005/api/v1/posts/${inboxPost.id}/direct-publish`,
      {
        method: "POST",
        headers: {
          cookie: makeSessionCookie(TEST_ADMIN_ID, "workspace_admin"),
        },
      }
    );
    const guardRes = await directPublishPOST(guardReq, {
      params: Promise.resolve({ id: inboxPost.id }),
    });
    assert.equal(guardRes.status, 409, "Already-delivered inbox_draft post must return 409");
    const guardJson = await guardRes.json();
    assert.equal(guardJson.code, "ERR-4091");

    // Viewer RBAC check on direct-publish
    const viewerReq = new NextRequest(
      `http://localhost:3005/api/v1/posts/${inboxPost.id}/direct-publish`,
      {
        method: "POST",
        headers: { cookie: makeSessionCookie(TEST_VIEWER_ID, "viewer") },
      }
    );
    const viewerRes = await directPublishPOST(viewerReq, {
      params: Promise.resolve({ id: inboxPost.id }),
    });
    assert.equal(viewerRes.status, 403, "Viewer must receive 403 on direct-publish");
    console.log("  [PASS] Check 2/7: TikTok inbox_draft re-upload guard (409 ERR-4091) and viewer RBAC (403) verified");

    // 3. Review Focus #2: Concurrent double-publish race + YouTube adapter
    await seedSocialConnection({
      platform: "youtube_shorts",
      accessToken: "yt-live-token-xyz",
      publishCapability: "direct",
      externalAccountId: "UC_TEST_CHANNEL",
      metadata: { defaultPrivacy: "private" },
    });

    const ytPost = await withTenantRls(TEST_TENANT_ID, (tx) =>
      tx.scheduledPost.create({
        data: {
          tenantId: TEST_TENANT_ID,
          mediaAssetId: localAsset.id,
          platform: "youtube_shorts",
          publishMode: "api_direct",
          status: "scheduled",
          scheduledFor: new Date(Date.now() - 60_000),
          title: "Launch Walkthrough",
          caption: "Check out our new workflow",
          hashtagsJson: JSON.stringify(["smallbusiness", "marketing"]),
        },
      })
    );

    let ytUploadCalls = 0;
    let capturedYtBody: Record<string, unknown> | null = null;
    const ytFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("upload/youtube/v3/videos") && init?.method === "POST") {
        ytUploadCalls += 1;
        capturedYtBody = JSON.parse(String(init.body ?? "{}"));
        await new Promise((r) => setTimeout(r, 40));
        return new Response(null, {
          status: 200,
          headers: {
            Location: "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=abc",
          },
        });
      }
      if (url.includes("upload_id=abc") && init?.method === "PUT") {
        return new Response(JSON.stringify({ id: "dQw4w9WgXcQ" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected YouTube fetch: ${url}`);
    };

    const [r1, r2] = await Promise.all([
      dispatchDirectPublishForPost({
        tenantId: TEST_TENANT_ID,
        postId: ytPost.id,
        trigger: "manual_now",
        fetchImpl: ytFetch,
      }),
      dispatchDirectPublishForPost({
        tenantId: TEST_TENANT_ID,
        postId: ytPost.id,
        trigger: "cron_worker",
        fetchImpl: ytFetch,
      }),
    ]);

    assert.equal(ytUploadCalls, 1, "Concurrent dispatch must execute exactly 1 upstream upload");
    assert.equal([r1.ok, r2.ok].filter(Boolean).length, 1, "Exactly one racer wins the claim");
    assert.ok(capturedYtBody, "YouTube metadata payload must be captured");
    const ytSnippet = (capturedYtBody as { snippet?: { title?: string; description?: string }; status?: { privacyStatus?: string } }).snippet;
    const ytStatus = (capturedYtBody as { status?: { privacyStatus?: string } }).status;
    assert.ok(
      ytSnippet?.title?.includes("#Shorts") || ytSnippet?.description?.includes("#Shorts"),
      "YouTube Shorts upload must include #Shorts guard"
    );
    assert.equal(ytStatus?.privacyStatus, "private", "YouTube privacy must default to private");

    const ytUpdated = await withTenantRls(TEST_TENANT_ID, (tx) =>
      tx.scheduledPost.findUnique({ where: { id: ytPost.id } })
    );
    assert.equal(ytUpdated?.status, "published");
    assert.equal(ytUpdated?.externalPostId, "dQw4w9WgXcQ");
    assert.equal(ytUpdated?.externalPostUrl, "https://youtube.com/shorts/dQw4w9WgXcQ");
    assert.equal(ytUpdated?.publishedCapability, "direct");

    const ytEvents = await withTenantRls(TEST_TENANT_ID, (tx) =>
      tx.smmDomainEvent.findMany({
        where: { tenantId: TEST_TENANT_ID, eventType: "smm.post.published.v1" },
      })
    );
    assert.equal(ytEvents.length, 1, "smm.post.published.v1 must be emitted once");
    console.log("  [PASS] Check 3/7: Concurrent double-publish race (1 upload) & YouTube Shorts resumable publish verified");

    // 4. Instagram 2-step async container (tick 1 -> IN_PROGRESS, tick 2 -> FINISHED -> published)
    await seedSocialConnection({
      platform: "instagram_reels",
      accessToken: "ig-live-token-xyz",
      publishCapability: "direct",
      externalAccountId: "1784140000111222",
    });

    const igPost = await withTenantRls(TEST_TENANT_ID, (tx) =>
      tx.scheduledPost.create({
        data: {
          tenantId: TEST_TENANT_ID,
          mediaAssetId: cdnAsset.id,
          platform: "instagram_reels",
          publishMode: "api_direct",
          status: "scheduled",
          scheduledFor: new Date(Date.now() - 60_000),
          title: "Instagram Reels Launch",
          caption: "Watch this reel",
          hashtagsJson: JSON.stringify(["reels", "smallbiz"]),
        },
      })
    );

    let igContainerCreateCount = 0;
    let igPollTick = 0;
    const igFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/1784140000111222/media?") || (url.endsWith("/1784140000111222/media") && init?.method === "POST")) {
        igContainerCreateCount += 1;
        return new Response(JSON.stringify({ id: "ig_container_999" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/ig_container_999")) {
        igPollTick += 1;
        return new Response(
          JSON.stringify({
            status_code: igPollTick === 1 ? "IN_PROGRESS" : "FINISHED",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("/1784140000111222/media_publish")) {
        return new Response(JSON.stringify({ id: "17999888777666" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/17999888777666")) {
        return new Response(
          JSON.stringify({ permalink: "https://www.instagram.com/reel/Cxyz123/" }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      throw new Error(`Unexpected Instagram fetch: ${url}`);
    };

    const igTick1 = await dispatchDirectPublishForPost({
      tenantId: TEST_TENANT_ID,
      postId: igPost.id,
      trigger: "cron_worker",
      fetchImpl: igFetch,
    });
    assert.equal(igTick1.ok, true);
    assert.equal(igTick1.postStatus, "publishing");

    const igMid = await withTenantRls(TEST_TENANT_ID, (tx) =>
      tx.scheduledPost.findUnique({ where: { id: igPost.id } })
    );
    assert.equal(igMid?.status, "publishing");
    assert.equal(igMid?.platformJobId, "ig_container_999");

    const igTick2 = await dispatchDirectPublishForPost({
      tenantId: TEST_TENANT_ID,
      postId: igPost.id,
      trigger: "cron_worker",
      fetchImpl: igFetch,
    });
    assert.equal(igTick2.ok, true);
    assert.equal(igTick2.postStatus, "published");
    assert.equal(igContainerCreateCount, 1, "Tick 2 must poll existing container without re-uploading");

    const igDone = await withTenantRls(TEST_TENANT_ID, (tx) =>
      tx.scheduledPost.findUnique({ where: { id: igPost.id } })
    );
    assert.equal(igDone?.externalPostId, "17999888777666");
    assert.equal(igDone?.externalPostUrl, "https://www.instagram.com/reel/Cxyz123/");
    console.log("  [PASS] Check 4/7: Instagram 2-step async container publish polls existing job without re-uploading");

    // 5. TikTok Inbox Draft (FILE_UPLOAD) + TikTok Direct Post (privacy & compliance options)
    const ttDraftPost = await withTenantRls(TEST_TENANT_ID, (tx) =>
      tx.scheduledPost.create({
        data: {
          tenantId: TEST_TENANT_ID,
          mediaAssetId: localAsset.id,
          platform: "tiktok",
          publishMode: "api_direct",
          status: "scheduled",
          scheduledFor: new Date(Date.now() - 60_000),
          title: "TikTok Draft Test",
          caption: "Draft upload",
          hashtagsJson: JSON.stringify(["tiktok"]),
        },
      })
    );

    let ttDraftSource = "";
    const ttDraftFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/v2/post/publish/inbox/video/init/")) {
        const body = JSON.parse(String(init?.body ?? "{}"));
        ttDraftSource = body.source_info?.source ?? "";
        return new Response(
          JSON.stringify({
            data: {
              publish_id: "tt_pub_inbox_77",
              upload_url: "https://open-upload.tiktokapis.com/upload/77",
            },
            error: { code: "ok" },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("open-upload.tiktokapis.com/upload/77") && init?.method === "PUT") {
        return new Response(null, { status: 201 });
      }
      throw new Error(`Unexpected TikTok draft fetch: ${url}`);
    };

    const ttDraftRes = await dispatchDirectPublishForPost({
      tenantId: TEST_TENANT_ID,
      postId: ttDraftPost.id,
      trigger: "manual_now",
      fetchImpl: ttDraftFetch,
    });
    assert.equal(ttDraftRes.ok, true);
    assert.equal(ttDraftSource, "FILE_UPLOAD");
    const ttDraftSaved = await withTenantRls(TEST_TENANT_ID, (tx) =>
      tx.scheduledPost.findUnique({ where: { id: ttDraftPost.id } })
    );
    assert.equal(ttDraftSaved?.status, "ready");
    assert.equal(ttDraftSaved?.publishedCapability, "inbox_draft");
    assert.equal(ttDraftSaved?.platformJobId, "tt_pub_inbox_77");

    // TikTok Direct Post mode
    await seedSocialConnection({
      platform: "tiktok",
      accessToken: "tk-direct-token",
      publishCapability: "direct",
      externalAccountId: "tk_open_direct",
    });

    const ttDirectPost = await withTenantRls(TEST_TENANT_ID, (tx) =>
      tx.scheduledPost.create({
        data: {
          tenantId: TEST_TENANT_ID,
          mediaAssetId: localAsset.id,
          platform: "tiktok",
          publishMode: "api_direct",
          status: "scheduled",
          scheduledFor: new Date(Date.now() - 60_000),
          title: "TikTok Direct Launch",
          caption: "Direct publish!",
          hashtagsJson: JSON.stringify(["launch"]),
          platformOptionsJson: JSON.stringify({
            tiktokPrivacyLevel: "PUBLIC_TO_EVERYONE",
            allowComment: true,
            allowDuet: false,
            allowStitch: true,
          }),
        },
      })
    );

    let capturedDirectInit: Record<string, unknown> | null = null;
    const ttDirectFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/v2/post/publish/video/init/")) {
        capturedDirectInit = JSON.parse(String(init?.body ?? "{}"));
        return new Response(
          JSON.stringify({
            data: {
              publish_id: "tt_direct_88",
              upload_url: "https://open-upload.tiktokapis.com/upload/88",
            },
            error: { code: "ok" },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("open-upload.tiktokapis.com/upload/88") && init?.method === "PUT") {
        return new Response(null, { status: 201 });
      }
      throw new Error(`Unexpected TikTok direct fetch: ${url}`);
    };

    const ttDirectRes = await dispatchDirectPublishForPost({
      tenantId: TEST_TENANT_ID,
      postId: ttDirectPost.id,
      trigger: "manual_now",
      fetchImpl: ttDirectFetch,
    });
    assert.equal(ttDirectRes.ok, true);
    const directInfo = (capturedDirectInit as { post_info?: Record<string, unknown> } | null)?.post_info;
    assert.equal(directInfo?.privacy_level, "PUBLIC_TO_EVERYONE");
    assert.equal(directInfo?.disable_duet, true);
    assert.equal(directInfo?.disable_comment, false);
    const ttDirectSaved = await withTenantRls(TEST_TENANT_ID, (tx) =>
      tx.scheduledPost.findUnique({ where: { id: ttDirectPost.id } })
    );
    assert.equal(ttDirectSaved?.status, "published");
    assert.equal(ttDirectSaved?.publishedCapability, "direct");
    console.log("  [PASS] Check 5/7: TikTok FILE_UPLOAD Inbox Draft and Direct Post compliance toggles verified");

    // 6. Stale-lease recovery, 503 exponential backoff, and Review Focus #5 (401/Meta 190 token expired)
    const stalePost = await withTenantRls(TEST_TENANT_ID, async (tx) => {
      const created = await tx.scheduledPost.create({
        data: {
          tenantId: TEST_TENANT_ID,
          mediaAssetId: localAsset.id,
          platform: "youtube_shorts",
          publishMode: "api_direct",
          status: "publishing",
          platformJobId: null,
          publishAttempts: 0,
          scheduledFor: new Date(Date.now() - 20 * 60_000),
          title: "Stale Worker Crash Recovery",
          caption: "Recover me",
          hashtagsJson: JSON.stringify(["Shorts"]),
        },
      });
      await tx.$executeRaw`
        UPDATE "ScheduledPost"
        SET "updatedAt" = NOW() - INTERVAL '15 minutes'
        WHERE id = ${created.id}
      `;
      return created;
    });

    const fail503Fetch: typeof fetch = async () =>
      new Response("Service Unavailable", { status: 503 });

    const cronSummary = await processDueScheduledPosts({
      limit: 10,
      fetchImpl: fail503Fetch,
    });
    assert.ok(cronSummary.staleRecovered >= 1, "Stale publishing lease must be recovered");

    const after503 = await withTenantRls(TEST_TENANT_ID, (tx) =>
      tx.scheduledPost.findUnique({ where: { id: stalePost.id } })
    );
    assert.equal(after503?.status, "scheduled", "Transient 503 must reschedule for backoff retry");
    assert.equal(after503?.publishAttempts, 1);
    assert.ok(
      after503?.nextRetryAt && after503.nextRetryAt.getTime() > Date.now() + 4 * 60_000,
      "Backoff attempt 1 must delay ~5 minutes"
    );

    // Review Focus #5: Meta code 190 / HTTP 401 marks SocialAccountConnection expired, zero retries, sanitized lastError
    const secretToken = "IGQVJ_SUPER_SECRET_RAW_TOKEN_VALUE_99999";
    await seedSocialConnection({
      platform: "instagram_reels",
      accessToken: secretToken,
      publishCapability: "direct",
      externalAccountId: "1784140000111222",
    });
    const expiredPost = await withTenantRls(TEST_TENANT_ID, (tx) =>
      tx.scheduledPost.create({
        data: {
          tenantId: TEST_TENANT_ID,
          mediaAssetId: cdnAsset.id,
          platform: "instagram_reels",
          publishMode: "api_direct",
          status: "scheduled",
          scheduledFor: new Date(Date.now() - 60_000),
          title: "Revoked Token Post",
          caption: "Should fail cleanly",
          hashtagsJson: JSON.stringify(["reels"]),
        },
      })
    );

    const meta190Fetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          error: {
            message: `Error validating access token Bearer ${secretToken}: Session has expired`,
            code: 190,
          },
        }),
        { status: 400, headers: { "content-type": "application/json" } }
      );

    const expiredOutcome = await dispatchDirectPublishForPost({
      tenantId: TEST_TENANT_ID,
      postId: expiredPost.id,
      trigger: "manual_now",
      fetchImpl: meta190Fetch,
    });
    assert.equal(expiredOutcome.ok, false);
    assert.equal(expiredOutcome.postStatus, "failed");

    const [expiredPostRow, expiredConnRow, expiredEvents] = await withTenantRls(
      TEST_TENANT_ID,
      async (tx) => [
        await tx.scheduledPost.findUnique({ where: { id: expiredPost.id } }),
        await tx.socialAccountConnection.findUnique({
          where: {
            tenantId_platform: {
              tenantId: TEST_TENANT_ID,
              platform: "instagram_reels",
            },
          },
        }),
        await tx.smmDomainEvent.findMany({
          where: {
            tenantId: TEST_TENANT_ID,
            eventType: { in: ["smm.account.expired.v1", "smm.post.publish_failed.v1"] },
          },
        }),
      ]
    );

    assert.equal(expiredPostRow?.status, "failed", "Token expiry must fail immediately without retry");
    assert.equal(expiredPostRow?.nextRetryAt, null);
    assert.ok(
      expiredPostRow?.lastError && !expiredPostRow.lastError.includes(secretToken),
      "lastError must never leak raw token strings"
    );
    assert.equal(expiredConnRow?.status, "expired");
    assert.ok(
      expiredEvents.some((e) => e.eventType === "smm.account.expired.v1"),
      "smm.account.expired.v1 must be emitted"
    );
    assert.ok(
      expiredEvents.some((e) => e.eventType === "smm.post.publish_failed.v1"),
      "smm.post.publish_failed.v1 must be emitted"
    );
    console.log("  [PASS] Check 6/7: Stale-lease recovery, 503 backoff (+5m), and Meta 190/401 token expiry sanitization verified");

    // 7. POST /api/v1/cron/publish-due auth (missing -> 401, CRON_SECRET Bearer, QStash Upstash-Signature)
    const origCron = process.env.CRON_SECRET;
    const origQStashCurr = process.env.QSTASH_CURRENT_SIGNING_KEY;
    const origQStashNext = process.env.QSTASH_NEXT_SIGNING_KEY;
    process.env.CRON_SECRET = "cron-super-secret-value-123456";
    process.env.QSTASH_CURRENT_SIGNING_KEY = "qstash-signing-key-current-secret";
    process.env.QSTASH_NEXT_SIGNING_KEY = "qstash-signing-key-next-secret";

    try {
      const unauthReq = new NextRequest("http://localhost:3005/api/v1/cron/publish-due", {
        method: "POST",
      });
      const unauthRes = await cronPublishDuePOST(unauthReq);
      assert.equal(unauthRes.status, 401);
      const unauthJson = await unauthRes.json();
      assert.equal(unauthJson.code, "ERR-4010");

      const bearerReq = new NextRequest("http://localhost:3005/api/v1/cron/publish-due", {
        method: "POST",
        headers: { authorization: "Bearer cron-super-secret-value-123456" },
      });
      assert.equal(verifyQStashOrCronAuth(bearerReq, ""), true);
      const bearerRes = await cronPublishDuePOST(bearerReq);
      assert.equal(bearerRes.status, 200);

      const qstashUrl = "https://smm.example.com/api/v1/cron/publish-due";
      const qstashBody = JSON.stringify({ trigger: "qstash" });
      const goodSig = makeSignedQStashJwt({
        signingKey: process.env.QSTASH_CURRENT_SIGNING_KEY,
        url: qstashUrl,
        body: qstashBody,
      });
      const qstashReq = new NextRequest(qstashUrl, {
        method: "POST",
        headers: { "upstash-signature": goodSig },
        body: qstashBody,
      });
      assert.equal(verifyQStashOrCronAuth(qstashReq, qstashBody), true);

      const badQstashReq = new NextRequest(qstashUrl, {
        method: "POST",
        headers: { "upstash-signature": `${goodSig}tampered` },
        body: qstashBody,
      });
      assert.equal(verifyQStashOrCronAuth(badQstashReq, qstashBody), false);
    } finally {
      process.env.CRON_SECRET = origCron;
      process.env.QSTASH_CURRENT_SIGNING_KEY = origQStashCurr;
      process.env.QSTASH_NEXT_SIGNING_KEY = origQStashNext;
    }
    console.log("  [PASS] Check 7/7: /api/v1/cron/publish-due auth verified (401, CRON_SECRET Bearer, QStash JWT HMAC)");

    console.log("\nPhase 2 Direct Publish & Worker verification passed (7/7 checks).");
  } finally {
    await fs.unlink(localPath).catch(() => {});
    await withTenantRls(TEST_TENANT_ID, async (tx) => {
      await tx.scheduledPost.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
      await tx.mediaAsset.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
      await tx.socialAccountConnection.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
      await tx.smmDomainEvent.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
      await tx.workspaceUser.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
      await tx.workspace.deleteMany({ where: { id: TEST_TENANT_ID } });
    });
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("  [FAIL] Phase 2 Publish verification failed:", err);
  process.exit(1);
});
