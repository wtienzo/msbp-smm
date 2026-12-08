import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { NextRequest } from "next/server";
import { prisma, withTenantRls } from "@/lib/prisma";
import { hashPassword, signSessionToken } from "@/lib/smm/auth";
import {
  evaluateVideoSpecs,
  extractYouTubeVideoId,
  MAX_VIDEO_FILE_SIZE_BYTES,
  validateExternalMediaUrl,
} from "@/lib/smm/video-specs";
import {
  createPresignedDownloadUrl,
  createPresignedUpload,
  getLocalMediaDirectory,
  getMediaStorageStatus,
} from "@/lib/smm/media-storage";
import {
  GET as listCampaigns,
  POST as createCampaign,
} from "@/app/api/v1/campaigns/route";
import {
  GET as getCampaignById,
  PATCH as patchCampaign,
  DELETE as deleteCampaign,
} from "@/app/api/v1/campaigns/[id]/route";
import { POST as presignMedia } from "@/app/api/v1/media/presign/route";
import {
  GET as listMediaAssets,
  POST as attachMedia,
} from "@/app/api/v1/media/attach/route";
import {
  GET as getLocalMedia,
  PUT as putLocalMedia,
} from "@/app/api/v1/media/local/[key]/route";
import {
  GET as listPosts,
  POST as createPost,
} from "@/app/api/v1/posts/route";
import {
  GET as getPostById,
  PATCH as patchPost,
  DELETE as deletePost,
} from "@/app/api/v1/posts/[id]/route";
import { POST as publishPost } from "@/app/api/v1/posts/[id]/publish/route";

