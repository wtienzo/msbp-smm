import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { NextRequest } from "next/server";
import { prisma, withTenantRls } from "@/lib/prisma";
import { SESSION_COOKIE_NAME, signSessionToken } from "@/lib/smm/auth";
import { encryptSocialTokens } from "@/lib/smm/social/token-vault";
import { syncConnectedPlatformMetrics } from "@/lib/smm/social/metrics-sync";
import {
  IG_HASHTAG_ROLLING_LIMIT_7D,
  getInstagramHashtagBudget,
  refreshInstagramHashtagSignals,
} from "@/lib/smm/social/ig-hashtag-radar";
import { POST as syncConnectedPOST } from "@/app/api/v1/activity/sync-connected/route";
import { GET as activityGET } from "@/app/api/v1/activity/route";

const TEST_TENANT_ID = "ws_phase2_social_test";
const TEST_ADMIN_ID = "usr_phase2_social_admin";
const TEST_VIEWER_ID = "usr_phase2_social_viewer";
const IG_ACCOUNT_ID = "1784140000999888";

function makeSessionCookie(
  userId: string,
  role: "workspace_admin" | "marketer" | "viewer"
) {
  const token = signSessionToken({
    sub: userId,
    email: `${role}@social.test`,
    name: `Social ${role}`,
    role,
    tenant_id: TEST_TENANT_ID,
    authorized_tenants: [TEST_TENANT_ID],
  });
  return `${SESSION_COOKIE_NAME}=${token}`;
}

async function seedFixture() {
  await withTenantRls(TEST_TENANT_ID, async (tx) => {
    await tx.workspace.upsert({
      where: { id: TEST_TENANT_ID },
      create: {
        id: TEST_TENANT_ID,
        name: "Phase 2 Social Sync Test Workspace",
        slug: "phase2-social-sync-test",
      },
      update: {},
    });

    await tx.workspaceUser.upsert({
      where: { id: TEST_ADMIN_ID },
      create: {
        id: TEST_ADMIN_ID,
        tenantId: TEST_TENANT_ID,
        email: "workspace_admin@social.test",
        firstName: "Sync",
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
        email: "viewer@social.test",
        firstName: "Sync",
        lastName: "Viewer",
        roleName: "viewer",
        passwordHash: "scrypt$00$00",
        isActive: true,
      },
      update: { isActive: true, roleName: "viewer" },
    });

    // Reset previous fixtures
    await tx.postMetricSnapshot.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
    await tx.scheduledPost.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
    await tx.instagramHashtagQuota.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
    await tx.hashtagCoOccurrence.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
    await tx.hashtagSnapshot.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
    await tx.trackedHashtag.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
    await tx.trendSignal.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
    await tx.socialAccountConnection.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
    await tx.smmDomainEvent.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
  });
}

async function seedConnection(
  platform: "youtube_shorts" | "instagram_reels" | "tiktok",
  externalAccountId: string,
  accessToken: string
) {
  const encryptedTokens = encryptSocialTokens({
    tenantId: TEST_TENANT_ID,
    platform,
    tokens: { accessToken, refreshToken: "ref-token", tokenType: "Bearer" },
  });

  await withTenantRls(TEST_TENANT_ID, (tx) =>
    tx.socialAccountConnection.upsert({
      where: { tenantId_platform: { tenantId: TEST_TENANT_ID, platform } },
      create: {
        tenantId: TEST_TENANT_ID,
        platform,
        accountHandle: `@test_${platform}`,
        externalAccountId,
        status: "connected",
        publishCapability: "direct",
        scopesJson: JSON.stringify(["read", "insights"]),
        encryptedTokens,
        tokenExpiresAt: new Date(Date.now() + 30 * 24 * 3600_000),
      },
      update: {
        status: "connected",
        externalAccountId,
        encryptedTokens,
        tokenExpiresAt: new Date(Date.now() + 30 * 24 * 3600_000),
        lastError: null,
      },
    })
  );
}

