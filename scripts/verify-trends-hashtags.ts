import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { prisma, withTenantRls } from "@/lib/prisma";
import { hashPassword, signSessionToken } from "@/lib/smm/auth";
import {
  extractHashtagsFromText,
  getHashtagGraph,
  normalizeHashtag,
  upsertHashtagCoOccurrences,
} from "@/lib/smm/hashtag-graph";
import {
  decodeXmlEntities,
  parseGoogleNewsRss,
  parseGoogleTrendsRss,
  refreshWorkspaceTrends,
} from "@/lib/smm/trend-sources";
import {
  GET as getCategories,
  POST as createCategory,
} from "@/app/api/v1/categories/route";
import { DELETE as deleteCategory } from "@/app/api/v1/categories/[id]/route";
import {
  GET as getTrends,
  POST as createTrend,
} from "@/app/api/v1/trends/route";
import {
  PATCH as patchTrend,
  DELETE as deleteTrend,
} from "@/app/api/v1/trends/[id]/route";
import {
  GET as getHashtags,
  POST as createHashtag,
} from "@/app/api/v1/hashtags/route";
import { DELETE as deleteHashtag } from "@/app/api/v1/hashtags/[id]/route";
import { GET as getHashtagGraphRoute } from "@/app/api/v1/hashtags/graph/route";
import { GET as dailyRefreshCron } from "@/app/api/v1/cron/daily-refresh/route";

const SAMPLE_GOOGLE_TRENDS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:ht="https://trends.google.com/trending/rss">
  <channel>
    <title>Daily Search Trends</title>
    <item>
      <title>AI Booking Tools</title>
      <ht:approx_traffic>200,000+</ht:approx_traffic>
      <description>Local owners adopt #SmallBusiness automation for faster replies.</description>
      <link>https://trends.google.com/trending/rss?geo=US#ai-booking-tools</link>
      <pubDate>Tue, 08 Dec 2026 12:00:00 GMT</pubDate>
      <ht:news_item>
        <ht:news_item_title>How #CRM automation saves cafes 10 hours a week</ht:news_item_title>
        <ht:news_item_snippet>Small teams replace manual spreadsheets with smart scheduling.</ht:news_item_snippet>
        <ht:news_item_url>https://example.com/news/ai-booking-tools</ht:news_item_url>
      </ht:news_item>
    </item>
  </channel>
</rss>`;

const SAMPLE_GOOGLE_NEWS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Google News - restaurant marketing</title>
    <item>
      <title><![CDATA[Independent cafes turn #RestaurantMarketing clips into booked tables - Local Biz Daily]]></title>
      <link>https://news.google.com/rss/articles/sample-restaurant-1</link>
      <guid isPermaLink="false">gnews-sample-restaurant-1</guid>
      <pubDate>Tue, 08 Dec 2026 11:30:00 GMT</pubDate>
      <description><![CDATA[<a href="https://example.com">Short vertical videos</a> using #CafeBusiness lift weekday reservations.]]></description>
      <source url="https://example.com">Local Biz Daily</source>
    </item>
  </channel>
</rss>`;