async function main() {
  const suffix = `${Date.now()}`;
  let workspaceId: string | null = null;
  let originalStorageUsedBytes: number | null = null;
  let originalStorageQuotaBytes: number | null = null;
  let tempViewerId: string | null = null;
  const createdCampaignIds: string[] = [];
  const createdMediaAssetIds: string[] = [];
  const createdPostIds: string[] = [];
  const createdDomainEventIds: string[] = [];
  const createdLocalKeys: string[] = [];

  const originalNodeEnv = process.env.NODE_ENV;
  const originalR2AccountId = process.env.R2_ACCOUNT_ID;
  const originalR2AccessKey = process.env.R2_ACCESS_KEY_ID;
  const originalR2SecretKey = process.env.R2_SECRET_ACCESS_KEY;
  const originalR2Bucket = process.env.R2_BUCKET_NAME;
  const originalR2PublicBaseUrl = process.env.R2_PUBLIC_BASE_URL;

  try {
    // -------------------------------------------------------------------------
    // Check 1: validateExternalMediaUrl rejects dangerous schemes & SSRF hosts
    // -------------------------------------------------------------------------
    const rejectedUrls = [
      "javascript:alert(1)",
      "http://169.254.169.254/latest",
      "https://169.254.169.254/latest/meta-data/",
      "http://cdn.example.com/clip.mp4",
      "file:///etc/passwd",
      "https://user:pass@cdn.example.com/clip.mp4",
      "https://127.0.0.1/clip.mp4",
      "https://localhost/clip.mp4",
      "https://10.0.0.5/clip.mp4",
      "https://192.168.1.25/clip.mp4",
      "https://172.16.4.10/clip.mp4",
      "https://172.31.255.254/clip.mp4",
      "https://[::1]/clip.mp4",
      "https://[::ffff:127.0.0.1]/clip.mp4",
      "https://[::127.0.0.1]/clip.mp4",
      "https://[::169.254.169.254]/latest",
      "https://[::ffff:0:127.0.0.1]/clip.mp4",
      "https://[64:ff9b::169.254.169.254]/latest",
      "https://[64:ff9b:1::127.0.0.1]/clip.mp4",
      "https://[100::1]/clip.mp4",
      "https://[2001:db8::1]/clip.mp4",
      "https://[fc00::1]/clip.mp4",
      "https://[fe80::1]/clip.mp4",
      "https://[fec0::1]/clip.mp4",
      "https://[ff02::1]/clip.mp4",
    ];

    for (const badUrl of rejectedUrls) {
      const check = validateExternalMediaUrl(badUrl);
      assert.equal(
        check.ok,
        false,
        `Expected URL to be rejected: ${badUrl}`
      );
    }
    console.log(
      "  [PASS] Check 1/9: validateExternalMediaUrl rejects non-HTTPS, credentials, loopback, RFC1918, and link-local hosts"
    );

    // -------------------------------------------------------------------------
    // Check 2: Viewer-page URL classification (Drive, Dropbox, Loom)
    // -------------------------------------------------------------------------
    const driveCheck = validateExternalMediaUrl(
      "https://drive.google.com/file/d/abc/view"
    );
    assert.equal(driveCheck.ok, true);
    if (driveCheck.ok) {
      assert.equal(driveCheck.isViewerPage, true);
      assert.equal(driveCheck.providerHint, "google_drive");
    }

    const dropboxCheck = validateExternalMediaUrl(
      "https://www.dropbox.com/s/xyz123/clip.mp4?dl=0"
    );
    assert.equal(dropboxCheck.ok, true);
    if (dropboxCheck.ok) {
      assert.equal(dropboxCheck.isViewerPage, true);
      assert.equal(dropboxCheck.providerHint, "dropbox");
    }

    const loomCheck = validateExternalMediaUrl(
      "https://www.loom.com/share/abc123def456"
    );
    assert.equal(loomCheck.ok, true);
    if (loomCheck.ok) {
      assert.equal(loomCheck.isViewerPage, true);
      assert.equal(loomCheck.providerHint, "loom");
    }
    console.log(
      "  [PASS] Check 2/9: validateExternalMediaUrl classifies Drive, Dropbox, and Loom links as viewer pages"
    );

    // -------------------------------------------------------------------------
    // Check 3: Direct CDN .mp4/.mov classification
    // -------------------------------------------------------------------------
    const mp4Check = validateExternalMediaUrl(
      "https://cdn.example.com/clip.mp4"
    );
    assert.equal(mp4Check.ok, true);
    if (mp4Check.ok) {
      assert.equal(mp4Check.isViewerPage, false);
    }

    const movCheck = validateExternalMediaUrl(
      "https://cdn.example.com/vertical-reel.mov"
    );
    assert.equal(movCheck.ok, true);
    if (movCheck.ok) {
      assert.equal(movCheck.isViewerPage, false);
    }
    console.log(
      "  [PASS] Check 3/9: validateExternalMediaUrl classifies direct .mp4/.mov CDN URLs with isViewerPage=false"
    );

    // -------------------------------------------------------------------------
    // Check 4: evaluateVideoSpecs (9:16, IG Reels 5-90s, YT Shorts <=180s, 100 MB)
    // -------------------------------------------------------------------------
    const badReelsSpec = evaluateVideoSpecs({
      platform: "instagram_reels",
      width: 1920,
      height: 1080,
      durationSec: 120,
      fileSizeBytes: 110_000_000,
    });
    assert.equal(badReelsSpec.aspectRatio, "16:9");
    assert.equal(
      badReelsSpec.warnings.length,
      3,
      `Expected 3 warnings (9:16, >90s, >100 MB), got ${JSON.stringify(badReelsSpec.warnings)}`
    );
    assert.ok(badReelsSpec.warnings.some((w) => w.includes("9:16")));
    assert.ok(badReelsSpec.warnings.some((w) => w.includes("90")));
    assert.ok(badReelsSpec.warnings.some((w) => w.includes("100 MB")));

    const goodReelsSpec = evaluateVideoSpecs({
      platform: "instagram_reels",
      width: 1080,
      height: 1920,
      durationSec: 45,
      fileSizeBytes: 24_000_000,
    });
    assert.equal(goodReelsSpec.aspectRatio, "9:16");
    assert.equal(goodReelsSpec.warnings.length, 0);

    const shortReelsSpec = evaluateVideoSpecs({
      platform: "instagram_reels",
      width: 1080,
      height: 1920,
      durationSec: 3,
      fileSizeBytes: 5_000_000,
    });
    assert.equal(shortReelsSpec.warnings.length, 1);

    const longShortsSpec = evaluateVideoSpecs({
      platform: "youtube_shorts",
      width: 1080,
      height: 1920,
      durationSec: 185,
      fileSizeBytes: 50_000_000,
    });
    assert.equal(longShortsSpec.warnings.length, 1);
    assert.ok(longShortsSpec.warnings[0].includes("180"));
    console.log(
      "  [PASS] Check 4/9: evaluateVideoSpecs flags 9:16, Reels 5-90s, Shorts <=180s, and 100 MB ceiling"
    );

    // -------------------------------------------------------------------------
    // Check 5: extractYouTubeVideoId across /shorts/, youtu.be/, and watch?v=
    // -------------------------------------------------------------------------
    assert.equal(
      extractYouTubeVideoId("https://youtube.com/shorts/dQw4w9WgXcQ"),
      "dQw4w9WgXcQ"
    );
    assert.equal(
      extractYouTubeVideoId("https://youtu.be/dQw4w9WgXcQ"),
      "dQw4w9WgXcQ"
    );
    assert.equal(
      extractYouTubeVideoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
      "dQw4w9WgXcQ"
    );
    assert.equal(
      extractYouTubeVideoId("https://cdn.example.com/clip.mp4"),
      null
    );
    console.log(
      "  [PASS] Check 5/9: extractYouTubeVideoId extracts 11-char IDs from shorts, youtu.be, and watch URLs"
    );

    // -------------------------------------------------------------------------
    // Setup Workspace + Auth Tokens for API integration checks
    // -------------------------------------------------------------------------
    const workspace = await prisma.workspace.findUnique({
      where: { slug: "msbp-marketing" },
    });
    assert.ok(workspace, 'Expected seeded workspace "msbp-marketing"');
    workspaceId = workspace.id;
    originalStorageUsedBytes = workspace.storageUsedBytes;
    originalStorageQuotaBytes = workspace.storageQuotaBytes;

    const marketer = await withTenantRls(workspaceId, (tx) =>
      tx.workspaceUser.findFirst({
        where: { tenantId: workspaceId!, email: "marketer@msbp-smm.io" },
      })
    );
    assert.ok(marketer, 'Expected seeded marketer "marketer@msbp-smm.io"');

    const tempViewer = await withTenantRls(workspaceId, (tx) =>
      tx.workspaceUser.create({
        data: {
          tenantId: workspaceId!,
          email: `calendar-viewer-${suffix}@msbp-smm.io`,
          passwordHash: hashPassword("ViewerPass2026!"),
          firstName: "Calendar",
          lastName: "Viewer",
          roleName: "viewer",
          isActive: true,
        },
      })
    );
    tempViewerId = tempViewer.id;

    const marketerToken = signSessionToken({
      sub: marketer.id,
      email: marketer.email,
      name: `${marketer.firstName} ${marketer.lastName}`.trim(),
      role: "marketer",
      tenant_id: workspaceId,
      authorized_tenants: [workspaceId],
    });

    const viewerToken = signSessionToken({
      sub: tempViewer.id,
      email: tempViewer.email,
      name: "Calendar Viewer",
      role: "viewer",
      tenant_id: workspaceId,
      authorized_tenants: [workspaceId],
    });

    // -------------------------------------------------------------------------
    // Check 6: Campaigns CRUD + deterministic utmCampaign + RBAC
    // -------------------------------------------------------------------------
    const unauthCampRes = await listCampaigns(
      new NextRequest("http://localhost:3005/api/v1/campaigns")
    );
    assert.equal(unauthCampRes.status, 401);

    const viewerCampWriteRes = await createCampaign(
      new NextRequest("http://localhost:3005/api/v1/campaigns", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${viewerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: "Viewer Denied Campaign" }),
      })
    );
    assert.equal(viewerCampWriteRes.status, 403);

    const createCampRes = await createCampaign(
      new NextRequest("http://localhost:3005/api/v1/campaigns", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: `Q4 Reels Push ${suffix}`,
          goal: "lead_gen",
          description: "Testing deterministic UTM generation",
          targetPlatforms: ["youtube_shorts", "instagram_reels"],
        }),
      })
    );
    assert.equal(createCampRes.status, 201);
    const campBody = await createCampRes.json();
    createdCampaignIds.push(campBody.campaign.id);
    assert.equal(
      campBody.campaign.utmCampaign,
      `smm_q4_reels_push_${suffix}`
    );
    assert.ok(
      typeof campBody.attributionLink === "string" &&
        campBody.attributionLink.includes(`utm_campaign=smm_q4_reels_push_${suffix}`),
      "Expected attributionLink containing utm_campaign"
    );

    const viewerCampReadRes = await getCampaignById(
      new NextRequest(
        `http://localhost:3005/api/v1/campaigns/${campBody.campaign.id}`,
        { headers: { Authorization: `Bearer ${viewerToken}` } }
      ),
      { params: Promise.resolve({ id: campBody.campaign.id }) }
    );
    assert.equal(viewerCampReadRes.status, 200);

    const patchCampRes = await patchCampaign(
      new NextRequest(
        `http://localhost:3005/api/v1/campaigns/${campBody.campaign.id}`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${marketerToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ status: "paused" }),
        }
      ),
      { params: Promise.resolve({ id: campBody.campaign.id }) }
    );
    assert.equal(patchCampRes.status, 200);
    const patchedCamp = await patchCampRes.json();
    assert.equal(patchedCamp.campaign.status, "paused");

    // Malformed out-of-range cursor must safely fall back to 200 (never Invalid Date 500)
    const malformedCursor = "eyJpZCI6IngiLCJ0cyI6OWUxNX0";
    const badCursorCampRes = await listCampaigns(
      new NextRequest(
        `http://localhost:3005/api/v1/campaigns?cursor=${malformedCursor}`,
        { headers: { Authorization: `Bearer ${viewerToken}` } }
      )
    );
    assert.equal(
      badCursorCampRes.status,
      200,
      "Expected GET /api/v1/campaigns to return 200 on out-of-range cursor"
    );

    console.log(
      "  [PASS] Check 6/9: Campaigns API generates deterministic utmCampaign, attribution links, enforces RBAC, and guards malformed cursors"
    );

    // -------------------------------------------------------------------------
    // Check 7: Media presign, size cap, quota check & local_dev security
    // -------------------------------------------------------------------------
    delete process.env.R2_ACCOUNT_ID;
    delete process.env.R2_ACCESS_KEY_ID;
    delete process.env.R2_SECRET_ACCESS_KEY;
    delete process.env.R2_BUCKET_NAME;

    const devStatus = getMediaStorageStatus();
    assert.equal(devStatus.r2Configured, false);
    assert.equal(devStatus.activeUploadProvider, "local_dev");

    // Reject file > 100 MB with 400 ERR-4001
    const tooLargeRes = await presignMedia(
      new NextRequest("http://localhost:3005/api/v1/media/presign", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          fileName: "oversized.mp4",
          mimeType: "video/mp4",
          fileSizeBytes: MAX_VIDEO_FILE_SIZE_BYTES + 1,
        }),
      })
    );
    assert.equal(tooLargeRes.status, 400);
    const tooLargeBody = await tooLargeRes.json();
    assert.equal(tooLargeBody.code, "ERR-4001");

    // Enforce Workspace.storageQuotaBytes
    await prisma.workspace.update({
      where: { id: workspaceId },
      data: {
        storageUsedBytes: 1000,
        storageQuotaBytes: 1500,
      },
    });

    const quotaRes = await presignMedia(
      new NextRequest("http://localhost:3005/api/v1/media/presign", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          fileName: "quota-hit.mp4",
          mimeType: "video/mp4",
          fileSizeBytes: 1024,
        }),
      })
    );
    assert.equal(quotaRes.status, 413);
    const quotaBody = await quotaRes.json();
    assert.equal(quotaBody.code, "ERR-4130");

    // Restore workspace quota before testing valid local_dev upload
    await prisma.workspace.update({
      where: { id: workspaceId },
      data: {
        storageUsedBytes: originalStorageUsedBytes ?? 0,
        storageQuotaBytes: originalStorageQuotaBytes ?? 10737418240,
      },
    });

    const presignRes = await presignMedia(
      new NextRequest("http://localhost:3005/api/v1/media/presign", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          fileName: "demo-clip.mp4",
          mimeType: "video/mp4",
          fileSizeBytes: 2048,
        }),
      })
    );
    assert.equal(presignRes.status, 201);
    const presignBody = await presignRes.json();
    assert.equal(presignBody.provider, "local_dev");
    assert.ok(presignBody.storageKey.startsWith(`${workspaceId}__`));
    createdLocalKeys.push(presignBody.storageKey);

    // Upload bytes via local_dev PUT and read back via GET
    const dummyVideoBytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
    const putLocalRes = await putLocalMedia(
      new NextRequest(
        `http://localhost:3005/api/v1/media/local/${presignBody.storageKey}`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${marketerToken}`,
            "Content-Type": "video/mp4",
          },
          body: dummyVideoBytes,
        }
      ),
      { params: Promise.resolve({ key: presignBody.storageKey }) }
    );
    assert.equal(putLocalRes.status, 200);

    const getLocalRes = await getLocalMedia(
      new NextRequest(
        `http://localhost:3005/api/v1/media/local/${presignBody.storageKey}`,
        {
          headers: { Authorization: `Bearer ${viewerToken}` },
        }
      ),
      { params: Promise.resolve({ key: presignBody.storageKey }) }
    );
    assert.equal(getLocalRes.status, 200);
    const fetchedBuf = new Uint8Array(await getLocalRes.arrayBuffer());
    assert.equal(fetchedBuf.byteLength, dummyVideoBytes.byteLength);

    // Path traversal rejection on local_dev route
    const traversalRes = await getLocalMedia(
      new NextRequest("http://localhost:3005/api/v1/media/local/..%2F.env", {
        headers: { Authorization: `Bearer ${marketerToken}` },
      }),
      { params: Promise.resolve({ key: "../.env" }) }
    );
    assert.equal(traversalRes.status, 400);

    // Cross-tenant key rejection on local_dev route
    const foreignKeyRes = await getLocalMedia(
      new NextRequest(
        "http://localhost:3005/api/v1/media/local/other-tenant__clip.mp4",
        {
          headers: { Authorization: `Bearer ${marketerToken}` },
        }
      ),
      { params: Promise.resolve({ key: "other-tenant__clip.mp4" }) }
    );
    assert.equal(foreignKeyRes.status, 403);

    // Production fail-closed 404 on local_dev route
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    const prodStatus = getMediaStorageStatus();
    assert.equal(prodStatus.activeUploadProvider, "external_only");

    const prodLocalGetRes = await getLocalMedia(
      new NextRequest(
        `http://localhost:3005/api/v1/media/local/${presignBody.storageKey}`,
        {
          headers: { Authorization: `Bearer ${marketerToken}` },
        }
      ),
      { params: Promise.resolve({ key: presignBody.storageKey }) }
    );
    assert.equal(prodLocalGetRes.status, 404);
    (process.env as Record<string, string | undefined>).NODE_ENV = originalNodeEnv;

    // Verify Cloudflare R2 presigned PUT/GET URL generation when R2 env vars are configured
    process.env.R2_ACCOUNT_ID = "demoaccount123";
    process.env.R2_ACCESS_KEY_ID = "AKIA_DEMO_R2_KEY";
    process.env.R2_SECRET_ACCESS_KEY = "demo-r2-secret-access-key-value";
    process.env.R2_BUCKET_NAME = "msbp-smm-media";

    const r2Status = getMediaStorageStatus();
    assert.equal(r2Status.r2Configured, true);
    assert.equal(r2Status.activeUploadProvider, "cloudflare_r2");

    const r2Presign = await createPresignedUpload({
      tenantId: workspaceId,
      fileName: "r2-vertical-reel.mp4",
      mimeType: "video/mp4",
      fileSizeBytes: 4096,
    });
    assert.equal(r2Presign.provider, "cloudflare_r2");
    assert.ok(r2Presign.storageKey.startsWith(`${workspaceId}/`));
    assert.ok(
      r2Presign.uploadUrl.includes("demoaccount123.r2.cloudflarestorage.com")
    );
    assert.ok(r2Presign.uploadUrl.includes("X-Amz-Signature="));

    const r2DownloadUrl = await createPresignedDownloadUrl(
      r2Presign.storageKey,
      600
    );
    assert.ok(r2DownloadUrl.includes("X-Amz-Signature="));

    delete process.env.R2_ACCOUNT_ID;
    delete process.env.R2_ACCESS_KEY_ID;
    delete process.env.R2_SECRET_ACCESS_KEY;
    delete process.env.R2_BUCKET_NAME;

    console.log(
      "  [PASS] Check 7/9: Media presign enforces 100 MB cap & quota; R2 PUT/GET presigning works; local_dev blocks traversal, foreign tenant keys, and returns 404 in production"
    );

    // -------------------------------------------------------------------------
    // Check 8: Media attach (viewer page vs direct CDN vs uploaded) + ScheduledPost linking
    // -------------------------------------------------------------------------
    const scheduledForIso = new Date(
      Date.now() + 48 * 60 * 60 * 1000
    ).toISOString();
    const createPostRes = await createPost(
      new NextRequest("http://localhost:3005/api/v1/posts", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          campaignId: campBody.campaign.id,
          platform: "youtube_shorts",
          title: `Calendar verification short ${suffix}`,
          caption: "Testing end-to-end calendar scheduling and publish kit.",
          hashtags: ["#Shorts", "#smallbusiness", "#crmtips"],
          cta: "Link in pinned comment.",
          scheduledFor: scheduledForIso,
        }),
      })
    );
    assert.equal(createPostRes.status, 201);
    const createdPostBody = await createPostRes.json();
    const postId = createdPostBody.post.id as string;
    createdPostIds.push(postId);

    const schedEvent = await withTenantRls(workspaceId, (tx) =>
      tx.smmDomainEvent.findFirst({
        where: {
          tenantId: workspaceId!,
          eventType: "smm.post.scheduled.v1",
          payloadJson: { contains: postId },
        },
        orderBy: { createdAt: "desc" },
      })
    );
    assert.ok(schedEvent, "Expected smm.post.scheduled.v1 domain event");
    createdDomainEventIds.push(schedEvent.id);

    // Reject unsafe external URL on /api/v1/media/attach
    const badAttachRes = await attachMedia(
      new NextRequest("http://localhost:3005/api/v1/media/attach", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          storageProvider: "external_url",
          publicUrl: "http://169.254.169.254/latest/meta-data/",
          scheduledPostId: postId,
        }),
      })
    );
    assert.equal(badAttachRes.status, 400);
    const badAttachBody = await badAttachRes.json();
    assert.equal(badAttachBody.code, "ERR-4001");

    // Attach Google Drive viewer link with manualSpecConfirmed=true -> specCheckMode="manual_confirmed"
    const driveAttachRes = await attachMedia(
      new NextRequest("http://localhost:3005/api/v1/media/attach", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          storageProvider: "external_url",
          publicUrl: "https://drive.google.com/file/d/demo-clip-9x16/view",
          fileName: "drive-clip.mp4",
          manualSpecConfirmed: true,
          scheduledPostId: postId,
        }),
      })
    );
    assert.equal(driveAttachRes.status, 201);
    const driveAttachBody = await driveAttachRes.json();
    createdMediaAssetIds.push(driveAttachBody.mediaAsset.id);
    assert.equal(driveAttachBody.isViewerPage, true);
    assert.equal(driveAttachBody.mediaAsset.specCheckMode, "manual_confirmed");

    // Attach Google Drive viewer link without confirmation -> specCheckMode="unverified"
    const unverifiedDriveRes = await attachMedia(
      new NextRequest("http://localhost:3005/api/v1/media/attach", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          storageProvider: "external_url",
          publicUrl: "https://www.loom.com/share/demo-unverified",
          manualSpecConfirmed: false,
        }),
      })
    );
    assert.equal(unverifiedDriveRes.status, 201);
    const unverifiedDriveBody = await unverifiedDriveRes.json();
    createdMediaAssetIds.push(unverifiedDriveBody.mediaAsset.id);
    assert.equal(unverifiedDriveBody.mediaAsset.specCheckMode, "unverified");

    // Attach direct CDN .mp4 link -> isViewerPage=false, specCheckMode="automated"
    const directCdnRes = await attachMedia(
      new NextRequest("http://localhost:3005/api/v1/media/attach", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          storageProvider: "external_url",
          publicUrl: "https://cdn.example.com/clip.mp4",
          width: 1080,
          height: 1920,
          durationSec: 40,
          fileSizeBytes: 12_000_000,
        }),
      })
    );
    assert.equal(directCdnRes.status, 201);
    const directCdnBody = await directCdnRes.json();
    createdMediaAssetIds.push(directCdnBody.mediaAsset.id);
    assert.equal(directCdnBody.isViewerPage, false);
    assert.equal(directCdnBody.mediaAsset.specCheckMode, "automated");
    assert.equal(directCdnBody.mediaAsset.aspectRatio, "9:16");
    assert.equal(directCdnBody.specWarnings.length, 0);

    // Reject local_dev attach when file does not exist on disk (404 ERR-4040)
    const missingLocalRes = await attachMedia(
      new NextRequest("http://localhost:3005/api/v1/media/attach", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          storageProvider: "local_dev",
          storageKey: `${workspaceId}__missing-upload-${suffix}.mp4`,
          fileName: "missing.mp4",
          mimeType: "video/mp4",
          fileSizeBytes: 512,
        }),
      })
    );
    assert.equal(missingLocalRes.status, 404);
    const missingLocalBody = await missingLocalRes.json();
    assert.equal(missingLocalBody.code, "ERR-4040");

    // Attach local_dev uploaded asset -> charges actual fs.stat().size (not spoofed client fileSizeBytes)
    const beforeAttachWs = await prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { storageUsedBytes: true },
    });
    const localAttachRes = await attachMedia(
      new NextRequest("http://localhost:3005/api/v1/media/attach", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          storageProvider: "local_dev",
          storageKey: presignBody.storageKey,
          fileName: "demo-clip.mp4",
          mimeType: "video/mp4",
          fileSizeBytes: 2048,
          width: 1080,
          height: 1920,
          durationSec: 42,
          scheduledPostId: postId,
        }),
      })
    );
    assert.equal(localAttachRes.status, 201);
    const localAttachBody = await localAttachRes.json();
    createdMediaAssetIds.push(localAttachBody.mediaAsset.id);
    assert.equal(localAttachBody.mediaAsset.specCheckMode, "automated");
    assert.equal(
      localAttachBody.mediaAsset.fileSizeBytes,
      dummyVideoBytes.byteLength
    );

    const afterAttachWs = await prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { storageUsedBytes: true },
    });
    assert.equal(
      afterAttachWs.storageUsedBytes,
      beforeAttachWs.storageUsedBytes + dummyVideoBytes.byteLength
    );

    // Cloudflare R2 attach: require positive fileSizeBytes, reject/ignore spoofed publicUrl, resolve fresh presigned GET on reads
    process.env.R2_ACCOUNT_ID = "demoaccount123";
    process.env.R2_ACCESS_KEY_ID = "AKIA_DEMO_R2_KEY";
    process.env.R2_SECRET_ACCESS_KEY = "demo-r2-secret-access-key-value";
    process.env.R2_BUCKET_NAME = "msbp-smm-media";
    delete process.env.R2_PUBLIC_BASE_URL;

    const r2MissingSizeRes = await attachMedia(
      new NextRequest("http://localhost:3005/api/v1/media/attach", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          storageProvider: "cloudflare_r2",
          storageKey: r2Presign.storageKey,
          fileName: "r2-vertical-reel.mp4",
          mimeType: "video/mp4",
        }),
      })
    );
    assert.equal(r2MissingSizeRes.status, 400);
    const r2MissingSizeBody = await r2MissingSizeRes.json();
    assert.equal(r2MissingSizeBody.code, "ERR-4001");

    const beforeR2AttachWs = await prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { storageUsedBytes: true },
    });
    const r2AttachRes = await attachMedia(
      new NextRequest("http://localhost:3005/api/v1/media/attach", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          storageProvider: "cloudflare_r2",
          storageKey: r2Presign.storageKey,
          publicUrl: "https://evil.example.com/spoofed.mp4",
          fileName: "r2-vertical-reel.mp4",
          mimeType: "video/mp4",
          fileSizeBytes: 4096,
          width: 1080,
          height: 1920,
          durationSec: 30,
        }),
      })
    );
    assert.equal(r2AttachRes.status, 201);
    const r2AttachBody = await r2AttachRes.json();
    createdMediaAssetIds.push(r2AttachBody.mediaAsset.id);
    assert.ok(
      !r2AttachBody.mediaAsset.publicUrl.includes("evil.example.com"),
      "Expected spoofed client publicUrl to be ignored/rejected for cloudflare_r2"
    );
    assert.ok(
      r2AttachBody.mediaAsset.publicUrl.includes(
        "demoaccount123.r2.cloudflarestorage.com"
      ) && r2AttachBody.mediaAsset.publicUrl.includes("X-Amz-Signature="),
      "Expected fresh presigned GET URL in POST /api/v1/media/attach response for private R2 bucket"
    );

    const afterR2AttachWs = await prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { storageUsedBytes: true },
    });
    assert.equal(
      afterR2AttachWs.storageUsedBytes,
      beforeR2AttachWs.storageUsedBytes + 4096
    );

    // Verify DB stores canonical private sentinel (not stale presigned URL and not spoofed URL)
    const persistedR2Asset = await withTenantRls(workspaceId, (tx) =>
      tx.mediaAsset.findUniqueOrThrow({
        where: { id: r2AttachBody.mediaAsset.id },
      })
    );
    assert.equal(
      persistedR2Asset.publicUrl,
      `r2://${r2Presign.storageKey}`
    );

    // Verify GET /api/v1/media/attach resolves fresh presigned GET URL & guards malformed cursor
    const listMediaRes = await listMediaAssets(
      new NextRequest(
        `http://localhost:3005/api/v1/media/attach?cursor=${malformedCursor}&storageProvider=cloudflare_r2`,
        { headers: { Authorization: `Bearer ${viewerToken}` } }
      )
    );
    assert.equal(listMediaRes.status, 200);
    const listMediaBody = await listMediaRes.json();
    const listedR2 = listMediaBody.mediaAssets.find(
      (a: { id: string }) => a.id === r2AttachBody.mediaAsset.id
    );
    assert.ok(listedR2, "Expected R2 asset in GET /api/v1/media/attach");
    assert.ok(
      listedR2.publicUrl.includes("demoaccount123.r2.cloudflarestorage.com") &&
        listedR2.publicUrl.includes("X-Amz-Signature=") &&
        !listedR2.publicUrl.startsWith("r2://"),
      "Expected GET /api/v1/media/attach to resolve fresh presigned GET URL for private R2 asset"
    );

    // Link R2 asset temporarily to post and verify GET /api/v1/posts and GET /api/v1/posts/[id] resolve fresh presigned GET URL
    const linkR2PostRes = await patchPost(
      new NextRequest(`http://localhost:3005/api/v1/posts/${postId}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ mediaAssetId: r2AttachBody.mediaAsset.id }),
      }),
      { params: Promise.resolve({ id: postId }) }
    );
    assert.equal(linkR2PostRes.status, 200);

    const listPostsR2Res = await listPosts(
      new NextRequest(
        `http://localhost:3005/api/v1/posts?campaignId=${campBody.campaign.id}&cursor=${malformedCursor}`,
        { headers: { Authorization: `Bearer ${viewerToken}` } }
      )
    );
    assert.equal(listPostsR2Res.status, 200);
    const listPostsR2Body = await listPostsR2Res.json();
    const r2LinkedPost = listPostsR2Body.posts.find(
      (p: { id: string }) => p.id === postId
    );
    assert.ok(r2LinkedPost?.mediaAsset);
    assert.ok(
      r2LinkedPost.mediaAsset.publicUrl.includes("X-Amz-Signature=") &&
        !r2LinkedPost.mediaAsset.publicUrl.startsWith("r2://"),
      "Expected GET /api/v1/posts to resolve fresh presigned GET URL for private R2 asset"
    );

    const getPostR2Res = await getPostById(
      new NextRequest(`http://localhost:3005/api/v1/posts/${postId}`, {
        headers: { Authorization: `Bearer ${viewerToken}` },
      }),
      { params: Promise.resolve({ id: postId }) }
    );
    assert.equal(getPostR2Res.status, 200);
    const getPostR2Body = await getPostR2Res.json();
    assert.ok(
      getPostR2Body.post.mediaAsset.publicUrl.includes("X-Amz-Signature=") &&
        !getPostR2Body.post.mediaAsset.publicUrl.startsWith("r2://"),
      "Expected GET /api/v1/posts/[id] to resolve fresh presigned GET URL for private R2 asset"
    );

    // When R2_PUBLIC_BASE_URL is configured, reads derive URL from R2_PUBLIC_BASE_URL + storageKey
    process.env.R2_PUBLIC_BASE_URL = "https://media.msbp-test.example";
    const listMediaPublicBaseRes = await listMediaAssets(
      new NextRequest(
        "http://localhost:3005/api/v1/media/attach?storageProvider=cloudflare_r2",
        { headers: { Authorization: `Bearer ${viewerToken}` } }
      )
    );
    assert.equal(listMediaPublicBaseRes.status, 200);
    const listMediaPublicBaseBody = await listMediaPublicBaseRes.json();
    const listedPublicR2 = listMediaPublicBaseBody.mediaAssets.find(
      (a: { id: string }) => a.id === r2AttachBody.mediaAsset.id
    );
    assert.equal(
      listedPublicR2?.publicUrl,
      `https://media.msbp-test.example/${r2Presign.storageKey}`
    );

    delete process.env.R2_ACCOUNT_ID;
    delete process.env.R2_ACCESS_KEY_ID;
    delete process.env.R2_SECRET_ACCESS_KEY;
    delete process.env.R2_BUCKET_NAME;
    delete process.env.R2_PUBLIC_BASE_URL;

    // Re-link local_dev mediaAsset to post for Check 9 assertions
    const relinkLocalRes = await patchPost(
      new NextRequest(`http://localhost:3005/api/v1/posts/${postId}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ mediaAssetId: localAttachBody.mediaAsset.id }),
      }),
      { params: Promise.resolve({ id: postId }) }
    );
    assert.equal(relinkLocalRes.status, 200);

    console.log(
      "  [PASS] Check 8/9: /api/v1/media/attach verifies local_dev stat/quota, enforces R2 size & server-derived URLs, and resolves fresh presigned GET URLs on read"
    );

    // -------------------------------------------------------------------------
    // Check 9: Posts GET/PATCH/publish + YouTube ID extraction + smm.post.published.v1
    // -------------------------------------------------------------------------
    const listPostsRes = await listPosts(
      new NextRequest(
        `http://localhost:3005/api/v1/posts?campaignId=${campBody.campaign.id}`,
        { headers: { Authorization: `Bearer ${viewerToken}` } }
      )
    );
    assert.equal(listPostsRes.status, 200);
    const listPostsBody = await listPostsRes.json();
    assert.ok(
      listPostsBody.posts.some((p: { id: string }) => p.id === postId),
      "Expected created post in GET /api/v1/posts"
    );

    const getPostRes = await getPostById(
      new NextRequest(`http://localhost:3005/api/v1/posts/${postId}`, {
        headers: { Authorization: `Bearer ${viewerToken}` },
      }),
      { params: Promise.resolve({ id: postId }) }
    );
    assert.equal(getPostRes.status, 200);
    const getPostBody = await getPostRes.json();
    assert.equal(getPostBody.post.mediaAssetId, localAttachBody.mediaAsset.id);

    const patchPostRes = await patchPost(
      new NextRequest(`http://localhost:3005/api/v1/posts/${postId}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ status: "ready" }),
      }),
      { params: Promise.resolve({ id: postId }) }
    );
    assert.equal(patchPostRes.status, 200);

    // Viewer denied publish
    const viewerPubRes = await publishPost(
      new NextRequest(`http://localhost:3005/api/v1/posts/${postId}/publish`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${viewerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          externalPostUrl: "https://youtube.com/shorts/dQw4w9WgXcQ",
        }),
      }),
      { params: Promise.resolve({ id: postId }) }
    );
    assert.equal(viewerPubRes.status, 403);

    // Reject unsafe externalPostUrl
    const badPubRes = await publishPost(
      new NextRequest(`http://localhost:3005/api/v1/posts/${postId}/publish`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          externalPostUrl: "javascript:alert(1)",
        }),
      }),
      { params: Promise.resolve({ id: postId }) }
    );
    assert.equal(badPubRes.status, 400);
    const badPubBody = await badPubRes.json();
    assert.equal(badPubBody.code, "ERR-4001");

    // Valid publish extracts YouTube ID, sets status="published", sets publishedAt, emits smm.post.published.v1
    const pubRes = await publishPost(
      new NextRequest(`http://localhost:3005/api/v1/posts/${postId}/publish`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          externalPostUrl: "https://youtube.com/shorts/dQw4w9WgXcQ",
        }),
      }),
      { params: Promise.resolve({ id: postId }) }
    );
    assert.equal(pubRes.status, 200);
    const pubBody = await pubRes.json();
    assert.equal(pubBody.post.status, "published");
    assert.equal(pubBody.post.externalPostId, "dQw4w9WgXcQ");
    assert.ok(pubBody.post.publishedAt);

    const pubEvent = await withTenantRls(workspaceId, (tx) =>
      tx.smmDomainEvent.findFirst({
        where: {
          tenantId: workspaceId!,
          eventType: "smm.post.published.v1",
          payloadJson: { contains: postId },
        },
        orderBy: { createdAt: "desc" },
      })
    );
    assert.ok(pubEvent, "Expected smm.post.published.v1 domain event");
    createdDomainEventIds.push(pubEvent.id);

    // Delete post & campaign via API routes
    const delPostRes = await deletePost(
      new NextRequest(`http://localhost:3005/api/v1/posts/${postId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${marketerToken}` },
      }),
      { params: Promise.resolve({ id: postId }) }
    );
    assert.equal(delPostRes.status, 200);

    const delCampRes = await deleteCampaign(
      new NextRequest(
        `http://localhost:3005/api/v1/campaigns/${campBody.campaign.id}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${marketerToken}` },
        }
      ),
      { params: Promise.resolve({ id: campBody.campaign.id }) }
    );
    assert.equal(delCampRes.status, 200);

    console.log(
      "  [PASS] Check 9/9: Posts publish kit validates externalPostUrl, extracts YouTube ID, sets published status, and emits smm.post.published.v1"
    );

    console.log("\nCalendar & Media Storage verification passed (9/9 checks).");
  } finally {
    (process.env as Record<string, string | undefined>).NODE_ENV = originalNodeEnv;
    if (originalR2AccountId === undefined) delete process.env.R2_ACCOUNT_ID;
    else process.env.R2_ACCOUNT_ID = originalR2AccountId;
    if (originalR2AccessKey === undefined) delete process.env.R2_ACCESS_KEY_ID;
    else process.env.R2_ACCESS_KEY_ID = originalR2AccessKey;
    if (originalR2SecretKey === undefined) delete process.env.R2_SECRET_ACCESS_KEY;
    else process.env.R2_SECRET_ACCESS_KEY = originalR2SecretKey;
    if (originalR2Bucket === undefined) delete process.env.R2_BUCKET_NAME;
    else process.env.R2_BUCKET_NAME = originalR2Bucket;
    if (originalR2PublicBaseUrl === undefined) delete process.env.R2_PUBLIC_BASE_URL;
    else process.env.R2_PUBLIC_BASE_URL = originalR2PublicBaseUrl;

    const localDir = getLocalMediaDirectory();
    for (const key of createdLocalKeys) {
      await fs.unlink(path.join(localDir, key)).catch(() => {});
    }

    if (workspaceId) {
      await withTenantRls(workspaceId, async (tx) => {
        if (createdPostIds.length > 0) {
          await tx.scheduledPost.deleteMany({
            where: { tenantId: workspaceId!, id: { in: createdPostIds } },
          });
        }
        if (createdMediaAssetIds.length > 0) {
          await tx.mediaAsset.deleteMany({
            where: { tenantId: workspaceId!, id: { in: createdMediaAssetIds } },
          });
        }
        if (createdCampaignIds.length > 0) {
          await tx.campaign.deleteMany({
            where: { tenantId: workspaceId!, id: { in: createdCampaignIds } },
          });
        }
        if (createdDomainEventIds.length > 0) {
          await tx.smmDomainEvent.deleteMany({
            where: { tenantId: workspaceId!, id: { in: createdDomainEventIds } },
          });
        }
        if (tempViewerId) {
          await tx.workspaceUser.deleteMany({
            where: { tenantId: workspaceId!, id: tempViewerId },
          });
        }
      });

      if (
        originalStorageUsedBytes !== null &&
        originalStorageQuotaBytes !== null
      ) {
        await prisma.workspace.update({
          where: { id: workspaceId },
          data: {
            storageUsedBytes: originalStorageUsedBytes,
            storageQuotaBytes: originalStorageQuotaBytes,
          },
        });
      }
    }

    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("Calendar & Media verification failed:", err);
  process.exit(1);
});