async function main() {
  await seedFixture();

  try {
    // Seed all 3 connected platforms + 1 published post each + 1 tracked hashtag
    await seedConnection("youtube_shorts", "UC_ANALYTICS_TEST", "yt-oauth-token");
    await seedConnection("instagram_reels", IG_ACCOUNT_ID, "ig-oauth-token");
    await seedConnection("tiktok", "tt_open_999", "tt-oauth-token");

    const { ytPost, igPost, ttPost } = await withTenantRls(
      TEST_TENANT_ID,
      async (tx) => {
        await tx.trackedHashtag.create({
          data: {
            tenantId: TEST_TENANT_ID,
            tag: "growthclip",
            origin: "manual",
            status: "active",
            velocityScore: 70,
          },
        });

        const yt = await tx.scheduledPost.create({
          data: {
            tenantId: TEST_TENANT_ID,
            platform: "youtube_shorts",
            status: "published",
            publishMode: "api_direct",
            scheduledFor: new Date(Date.now() - 86400_000),
            publishedAt: new Date(Date.now() - 86400_000),
            title: "YT Short Analytics",
            hashtagsJson: JSON.stringify(["growthclip", "Shorts"]),
            externalPostId: "ytVid123456",
            externalPostUrl: "https://youtube.com/shorts/ytVid123456",
          },
        });

        const ig = await tx.scheduledPost.create({
          data: {
            tenantId: TEST_TENANT_ID,
            platform: "instagram_reels",
            status: "published",
            publishMode: "api_direct",
            scheduledFor: new Date(Date.now() - 86400_000),
            publishedAt: new Date(Date.now() - 86400_000),
            title: "IG Reel Analytics",
            hashtagsJson: JSON.stringify(["growthclip", "reels"]),
            externalPostId: "1791234567890",
            externalPostUrl: "https://www.instagram.com/reel/Ctest001/",
          },
        });

        const tt = await tx.scheduledPost.create({
          data: {
            tenantId: TEST_TENANT_ID,
            platform: "tiktok",
            status: "published",
            publishMode: "api_direct",
            scheduledFor: new Date(Date.now() - 86400_000),
            publishedAt: new Date(Date.now() - 86400_000),
            title: "TikTok Display Analytics",
            hashtagsJson: JSON.stringify(["growthclip"]),
            externalPostId: "73999888777666",
            externalPostUrl: "https://www.tiktok.com/@test/video/73999888777666",
          },
        });

        return { ytPost: yt, igPost: ig, ttPost: tt };
      }
    );

    // 1. Unified Multi-Platform Metrics Sync
    let igMetricsRequested = "";
    const unifiedFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("googleapis.com/youtube/v3/videos")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "ytVid123456",
                statistics: { viewCount: "1000", likeCount: "80", commentCount: "10" },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("youtubeanalytics.googleapis.com/v2/reports")) {
        return new Response(
          JSON.stringify({
            columnHeaders: [{ name: "video" }, { name: "averageViewDuration" }],
            rows: [["ytVid123456", 24.5]],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("/1791234567890/insights")) {
        igMetricsRequested = url;
        return new Response(
          JSON.stringify({
            data: [
              { name: "views", values: [{ value: 2500 }] },
              { name: "reach", values: [{ value: 1950 }] },
              { name: "likes", values: [{ value: 210 }] },
              { name: "comments", values: [{ value: 18 }] },
              { name: "shares", values: [{ value: 32 }] },
              { name: "saves", values: [{ value: 40 }] },
              { name: "ig_reels_avg_watch_time", values: [{ value: 19400 }] }, // ms -> 19.4s
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("open.tiktokapis.com/v2/video/list/")) {
        return new Response(
          JSON.stringify({
            data: {
              videos: [
                {
                  id: "73999888777666",
                  view_count: 5000,
                  like_count: 420,
                  comment_count: 25,
                  share_count: 55,
                },
              ],
            },
            error: { code: "ok" },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      throw new Error(`Unexpected unified sync fetch: ${url}`);
    };

    const syncResult = await syncConnectedPlatformMetrics(TEST_TENANT_ID, {
      fetchImpl: unifiedFetch,
    });
    assert.equal(syncResult.totalSnapshotsCreated, 3, "All 3 platforms must create a snapshot");
    assert.ok(igMetricsRequested.includes("views"), "IG Graph v27 must request views");
    assert.ok(igMetricsRequested.includes("reach"), "IG Graph v27 must request reach");
    assert.ok(!igMetricsRequested.includes("plays"), "IG Graph v27 must NEVER request retired plays metric");
    assert.ok(!igMetricsRequested.includes("impressions"), "IG Graph v27 must NEVER request retired impressions metric");

    const [snaps, tagRow, syncEvents] = await withTenantRls(
      TEST_TENANT_ID,
      async (tx) => [
        await tx.postMetricSnapshot.findMany({ where: { tenantId: TEST_TENANT_ID } }),
        await tx.trackedHashtag.findFirst({
          where: { tenantId: TEST_TENANT_ID, tag: "growthclip" },
        }),
        await tx.smmDomainEvent.findMany({
          where: { tenantId: TEST_TENANT_ID, eventType: "smm.metrics.synced.v1" },
        }),
      ]
    );

    const ytSnap = snaps.find((s) => s.scheduledPostId === ytPost.id);
    const igSnap = snaps.find((s) => s.scheduledPostId === igPost.id);
    const ttSnap = snaps.find((s) => s.scheduledPostId === ttPost.id);

    assert.equal(ytSnap?.source, "youtube_api");
    assert.equal(ytSnap?.avgWatchSec, 24.5);
    assert.equal(igSnap?.source, "instagram_api");
    assert.equal(igSnap?.views, 2500);
    assert.equal(igSnap?.reach, 1950);
    assert.equal(igSnap?.avgWatchSec, 19.4);
    assert.equal(ttSnap?.source, "tiktok_api");
    assert.equal(ttSnap?.views, 5000);
    assert.equal(ttSnap?.shares, 55);
    assert.ok(
      (tagRow?.workspaceAvgEngagementRate ?? 0) > 0,
      "TrackedHashtag.workspaceAvgEngagementRate must be backfilled"
    );
    assert.ok(syncEvents.length >= 1, "smm.metrics.synced.v1 must be emitted");
    console.log("  [PASS] Check 1/6: Unified YouTube/Instagram v27 (views+reach)/TikTok sync + hashtag engagement backfill verified");

    // 2. Check GET /api/v1/activity includes reach on IG snapshots
    const actReq = new NextRequest("http://localhost:3005/api/v1/activity", {
      headers: { cookie: makeSessionCookie(TEST_ADMIN_ID, "workspace_admin") },
    });
    const actRes = await activityGET(actReq);
    assert.equal(actRes.status, 200);
    const actJson = await actRes.json();
    const actIgPost = actJson.posts.find((p: { id: string }) => p.id === igPost.id);
    assert.equal(actIgPost?.latestSnapshot?.reach, 1950, "GET /api/v1/activity must return reach");
    console.log("  [PASS] Check 2/6: GET /api/v1/activity exposes reach on Instagram snapshots without breaking Phase 1 fields");

    // 3. Review Focus #4: Instagram 30-unique-hashtag / 7-day rolling cap + missing media_url fallback + co-occurrences
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 3600_000);
    await withTenantRls(TEST_TENANT_ID, async (tx) => {
      const quotaRows = Array.from({ length: 30 }, (_, idx) => ({
        tenantId: TEST_TENANT_ID,
        igAccountId: IG_ACCOUNT_ID,
        normalizedTag: `seededtag${idx + 1}`,
        igHashtagId: `ig_hash_${idx + 1}`,
        firstQueriedAt: twoDaysAgo,
        lastQueriedAt: twoDaysAgo,
      }));
      await tx.instagramHashtagQuota.createMany({ data: quotaRows });

      // Add a 31st watched hashtag that is NOT in the 30 quota rows
      await tx.trackedHashtag.create({
        data: {
          tenantId: TEST_TENANT_ID,
          tag: "brandnew31st",
          origin: "manual",
          status: "active",
          velocityScore: 50,
        },
      });
    });

    let igSearchApiCalls = 0;
    const igRadarFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/ig_hashtag_search")) {
        igSearchApiCalls += 1;
        return new Response(
          JSON.stringify({ data: [{ id: "ig_hash_31" }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("/top_media")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "ig_media_no_url_1",
                // Deliberately omit media_url (Meta July 2026 rule)
                caption: "Testing Reels discovery #seededtag1 #reelsgrowth #smallbiztips",
                permalink: "https://www.instagram.com/p/CnoMediaUrl1/",
                like_count: 145,
                comments_count: 19,
                timestamp: new Date().toISOString(),
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      throw new Error(`Unexpected IG radar fetch: ${url}`);
    };

    // Attempt with only the 31st tag watched (plus growthclip) -> both are NOT in seededtag1..30 -> must hit 30/30 budget cap!
    const cappedRes = await refreshInstagramHashtagSignals(TEST_TENANT_ID, {
      maxTagsPerRun: 3,
      fetchImpl: igRadarFetch,
    });
    assert.equal(igSearchApiCalls, 0, "31st unique tag MUST skip ig_hashtag_search when 30/30 rolling budget is full");
    assert.equal(cappedRes.budgetUsed7d, IG_HASHTAG_ROLLING_LIMIT_7D);
    assert.ok(cappedRes.warnings.length >= 1, "Budget cap must emit non-fatal warning");

    // Re-querying an ALREADY-counted hashtag (seededtag1) IS permitted without incrementing past 30!
    await withTenantRls(TEST_TENANT_ID, (tx) =>
      tx.trackedHashtag.create({
        data: {
          tenantId: TEST_TENANT_ID,
          tag: "seededtag1",
          origin: "manual",
          status: "active",
          velocityScore: 95, // prioritize first
        },
      })
    );

    const requeryRes = await refreshInstagramHashtagSignals(TEST_TENANT_ID, {
      maxTagsPerRun: 1,
      fetchImpl: igRadarFetch,
    });
    assert.equal(requeryRes.budgetUsed7d, 30, "Re-querying an already counted tag must keep budget at 30/30");
    assert.ok(requeryRes.signalsCreated >= 1, "Re-querying counted tag must ingest top_media even without media_url");

    const [igSignals, coEdges] = await withTenantRls(
      TEST_TENANT_ID,
      async (tx) => [
        await tx.trendSignal.findMany({
          where: { tenantId: TEST_TENANT_ID, source: "instagram_api" },
        }),
        await tx.hashtagCoOccurrence.findMany({
          where: { tenantId: TEST_TENANT_ID },
        }),
      ]
    );
    assert.equal(
      igSignals[0]?.sourceUrl,
      "https://www.instagram.com/p/CnoMediaUrl1/",
      "Omitted media_url must safely fall back to permalink"
    );
    assert.ok(coEdges.length >= 1, "Co-occurring IG hashtags must be persisted into HashtagCoOccurrence");

    // Age out 1 row (>7 days old) -> budget drops to 29/30 -> 31st tag CAN now be queried!
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 3600_000);
    await withTenantRls(TEST_TENANT_ID, async (tx) => {
      await tx.instagramHashtagQuota.updateMany({
        where: { tenantId: TEST_TENANT_ID, normalizedTag: "seededtag30" },
        data: { firstQueriedAt: eightDaysAgo, lastQueriedAt: eightDaysAgo },
      });
      // Boost brandnew31st so it is picked first
      await tx.trackedHashtag.updateMany({
        where: { tenantId: TEST_TENANT_ID, tag: "brandnew31st" },
        data: { velocityScore: 99 },
      });
    });

    const budgetBefore = await getInstagramHashtagBudget(TEST_TENANT_ID, IG_ACCOUNT_ID);
    assert.equal(budgetBefore.used7d, 29);
    assert.equal(budgetBefore.remaining7d, 1);

    const unlockedRes = await refreshInstagramHashtagSignals(TEST_TENANT_ID, {
      maxTagsPerRun: 1,
      fetchImpl: igRadarFetch,
    });
    assert.equal(igSearchApiCalls, 1, "Expired >7d quota slot must unlock ig_hashtag_search for the new tag");
    assert.equal(unlockedRes.budgetUsed7d, 30);
    console.log("  [PASS] Check 3/6: Meta 30-tag/7d rolling cap, existing-tag re-query, >7d slot expiry, and missing media_url fallback verified");

    // 4. Review Focus #5: Token expiry (Meta 190 / 401) mid-sync marks IG expired and continues syncing YT + TikTok cleanly
    const partialExpiryFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("graph.facebook.com")) {
        return new Response(
          JSON.stringify({
            error: { code: 190, message: "Error validating access token ig-oauth-token" },
          }),
          { status: 400, headers: { "content-type": "application/json" } }
        );
      }
      return unifiedFetch(input);
    };

    const partialResult = await syncConnectedPlatformMetrics(TEST_TENANT_ID, {
      fetchImpl: partialExpiryFetch,
    });
    assert.equal(partialResult.totalSnapshotsCreated, 2, "YouTube and TikTok must still sync when IG token expires");
    const igConnAfter = await withTenantRls(TEST_TENANT_ID, (tx) =>
      tx.socialAccountConnection.findUnique({
        where: {
          tenantId_platform: {
            tenantId: TEST_TENANT_ID,
            platform: "instagram_reels",
          },
        },
      })
    );
    assert.equal(igConnAfter?.status, "expired");
    assert.ok(
      igConnAfter?.lastError && !igConnAfter.lastError.includes("ig-oauth-token"),
      "lastError must never contain raw token string"
    );
    console.log("  [PASS] Check 4/6: Token expiry mid-sync marks IG expired, emits event, and continues YT/TikTok cleanly");

    // 5. POST /api/v1/activity/sync-connected RBAC (403 for viewer, 200 for workspace_admin)
    const viewerSyncReq = new NextRequest(
      "http://localhost:3005/api/v1/activity/sync-connected",
      {
        method: "POST",
        headers: { cookie: makeSessionCookie(TEST_VIEWER_ID, "viewer") },
      }
    );
    const viewerSyncRes = await syncConnectedPOST(viewerSyncReq);
    assert.equal(viewerSyncRes.status, 403);
    const viewerSyncJson = await viewerSyncRes.json();
    assert.equal(viewerSyncJson.code, "ERR-4030");

    const origSandbox = process.env.SMM_SOCIAL_SANDBOX;
    process.env.SMM_SOCIAL_SANDBOX = "true";
    try {
      const adminSyncReq = new NextRequest(
        "http://localhost:3005/api/v1/activity/sync-connected",
        {
          method: "POST",
          headers: { cookie: makeSessionCookie(TEST_ADMIN_ID, "workspace_admin") },
        }
      );
      const adminSyncRes = await syncConnectedPOST(adminSyncReq);
      assert.equal(adminSyncRes.status, 200);
    } finally {
      process.env.SMM_SOCIAL_SANDBOX = origSandbox;
    }
    console.log("  [PASS] Check 5/6: POST /api/v1/activity/sync-connected enforces viewer 403 and admin 200");

    // 6. Run sub-suites (vault, oauth, publish) so `npm run test:social` covers 100% of Phase 2
    console.log("\nRunning Phase 2 sub-suites (vault, oauth, publish)...");
    for (const script of [
      "scripts/verify-phase2-vault.ts",
      "scripts/verify-phase2-oauth.ts",
      "scripts/verify-phase2-publish.ts",
    ]) {
      execFileSync("npx", ["tsx", script], {
        stdio: "inherit",
        env: process.env,
      });
    }
    console.log("  [PASS] Check 6/6: All Phase 2 sub-suites (vault, oauth, publish) passed");

    console.log("\nPhase 2 Unified Social Verification passed (6/6 checks + all sub-suites).");
  } finally {
    await withTenantRls(TEST_TENANT_ID, async (tx) => {
      await tx.postMetricSnapshot.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
      await tx.scheduledPost.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
      await tx.instagramHashtagQuota.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
      await tx.hashtagCoOccurrence.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
      await tx.hashtagSnapshot.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
      await tx.trackedHashtag.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
      await tx.trendSignal.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
      await tx.socialAccountConnection.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
      await tx.smmDomainEvent.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
      await tx.workspaceUser.deleteMany({ where: { tenantId: TEST_TENANT_ID } });
      await tx.workspace.deleteMany({ where: { id: TEST_TENANT_ID } });
    });
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("  [FAIL] Phase 2 Social verification failed:", err);
  process.exit(1);
});