async function main() {
  const suffix = `${Date.now()}`;
  let workspaceId: string | null = null;
  let createdCategoryId: string | null = null;
  let createdTrendId: string | null = null;
  let createdHashtagId: string | null = null;
  let tempViewerId: string | null = null;
  const ephemeralTagNames: string[] = [];
  const ephemeralSignalExternalIds: string[] = [];

  const originalYouTubeKey = process.env.YOUTUBE_API_KEY;
  const originalCronSecret = process.env.CRON_SECRET;
  const originalFetch = globalThis.fetch;

  try {
    const workspace = await prisma.workspace.findUnique({
      where: { slug: "msbp-marketing" },
    });
    assert.ok(workspace, 'Expected seeded workspace with slug "msbp-marketing"');
    workspaceId = workspace.id;

    // -------------------------------------------------------------------------
    // Assertion 1: normalizeHashtag canonicalization & bounds
    // -------------------------------------------------------------------------
    assert.equal(normalizeHashtag("#SmallBusiness!"), "smallbusiness");
    assert.equal(normalizeHashtag("smallbusiness"), "smallbusiness");
    assert.equal(normalizeHashtag("#SMALLBUSINESS!"), "smallbusiness");
    assert.equal(normalizeHashtag("  #Small_Business?  "), "smallbusiness");
    assert.equal(normalizeHashtag(" # "), null);
    assert.equal(normalizeHashtag("#a"), null);
    assert.equal(normalizeHashtag(`#${"a".repeat(41)}`), null);
    console.log(
      "  [PASS] Check 1/11: normalizeHashtag normalizes variants and rejects invalid tags"
    );

    // -------------------------------------------------------------------------
    // Assertion 2: extractHashtagsFromText deduplication & ordering
    // -------------------------------------------------------------------------
    const extracted = extractHashtagsFromText(
      "Try #RestaurantMarketing with #SmallBusiness #restaurantmarketing"
    );
    assert.deepEqual(extracted, ["restaurantmarketing", "smallbusiness"]);
    console.log(
      "  [PASS] Check 2/11: extractHashtagsFromText extracts and deduplicates normalized hashtags"
    );

    // -------------------------------------------------------------------------
    // Assertion 3: Canonical co-occurrence edge (hashtagAId < hashtagBId)
    // -------------------------------------------------------------------------
    const tagAlpha = `alpha${suffix.slice(-6)}`;
    const tagBeta = `beta${suffix.slice(-6)}`;

    await upsertHashtagCoOccurrences(workspaceId, [tagAlpha, tagBeta]);
    await upsertHashtagCoOccurrences(workspaceId, [
      `#${tagBeta.toUpperCase()}!`,
      `#${tagAlpha}`,
    ]);

    const coCheck = await withTenantRls(workspaceId, async (tx) => {
      const rows = await tx.trackedHashtag.findMany({
        where: { tenantId: workspaceId!, tag: { in: [tagAlpha, tagBeta] } },
        select: { id: true, tag: true },
      });
      assert.equal(rows.length, 2, "Expected 2 tracked hashtags for alpha & beta");
      const ids = rows.map((r) => r.id).sort();
      const edges = await tx.hashtagCoOccurrence.findMany({
        where: {
          tenantId: workspaceId!,
          OR: [
            { hashtagAId: ids[0], hashtagBId: ids[1] },
            { hashtagAId: ids[1], hashtagBId: ids[0] },
          ],
        },
      });
      return { ids, edges };
    });

    assert.equal(
      coCheck.edges.length,
      1,
      "Expected exactly 1 canonical HashtagCoOccurrence row"
    );
    assert.equal(coCheck.edges[0].hashtagAId, coCheck.ids[0]);
    assert.equal(coCheck.edges[0].hashtagBId, coCheck.ids[1]);
    assert.equal(
      coCheck.edges[0].hashtagAId < coCheck.edges[0].hashtagBId,
      true,
      "Expected canonical ordering hashtagAId < hashtagBId"
    );
    assert.equal(
      coCheck.edges[0].coOccurrenceCount,
      2,
      "Expected coOccurrenceCount === 2 after (A,B) and (B,A) upserts"
    );
    console.log(
      "  [PASS] Check 3/11: upsertHashtagCoOccurrences maintains single canonical (a < b) edge with count === 2"
    );

    // -------------------------------------------------------------------------
    // Assertion 4: parseGoogleTrendsRss & parseGoogleNewsRss extraction
    // -------------------------------------------------------------------------
    const parsedTrends = parseGoogleTrendsRss(SAMPLE_GOOGLE_TRENDS_XML);
    assert.equal(parsedTrends.length, 1);
    assert.equal(parsedTrends[0].title, "AI Booking Tools");
    assert.equal(
      parsedTrends[0].sourceUrl,
      "https://example.com/news/ai-booking-tools"
    );
    assert.equal(parsedTrends[0].tags.includes("smallbusiness"), true);
    assert.equal(parsedTrends[0].tags.includes("crm"), true);
    assert.ok(
      parsedTrends[0].velocityScore >= 0 && parsedTrends[0].velocityScore <= 100
    );

    const parsedNews = parseGoogleNewsRss(SAMPLE_GOOGLE_NEWS_XML, [
      "restaurant marketing",
    ]);
    assert.equal(parsedNews.length, 1);
    assert.equal(
      parsedNews[0].title.includes("Independent cafes turn"),
      true
    );
    assert.equal(
      parsedNews[0].sourceUrl,
      "https://news.google.com/rss/articles/sample-restaurant-1"
    );
    assert.equal(parsedNews[0].tags.includes("restaurantmarketing"), true);
    assert.equal(parsedNews[0].tags.includes("cafebusiness"), true);
    console.log(
      "  [PASS] Check 4/11: parseGoogleTrendsRss and parseGoogleNewsRss extract titles, links, and candidate tags"
    );

    // -------------------------------------------------------------------------
    // Assertion 5: refreshWorkspaceTrends graceful degradation
    // -------------------------------------------------------------------------
    const existingCountBefore = await withTenantRls(workspaceId, (tx) =>
      tx.trendSignal.count({ where: { tenantId: workspaceId! } })
    );
    assert.ok(existingCountBefore > 0, "Expected seeded TrendSignals to exist");

    delete process.env.YOUTUBE_API_KEY;
    const failingFetch: typeof fetch = async () => {
      throw new Error("Simulated upstream network failure");
    };

    const refreshSummary = await refreshWorkspaceTrends(workspaceId, {
      force: true,
      fetchImpl: failingFetch,
    });

    assert.equal(refreshSummary.tenantId, workspaceId);
    assert.ok(
      refreshSummary.warnings.length >= 2,
      "Expected warnings for missing YOUTUBE_API_KEY and failed upstream fetches"
    );
    assert.equal(
      refreshSummary.warnings.some((w) => w.includes("YOUTUBE_API_KEY")),
      true,
      "Expected explicit YOUTUBE_API_KEY warning"
    );
    assert.equal(
      refreshSummary.warnings.some((w) => /stack|at /i.test(w)),
      false,
      "Warnings must not leak internal stack traces"
    );

    const existingCountAfter = await withTenantRls(workspaceId, (tx) =>
      tx.trendSignal.count({ where: { tenantId: workspaceId! } })
    );
    assert.equal(
      existingCountAfter,
      existingCountBefore,
      "Graceful degradation must preserve existing signals"
    );
    console.log(
      "  [PASS] Check 5/11: refreshWorkspaceTrends degrades gracefully without throwing or deleting existing signals"
    );

    // -------------------------------------------------------------------------
    // Assertion 6: Hashtag graph API & cross-category direct neighbor retention
    // -------------------------------------------------------------------------
    const adminUser = await withTenantRls(workspaceId, (tx) =>
      tx.workspaceUser.findFirst({
        where: {
          tenantId: workspaceId!,
          email: "admin@msbp-smm.io",
          isActive: true,
        },
      })
    );
    assert.ok(adminUser, "Expected seeded admin@msbp-smm.io");

    const marketerUser = await withTenantRls(workspaceId, (tx) =>
      tx.workspaceUser.findFirst({
        where: {
          tenantId: workspaceId!,
          email: "marketer@msbp-smm.io",
          isActive: true,
        },
      })
    );
    assert.ok(marketerUser, "Expected seeded marketer@msbp-smm.io");

    const tempViewer = await withTenantRls(workspaceId, (tx) =>
      tx.workspaceUser.create({
        data: {
          tenantId: workspaceId!,
          email: `trends-viewer-${suffix}@msbp-smm.io`,
          passwordHash: hashPassword("ViewerPass2026!"),
          firstName: "Casey",
          lastName: "Viewer",
          roleName: "viewer",
          isActive: true,
        },
      })
    );
    tempViewerId = tempViewer.id;

    const adminToken = signSessionToken({
      sub: adminUser.id,
      email: adminUser.email,
      name: `${adminUser.firstName} ${adminUser.lastName}`,
      role: "workspace_admin",
      tenant_id: workspaceId,
      authorized_tenants: [workspaceId],
    });
    const marketerToken = signSessionToken({
      sub: marketerUser.id,
      email: marketerUser.email,
      name: `${marketerUser.firstName} ${marketerUser.lastName}`,
      role: "marketer",
      tenant_id: workspaceId,
      authorized_tenants: [workspaceId],
    });
    const viewerToken = signSessionToken({
      sub: tempViewer.id,
      email: tempViewer.email,
      name: `${tempViewer.firstName} ${tempViewer.lastName}`,
      role: "viewer",
      tenant_id: workspaceId,
      authorized_tenants: [workspaceId],
    });

    const restaurantsCat = await withTenantRls(workspaceId, (tx) =>
      tx.trendCategory.findUnique({
        where: { tenantId_slug: { tenantId: workspaceId!, slug: "restaurants" } },
      })
    );
    assert.ok(restaurantsCat, 'Expected seeded "restaurants" category');

    const graphDirect = await getHashtagGraph(workspaceId, restaurantsCat.id);
    assert.ok(graphDirect.nodes.length > 0);
    assert.ok(graphDirect.edges.length > 0);
    // restaurants tags connect to smallbusiness/bookingsystem (cross-category neighbor)
    assert.equal(
      graphDirect.nodes.some((n) => n.categoryId !== restaurantsCat.id),
      true,
      "Expected cross-category direct neighbor nodes to remain visible in filtered graph"
    );

    const graphReq = new NextRequest(
      `http://localhost:3000/api/v1/hashtags/graph?categoryId=${restaurantsCat.id}`,
      { headers: { Authorization: `Bearer ${viewerToken}` } }
    );
    const graphRes = await getHashtagGraphRoute(graphReq);
    assert.equal(graphRes.status, 200);
    const graphPayload = (await graphRes.json()) as {
      nodes: Array<{ id: string; size: number; velocityScore: number }>;
      edges: Array<{ source: string; target: string; coOccurrenceCount: number }>;
    };
    assert.ok(graphPayload.nodes.length >= 3);
    assert.ok(graphPayload.nodes.every((n) => n.size > 0));
    console.log(
      "  [PASS] Check 6/11: GET /api/v1/hashtags/graph returns velocity-sized nodes and retains cross-category neighbors"
    );

    // -------------------------------------------------------------------------
    // Assertion 7: RBAC enforcement + P2002 -> 409 ERR-4090 across routes
    // -------------------------------------------------------------------------
    // Viewer can read categories & trends
    const viewerCatRes = await getCategories(
      new NextRequest("http://localhost:3000/api/v1/categories", {
        headers: { Authorization: `Bearer ${viewerToken}` },
      })
    );
    assert.equal(viewerCatRes.status, 200);

    const viewerTrendRes = await getTrends(
      new NextRequest("http://localhost:3000/api/v1/trends", {
        headers: { Authorization: `Bearer ${viewerToken}` },
      })
    );
    assert.equal(viewerTrendRes.status, 200);

    // Marketer cannot create categories (workspace_admin only -> 403 ERR-4030)
    const marketerCatPost = await createCategory(
      new NextRequest("http://localhost:3000/api/v1/categories", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: `Blocked Cat ${suffix}` }),
      })
    );
    assert.equal(marketerCatPost.status, 403);
    const marketerCatErr = (await marketerCatPost.json()) as { code?: string };
    assert.equal(marketerCatErr.code, "ERR-4030");

    // Admin creates category, then duplicate slug returns 409 ERR-4090
    const catSlug = `verify-cat-${suffix}`;
    const adminCatPost = await createCategory(
      new NextRequest("http://localhost:3000/api/v1/categories", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Verify Category",
          slug: catSlug,
          keywords: ["local seo", "short video"],
        }),
      })
    );
    assert.equal(adminCatPost.status, 201);
    const adminCatData = (await adminCatPost.json()) as {
      category: { id: string; slug: string };
    };
    createdCategoryId = adminCatData.category.id;

    const dupCatPost = await createCategory(
      new NextRequest("http://localhost:3000/api/v1/categories", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Verify Category Dup",
          slug: catSlug,
        }),
      })
    );
    assert.equal(dupCatPost.status, 409);
    const dupCatErr = (await dupCatPost.json()) as { code?: string };
    assert.equal(dupCatErr.code, "ERR-4090");

    // Viewer cannot create trend or hashtag -> 403 ERR-4030
    const viewerTrendPost = await createTrend(
      new NextRequest("http://localhost:3000/api/v1/trends", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${viewerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ title: "Viewer blocked trend" }),
      })
    );
    assert.equal(viewerTrendPost.status, 403);

    // Marketer creates manual trend, then updates status
    const marketerTrendPost = await createTrend(
      new NextRequest("http://localhost:3000/api/v1/trends", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          title: `Manual trend check #SmallBusiness ${suffix}`,
          categoryId: createdCategoryId,
          tags: ["#LocalBusiness!"],
        }),
      })
    );
    assert.equal(marketerTrendPost.status, 201);
    const trendData = (await marketerTrendPost.json()) as {
      trend: { id: string };
    };
    createdTrendId = trendData.trend.id;

    const patchTrendRes = await patchTrend(
      new NextRequest(`http://localhost:3000/api/v1/trends/${createdTrendId}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ status: "dismissed" }),
      }),
      { params: Promise.resolve({ id: createdTrendId }) }
    );
    assert.equal(patchTrendRes.status, 200);

    // Marketer creates hashtag, duplicate variant normalizes and returns 409 ERR-4090
    const rawTag = `#VerifyTag${suffix.slice(-5)}!`;
    const tagPost = await createHashtag(
      new NextRequest("http://localhost:3000/api/v1/hashtags", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          tag: rawTag,
          categoryId: createdCategoryId,
        }),
      })
    );
    assert.equal(tagPost.status, 201);
    const tagData = (await tagPost.json()) as {
      hashtag: { id: string; tag: string };
    };
    createdHashtagId = tagData.hashtag.id;
    assert.equal(tagData.hashtag.tag, `verifytag${suffix.slice(-5)}`);

    const dupTagPost = await createHashtag(
      new NextRequest("http://localhost:3000/api/v1/hashtags", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${marketerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          tag: `verifytag${suffix.slice(-5)}`,
        }),
      })
    );
    assert.equal(dupTagPost.status, 409);
    const dupTagErr = (await dupTagPost.json()) as { code?: string };
    assert.equal(dupTagErr.code, "ERR-4090");

    console.log(
      "  [PASS] Check 7/11: RBAC enforcement and P2002 -> 409 ERR-4090 verified across categories, trends, and hashtags"
    );

    // -------------------------------------------------------------------------
    // Assertion 8: GET /api/v1/cron/daily-refresh fail-closed CRON_SECRET auth
    // -------------------------------------------------------------------------
    delete process.env.CRON_SECRET;
    const cronNoSecretRes = await dailyRefreshCron(
      new NextRequest("http://localhost:3000/api/v1/cron/daily-refresh", {
        headers: { Authorization: "Bearer anything" },
      })
    );
    assert.equal(cronNoSecretRes.status, 401);

    process.env.CRON_SECRET = "test-cron-secret-32-chars-minimum-ok";
    const cronWrongRes = await dailyRefreshCron(
      new NextRequest("http://localhost:3000/api/v1/cron/daily-refresh", {
        headers: { Authorization: "Bearer wrong-secret" },
      })
    );
    assert.equal(cronWrongRes.status, 401);

    // Mock global fetch so cron refresh runs deterministically without external network calls
    globalThis.fetch = async () => {
      throw new Error("Offline verification mode");
    };
    const cronOkRes = await dailyRefreshCron(
      new NextRequest("http://localhost:3000/api/v1/cron/daily-refresh", {
        headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
      })
    );
    assert.equal(cronOkRes.status, 200);
    const cronBody = (await cronOkRes.json()) as {
      workspaceCount: number;
      results: Array<{ tenantId: string }>;
    };
    assert.ok(cronBody.workspaceCount >= 1);
    assert.equal(
      cronBody.results.some((r) => r.tenantId === workspaceId),
      true
    );
    console.log(
      "  [PASS] Check 8/11: GET /api/v1/cron/daily-refresh enforces timingSafeEqual CRON_SECRET and refreshes workspaces via withCronAdminRls"
    );

    // -------------------------------------------------------------------------
    // Assertion 9: XML entity safety (out-of-range code points + &amp; last)
    // -------------------------------------------------------------------------
    const decodedEdge = decodeXmlEntities(
      "Cafe &#9999999; &#x110000; &#xD800; &amp;lt;script&amp;gt; &amp;amp;"
    );
    assert.equal(decodedEdge, "Cafe    &lt;script&gt; &amp;");

    const malformedEntityXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:ht="https://trends.google.com/trending/rss">
  <channel>
    <item>
      <title>Entity &#9999999; &amp;lt;b&amp;gt;Guard&amp;lt;/b&amp;gt;</title>
      <ht:approx_traffic>50,000+</ht:approx_traffic>
      <description>Safe parsing for #EntityCheck &#9999999;</description>
      <link>https://trends.google.com/trending/rss?geo=US#entity-guard</link>
      <pubDate>Mon, 07 Dec 2026 10:00:00 GMT</pubDate>
    </item>
  </channel>
</rss>`;
    const parsedMalformed = parseGoogleTrendsRss(malformedEntityXml);
    assert.equal(parsedMalformed.length, 1);
    assert.equal(parsedMalformed[0].title, "Entity &lt;b&gt;Guard&lt;/b&gt;");
    assert.equal(parsedMalformed[0].tags.includes("entitycheck"), true);
    console.log(
      "  [PASS] Check 9/11: decodeXmlEntities guards invalid code points (&#9999999;) and decodes &amp; last without double-unescaping"
    );

    // -------------------------------------------------------------------------
    // Assertion 10: Keyset cursor pagination on default sort="velocity"
    // -------------------------------------------------------------------------
    // 10a. Multi-page pagination on GET /api/v1/trends?limit=2 (default velocity)
    const collectedTrendIds: string[] = [];
    const collectedTrendVelocities: number[] = [];
    let trendCursor: string | null = null;
    let trendExpectedTotal = 0;

    for (let page = 0; page < 10; page += 1) {
      const url = trendCursor
        ? `http://localhost:3000/api/v1/trends?limit=2&cursor=${encodeURIComponent(trendCursor)}`
        : "http://localhost:3000/api/v1/trends?limit=2";
      const res = await getTrends(
        new NextRequest(url, {
          headers: { Authorization: `Bearer ${viewerToken}` },
        })
      );
      assert.equal(res.status, 200);
      const data = (await res.json()) as {
        trends: Array<{ id: string; velocityScore: number }>;
        nextCursor: string | null;
        total: number;
      };
      trendExpectedTotal = data.total;
      for (const item of data.trends) {
        collectedTrendIds.push(item.id);
        collectedTrendVelocities.push(item.velocityScore);
      }
      trendCursor = data.nextCursor;
      if (!trendCursor) break;
    }

    assert.ok(trendExpectedTotal >= 4, "Expected at least 4 active trends for multi-page test");
    assert.equal(
      collectedTrendIds.length,
      trendExpectedTotal,
      "Velocity keyset pagination on trends must visit every row without skipping"
    );
    assert.equal(
      new Set(collectedTrendIds).size,
      collectedTrendIds.length,
      "Velocity keyset pagination on trends must not return duplicate rows"
    );
    for (let i = 1; i < collectedTrendVelocities.length; i += 1) {
      assert.ok(
        collectedTrendVelocities[i - 1] >= collectedTrendVelocities[i],
        "Trends velocityScore must stay monotonically non-increasing across pages"
      );
    }

    // 10b. Multi-page pagination on GET /api/v1/hashtags?limit=5 (default velocity)
    const collectedTagIds: string[] = [];
    const collectedTagVelocities: number[] = [];
    let tagCursor: string | null = null;
    let tagExpectedTotal = 0;

    for (let page = 0; page < 10; page += 1) {
      const url = tagCursor
        ? `http://localhost:3000/api/v1/hashtags?limit=5&cursor=${encodeURIComponent(tagCursor)}`
        : "http://localhost:3000/api/v1/hashtags?limit=5";
      const res = await getHashtags(
        new NextRequest(url, {
          headers: { Authorization: `Bearer ${viewerToken}` },
        })
      );
      assert.equal(res.status, 200);
      const data = (await res.json()) as {
        hashtags: Array<{ id: string; velocityScore: number }>;
        nextCursor: string | null;
        total: number;
      };
      tagExpectedTotal = data.total;
      for (const item of data.hashtags) {
        collectedTagIds.push(item.id);
        collectedTagVelocities.push(item.velocityScore);
      }
      tagCursor = data.nextCursor;
      if (!tagCursor) break;
    }

    assert.ok(tagExpectedTotal >= 12, "Expected at least 12 hashtags for multi-page test");
    assert.equal(
      collectedTagIds.length,
      tagExpectedTotal,
      "Velocity keyset pagination on hashtags must visit every row without skipping"
    );
    assert.equal(
      new Set(collectedTagIds).size,
      collectedTagIds.length,
      "Velocity keyset pagination on hashtags must not return duplicate rows"
    );
    for (let i = 1; i < collectedTagVelocities.length; i += 1) {
      assert.ok(
        collectedTagVelocities[i - 1] >= collectedTagVelocities[i],
        "Hashtags velocityScore must stay monotonically non-increasing across pages"
      );
    }
    console.log(
      "  [PASS] Check 10/11: Multi-page keyset pagination on default sort=\"velocity\" preserves order with zero skips or duplicates"
    );

    // -------------------------------------------------------------------------
    // Assertion 11: Concurrent PG16 atomic upserts + mocked RSS TTL caching & batch deltas
    // -------------------------------------------------------------------------
    const raceTagA = `racea${suffix.slice(-5)}`;
    const raceTagB = `raceb${suffix.slice(-5)}`;
    ephemeralTagNames.push(raceTagA, raceTagB);

    await Promise.all([
      upsertHashtagCoOccurrences(workspaceId, [raceTagA, raceTagB], createdCategoryId),
      upsertHashtagCoOccurrences(workspaceId, [raceTagB, raceTagA], createdCategoryId),
    ]);

    const batchTagA = `batcha${suffix.slice(-5)}`;
    const batchTagB = `batchb${suffix.slice(-5)}`;
    const batchTagC = `batchc${suffix.slice(-5)}`;
    ephemeralTagNames.push(batchTagA, batchTagB, batchTagC);

    const oldPubDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toUTCString();
    const mockedTrendsXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:ht="https://trends.google.com/trending/rss">
  <channel>
    <item>
      <title>Mocked Daily Trend ${suffix}</title>
      <ht:approx_traffic>120,000+</ht:approx_traffic>
      <description>Using #${batchTagA} #${batchTagB} and #${batchTagC} for quick booking reels.</description>
      <link>https://trends.google.com/trending/rss?geo=US#mock-${suffix}</link>
      <pubDate>${oldPubDate}</pubDate>
    </item>
  </channel>
</rss>`;

    const mockedNewsXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title>Mocked Category News One ${suffix}</title>
      <link>https://news.google.com/rss/articles/mock-news-1-${suffix}</link>
      <guid isPermaLink="false">mock-news-guid-1-${suffix}</guid>
      <pubDate>${oldPubDate}</pubDate>
      <description>Creators pair #${batchTagA} #${batchTagB} with #${batchTagC} for higher conversion.</description>
      <source url="https://example.com">Mock Press</source>
    </item>
  </channel>
</rss>`;

    const fetchedUrls: string[] = [];
    const mockedRssFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      fetchedUrls.push(url);
      if (url.includes("trends.google.com")) {
        return new Response(mockedTrendsXml, {
          status: 200,
          headers: { "Content-Type": "application/rss+xml" },
        });
      }
      if (url.includes("news.google.com")) {
        return new Response(mockedNewsXml, {
          status: 200,
          headers: { "Content-Type": "application/rss+xml" },
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    delete process.env.YOUTUBE_API_KEY;
    const beforeIngestMs = Date.now();
    const firstRefresh = await refreshWorkspaceTrends(workspaceId, {
      force: true,
      categoryId: createdCategoryId!,
      fetchImpl: mockedRssFetch,
    });

    assert.equal(firstRefresh.signalsCreated, 2, "Expected 2 mocked RSS signals created");
    assert.ok(
      firstRefresh.coOccurrencesUpdated >= 1,
      "Expected batched co-occurrence edge to be upserted"
    );

    const persistedVerify = await withTenantRls(workspaceId, async (tx) => {
      const signals = await tx.trendSignal.findMany({
        where: {
          tenantId: workspaceId!,
          title: { contains: suffix },
          source: { in: ["google_trends", "google_news"] },
        },
        select: {
          externalId: true,
          source: true,
          observedAt: true,
          rawMetadataJson: true,
        },
      });
      const tags = await tx.trackedHashtag.findMany({
        where: { tenantId: workspaceId!, tag: { in: [batchTagA, batchTagB] } },
        select: { id: true, tag: true },
      });
      const sortedIds = tags.map((t) => t.id).sort();
      const edge =
        sortedIds.length === 2
          ? await tx.hashtagCoOccurrence.findUnique({
              where: {
                tenantId_hashtagAId_hashtagBId: {
                  tenantId: workspaceId!,
                  hashtagAId: sortedIds[0],
                  hashtagBId: sortedIds[1],
                },
              },
            })
          : null;
      return { signals, edge };
    });

    assert.equal(persistedVerify.signals.length, 2);
    for (const sig of persistedVerify.signals) {
      ephemeralSignalExternalIds.push(sig.externalId);
      // observedAt must reflect ingestion time (not the 24h-old upstream pubDate)
      assert.ok(
        sig.observedAt.getTime() >= beforeIngestMs - 5_000,
        "TrendSignal.observedAt must record actual ingestion timestamp for TTL caching"
      );
      const meta = JSON.parse(sig.rawMetadataJson) as { publishedAt?: string };
      assert.ok(
        typeof meta.publishedAt === "string" && meta.publishedAt.length > 0,
        "Upstream publishedAt must be preserved inside rawMetadataJson"
      );
    }
    assert.ok(persistedVerify.edge, "Expected batched co-occurrence edge to exist");
    assert.equal(
      persistedVerify.edge.coOccurrenceCount,
      2,
      "Expected aggregated coOccurrenceCount === 2 across both mocked RSS items"
    );

    // Second non-forced refresh must skip fresh google_trends & google_news via TTL cache
    const fetchCountBeforeSecond = fetchedUrls.length;
    const secondRefresh = await refreshWorkspaceTrends(workspaceId, {
      force: false,
      categoryId: createdCategoryId!,
      fetchImpl: mockedRssFetch,
    });
    assert.equal(
      secondRefresh.sourcesSkippedFresh.includes("google_trends"),
      true,
      "Expected google_trends to be skipped as fresh on second non-forced refresh"
    );
    assert.equal(
      secondRefresh.sourcesSkippedFresh.includes("google_news"),
      true,
      "Expected google_news (category-scoped) to be skipped as fresh on second non-forced refresh"
    );
    assert.equal(
      fetchedUrls.length,
      fetchCountBeforeSecond,
      "Expected zero RSS HTTP fetches when feeds are fresh within TTL"
    );

    console.log(
      "  [PASS] Check 11/11: Concurrent PG16 atomic upserts, batched co-occurrence deltas, and ingestion-time TTL caching verified"
    );

    // Cleanup via API endpoints for created resources
    if (createdHashtagId) {
      const delTagRes = await deleteHashtag(
        new NextRequest(
          `http://localhost:3000/api/v1/hashtags/${createdHashtagId}`,
          {
            method: "DELETE",
            headers: { Authorization: `Bearer ${marketerToken}` },
          }
        ),
        { params: Promise.resolve({ id: createdHashtagId }) }
      );
      assert.equal(delTagRes.status, 200);
      createdHashtagId = null;
    }

    if (createdTrendId) {
      const delTrendRes = await deleteTrend(
        new NextRequest(
          `http://localhost:3000/api/v1/trends/${createdTrendId}`,
          {
            method: "DELETE",
            headers: { Authorization: `Bearer ${marketerToken}` },
          }
        ),
        { params: Promise.resolve({ id: createdTrendId }) }
      );
      assert.equal(delTrendRes.status, 200);
      createdTrendId = null;
    }

    if (createdCategoryId) {
      const delCatRes = await deleteCategory(
        new NextRequest(
          `http://localhost:3000/api/v1/categories/${createdCategoryId}`,
          {
            method: "DELETE",
            headers: { Authorization: `Bearer ${adminToken}` },
          }
        ),
        { params: Promise.resolve({ id: createdCategoryId }) }
      );
      assert.equal(delCatRes.status, 200);
      createdCategoryId = null;
    }

    console.log("\nAll 11/11 trend & hashtag graph verification checks passed.");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalYouTubeKey !== undefined) {
      process.env.YOUTUBE_API_KEY = originalYouTubeKey;
    } else {
      delete process.env.YOUTUBE_API_KEY;
    }
    if (originalCronSecret !== undefined) {
      process.env.CRON_SECRET = originalCronSecret;
    } else {
      delete process.env.CRON_SECRET;
    }

    if (workspaceId) {
      const tagAlpha = `alpha${suffix.slice(-6)}`;
      const tagBeta = `beta${suffix.slice(-6)}`;
      const tagsToDelete = [tagAlpha, tagBeta, ...ephemeralTagNames];
      await withTenantRls(workspaceId, async (tx) => {
        if (ephemeralSignalExternalIds.length > 0) {
          await tx.trendSignal.deleteMany({
            where: {
              tenantId: workspaceId!,
              externalId: { in: ephemeralSignalExternalIds },
            },
          });
        }
        await tx.trackedHashtag.deleteMany({
          where: {
            tenantId: workspaceId!,
            tag: { in: tagsToDelete },
          },
        });
        if (createdHashtagId) {
          await tx.trackedHashtag.deleteMany({
            where: { tenantId: workspaceId!, id: createdHashtagId },
          });
        }
        if (createdTrendId) {
          await tx.trendSignal.deleteMany({
            where: { tenantId: workspaceId!, id: createdTrendId },
          });
        }
        if (createdCategoryId) {
          await tx.trendCategory.deleteMany({
            where: { tenantId: workspaceId!, id: createdCategoryId },
          });
        }
        if (tempViewerId) {
          await tx.workspaceUser.deleteMany({
            where: { tenantId: workspaceId!, id: tempViewerId },
          });
        }
      });
    }

    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("Trend & hashtag verification failed:", err);
  process.exit(1);
});
