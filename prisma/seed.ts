import crypto from "node:crypto";
import { prisma, withTenantRls } from "../src/lib/prisma";

/**
 * Matches MSBP's scrypt password hash format so Task 2's verifyPassword()
 * verifies seeded users cleanly: scrypt$<16-byte-hex-salt>$<64-byte-hex-derived>
 */
function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

function daysFromNow(days: number, utcHour = 15): Date {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(utcHour, 0, 0, 0);
  return d;
}

function hoursAgo(hours: number): Date {
  return new Date(Date.now() - hours * 60 * 60 * 1000);
}

async function main() {
  const workspace = await prisma.workspace.upsert({
    where: { slug: "msbp-marketing" },
    update: {
      name: "MSBP Marketing",
      brandVoice: "Direct",
      brandContext:
        "Modular Small Business Platform (MSBP) helps local service businesses replace messy spreadsheets with unified CRM, lead qualification, booking, and AI copilot workflows.",
      targetAudience: "Small business owners, local service operators, and digital marketers",
      timezone: "America/New_York",
      status: "active",
    },
    create: {
      name: "MSBP Marketing",
      slug: "msbp-marketing",
      brandVoice: "Direct",
      brandContext:
        "Modular Small Business Platform (MSBP) helps local service businesses replace messy spreadsheets with unified CRM, lead qualification, booking, and AI copilot workflows.",
      targetAudience: "Small business owners, local service operators, and digital marketers",
      timezone: "America/New_York",
      status: "active",
    },
  });

  await withTenantRls(workspace.id, async (tx) => {
    const tenantId = workspace.id;

    // 1. Users (admin + marketer)
    const adminPasswordHash = hashPassword("SmmDemo2026!");
    const marketerPasswordHash = hashPassword("SmmDemo2026!");

    const adminUser = await tx.workspaceUser.upsert({
      where: {
        tenantId_email: { tenantId, email: "admin@msbp-smm.io" },
      },
      update: {
        firstName: "Alex",
        lastName: "Rivera",
        roleName: "workspace_admin",
        isActive: true,
      },
      create: {
        tenantId,
        email: "admin@msbp-smm.io",
        passwordHash: adminPasswordHash,
        firstName: "Alex",
        lastName: "Rivera",
        roleName: "workspace_admin",
        isActive: true,
      },
    });

    await tx.workspaceUser.upsert({
      where: {
        tenantId_email: { tenantId, email: "marketer@msbp-smm.io" },
      },
      update: {
        firstName: "Maya",
        lastName: "Chen",
        roleName: "marketer",
        isActive: true,
      },
      create: {
        tenantId,
        email: "marketer@msbp-smm.io",
        passwordHash: marketerPasswordHash,
        firstName: "Maya",
        lastName: "Chen",
        roleName: "marketer",
        isActive: true,
      },
    });

    // 2. 6 Starter Trend Categories
    const categorySeeds = [
      {
        slug: "small-business",
        name: "Small Business",
        description: "Local business growth, CRM automation, lead capture, and booking operations.",
        keywords: ["small business", "local business", "crm", "booking software"],
        youtubeCategoryId: "22",
        subreddits: ["smallbusiness", "entrepreneur"],
      },
      {
        slug: "restaurants",
        name: "Restaurants",
        description: "Cafe, hospitality, menu promos, and table reservation marketing.",
        keywords: ["restaurant marketing", "cafe", "food truck", "hospitality"],
        youtubeCategoryId: "26",
        subreddits: ["restaurateur", "KitchenConfidential"],
      },
      {
        slug: "games",
        name: "Games",
        description: "Indie releases, cozy games, gaming creators, and short-form highlights.",
        keywords: ["indie games", "cozy games", "gaming shorts", "esports"],
        youtubeCategoryId: "20",
        subreddits: ["gaming", "indiegaming"],
      },
      {
        slug: "movies",
        name: "Movies",
        description: "Box office buzz, trailer reactions, and quick film breakdowns.",
        keywords: ["movie trailers", "box office", "film breakdown", "cinema"],
        youtubeCategoryId: "1",
        subreddits: ["movies", "boxoffice"],
      },
      {
        slug: "politics",
        name: "Politics",
        description: "Small business policy, tax shifts, and local economic headlines.",
        keywords: ["small business policy", "economy", "local regulation", "tax policy"],
        youtubeCategoryId: "25",
        subreddits: ["economics", "neutralpolitics"],
      },
      {
        slug: "tech-ai",
        name: "Tech & AI",
        description: "Practical AI workflows, SaaS launches, and creator automation tools.",
        keywords: ["ai tools", "automation", "saas", "gemini ai"],
        youtubeCategoryId: "28",
        subreddits: ["artificial", "SaaS"],
      },
    ];

    const categoryBySlug = new Map<string, string>();
    for (const cat of categorySeeds) {
      const record = await tx.trendCategory.upsert({
        where: { tenantId_slug: { tenantId, slug: cat.slug } },
        update: {
          name: cat.name,
          description: cat.description,
          keywordsJson: JSON.stringify(cat.keywords),
          youtubeCategoryId: cat.youtubeCategoryId,
          subredditsJson: JSON.stringify(cat.subreddits),
          isActive: true,
        },
        create: {
          tenantId,
          slug: cat.slug,
          name: cat.name,
          description: cat.description,
          keywordsJson: JSON.stringify(cat.keywords),
          youtubeCategoryId: cat.youtubeCategoryId,
          subredditsJson: JSON.stringify(cat.subreddits),
          isActive: true,
        },
      });
      categoryBySlug.set(cat.slug, record.id);
    }

    // 3. 12 Starter Tracked Hashtags
    const hashtagSeeds = [
      { tag: "smallbusiness", categorySlug: "small-business", velocity: 92, delta: 28.4, mentions: 420, eng: 0.084, origin: "watchlist" },
      { tag: "localbusiness", categorySlug: "small-business", velocity: 84, delta: 19.2, mentions: 310, eng: 0.071, origin: "watchlist" },
      { tag: "crmtips", categorySlug: "small-business", velocity: 78, delta: 34.5, mentions: 185, eng: 0.093, origin: "watchlist" },
      { tag: "bookingsystem", categorySlug: "small-business", velocity: 74, delta: 15.8, mentions: 142, eng: 0.068, origin: "auto_discovered" },
      { tag: "restaurantmarketing", categorySlug: "restaurants", velocity: 88, delta: 24.1, mentions: 275, eng: 0.079, origin: "watchlist" },
      { tag: "cafebusiness", categorySlug: "restaurants", velocity: 71, delta: 11.3, mentions: 160, eng: 0.064, origin: "auto_discovered" },
      { tag: "aiautomation", categorySlug: "tech-ai", velocity: 95, delta: 41.7, mentions: 540, eng: 0.098, origin: "watchlist" },
      { tag: "saasgrowth", categorySlug: "tech-ai", velocity: 81, delta: 22.0, mentions: 230, eng: 0.082, origin: "watchlist" },
      { tag: "shorts", categorySlug: "tech-ai", velocity: 96, delta: 14.5, mentions: 890, eng: 0.076, origin: "auto_discovered" },
      { tag: "verticalvideo", categorySlug: "tech-ai", velocity: 79, delta: 18.6, mentions: 215, eng: 0.073, origin: "watchlist" },
      { tag: "cozygames", categorySlug: "games", velocity: 83, delta: 29.0, mentions: 305, eng: 0.088, origin: "auto_discovered" },
      { tag: "filmbreakdown", categorySlug: "movies", velocity: 69, delta: 9.4, mentions: 148, eng: 0.061, origin: "auto_discovered" },
    ];

    const hashtagByTag = new Map<string, string>();
    for (const h of hashtagSeeds) {
      const record = await tx.trackedHashtag.upsert({
        where: { tenantId_tag: { tenantId, tag: h.tag } },
        update: {
          categoryId: categoryBySlug.get(h.categorySlug) ?? null,
          origin: h.origin,
          velocityScore: h.velocity,
          momentumDeltaPct: h.delta,
          mentionCount7d: h.mentions,
          workspaceAvgEngagementRate: h.eng,
          status: "active",
          lastCheckedAt: new Date(),
        },
        create: {
          tenantId,
          categoryId: categoryBySlug.get(h.categorySlug) ?? null,
          tag: h.tag,
          origin: h.origin,
          platformsJson: JSON.stringify(["youtube_shorts", "tiktok", "instagram_reels"]),
          velocityScore: h.velocity,
          momentumDeltaPct: h.delta,
          mentionCount7d: h.mentions,
          workspaceAvgEngagementRate: h.eng,
          status: "active",
          lastCheckedAt: new Date(),
          notes: `Starter ${h.origin === "watchlist" ? "watched" : "auto-discovered"} hashtag for MSBP campaigns`,
        },
      });
      hashtagByTag.set(h.tag, record.id);

      const existingSnap = await tx.hashtagSnapshot.findFirst({
        where: { tenantId, trackedHashtagId: record.id },
      });
      if (!existingSnap) {
        await tx.hashtagSnapshot.create({
          data: {
            tenantId,
            trackedHashtagId: record.id,
            source: "youtube_shorts",
            mentionCount: h.mentions,
            velocityScore: h.velocity,
            samplePostsJson: JSON.stringify([]),
            capturedAt: hoursAgo(4),
          },
        });
      }
    }

    // 4. Hashtag Co-Occurrence Edges (canonical ordering hashtagAId < hashtagBId)
    const coOccurrencePairs: Array<[string, string, number, number]> = [
      ["smallbusiness", "localbusiness", 24, 0.081],
      ["smallbusiness", "crmtips", 19, 0.091],
      ["smallbusiness", "aiautomation", 27, 0.095],
      ["smallbusiness", "bookingsystem", 15, 0.074],
      ["smallbusiness", "restaurantmarketing", 18, 0.082],
      ["smallbusiness", "shorts", 31, 0.079],
      ["crmtips", "aiautomation", 22, 0.096],
      ["crmtips", "saasgrowth", 16, 0.087],
      ["restaurantmarketing", "cafebusiness", 21, 0.076],
      ["restaurantmarketing", "bookingsystem", 14, 0.078],
      ["aiautomation", "saasgrowth", 25, 0.092],
      ["aiautomation", "verticalvideo", 13, 0.084],
      ["shorts", "verticalvideo", 29, 0.077],
      ["shorts", "cozygames", 12, 0.086],
      ["verticalvideo", "filmbreakdown", 9, 0.067],
    ];

    for (const [tag1, tag2, count, eng] of coOccurrencePairs) {
      const id1 = hashtagByTag.get(tag1);
      const id2 = hashtagByTag.get(tag2);
      if (!id1 || !id2 || id1 === id2) continue;
      const [hashtagAId, hashtagBId] = id1 < id2 ? [id1, id2] : [id2, id1];
      await tx.hashtagCoOccurrence.upsert({
        where: {
          tenantId_hashtagAId_hashtagBId: { tenantId, hashtagAId, hashtagBId },
        },
        update: {
          coOccurrenceCount: count,
          avgEngagementRate: eng,
          lastObservedAt: new Date(),
        },
        create: {
          tenantId,
          hashtagAId,
          hashtagBId,
          coOccurrenceCount: count,
          avgEngagementRate: eng,
          lastObservedAt: new Date(),
        },
      });
    }

    // 5. 4 Sample Trend Signals
    const trendSeeds = [
      {
        externalId: "seed-trend-ai-booking-2026",
        source: "google_news",
        scope: "category",
        categorySlug: "small-business",
        title: "Local service owners switch from DM threads to 60-second instant booking links",
        summary: "Small contractors, salons, and cafes report 38% fewer missed leads after replacing manual DM scheduling with automated intake forms.",
        sourceUrl: "https://news.google.com/search?q=small+business+booking+automation",
        velocityScore: 91,
        relevanceScore: 96,
        tags: ["smallbusiness", "bookingsystem", "crmtips"],
      },
      {
        externalId: "seed-trend-restaurant-no-shows",
        source: "youtube",
        scope: "category",
        categorySlug: "restaurants",
        title: "How independent restaurants cut weekend no-shows in half with SMS reminders",
        summary: "Short-form behind-the-scenes clips showing empty tables vs. automated confirmation flows are gaining rapid saves on Shorts and Reels.",
        sourceUrl: "https://www.youtube.com/results?search_query=restaurant+booking+automation+shorts",
        velocityScore: 86,
        relevanceScore: 89,
        tags: ["restaurantmarketing", "cafebusiness", "smallbusiness"],
      },
      {
        externalId: "seed-trend-ai-copilot-workflows",
        source: "google_trends",
        scope: "general",
        categorySlug: "tech-ai",
        title: "Free AI workflow stacks for solo operators and lean marketing teams",
        summary: "Rising daily search momentum around zero-cost AI copilots that draft scripts, qualify leads, and organize follow-ups.",
        sourceUrl: "https://trends.google.com/trending?geo=US",
        velocityScore: 94,
        relevanceScore: 92,
        tags: ["aiautomation", "saasgrowth", "shorts"],
      },
      {
        externalId: "seed-trend-vertical-hook-formula",
        source: "manual",
        scope: "hashtag",
        categorySlug: "small-business",
        title: "3-second visual proof hooks outperform talking-head intros on vertical video",
        summary: "Observed across 50+ high-retention B2B SaaS Shorts: opening on a messy spreadsheet before wiping to a clean calendar lifts 3-second hold rate.",
        sourceUrl: "https://youtube.com/shorts",
        velocityScore: 82,
        relevanceScore: 95,
        tags: ["verticalvideo", "shorts", "smallbusiness"],
      },
    ];

    const signalByExternalId = new Map<string, string>();
    for (const t of trendSeeds) {
      const record = await tx.trendSignal.upsert({
        where: {
          tenantId_source_externalId: {
            tenantId,
            source: t.source,
            externalId: t.externalId,
          },
        },
        update: {
          title: t.title,
          summary: t.summary,
          velocityScore: t.velocityScore,
          relevanceScore: t.relevanceScore,
          tagsJson: JSON.stringify(t.tags),
        },
        create: {
          tenantId,
          categoryId: categoryBySlug.get(t.categorySlug) ?? null,
          scope: t.scope,
          source: t.source,
          externalId: t.externalId,
          title: t.title,
          summary: t.summary,
          sourceUrl: t.sourceUrl,
          regionCode: "US",
          velocityScore: t.velocityScore,
          relevanceScore: t.relevanceScore,
          tagsJson: JSON.stringify(t.tags),
          rawMetadataJson: JSON.stringify({ seeded: true }),
          status: "active",
          observedAt: hoursAgo(6),
          expiresAt: daysFromNow(7),
        },
      });
      signalByExternalId.set(t.externalId, record.id);
    }

    // 6. 1 Active Campaign
    let campaign = await tx.campaign.findFirst({
      where: { tenantId, utmCampaign: "smm_msbp_q4_vertical_launch" },
    });
    if (!campaign) {
      campaign = await tx.campaign.create({
        data: {
          tenantId,
          name: "MSBP Vertical Launch Campaign",
          goal: "lead_gen",
          description:
            "Dogfooding vertical-video campaign promoting MSBP CRM, Lead Qualification, and Booking to local business owners.",
          categoryId: categoryBySlug.get("small-business") ?? null,
          targetPlatformsJson: JSON.stringify([
            "youtube_shorts",
            "tiktok",
            "instagram_reels",
          ]),
          utmCampaign: "smm_msbp_q4_vertical_launch",
          status: "active",
          startDate: daysFromNow(-7),
          endDate: daysFromNow(30),
        },
      });
    }

    // 7. 2 Post Recommendations (with Higgsfield Phase 3 prompt hook)
    let rec1 = await tx.postRecommendation.findFirst({
      where: {
        tenantId,
        campaignId: campaign.id,
        title: "Stop losing local leads in scattered DMs",
      },
    });
    if (!rec1) {
      rec1 = await tx.postRecommendation.create({
        data: {
          tenantId,
          campaignId: campaign.id,
          trendSignalId: signalByExternalId.get("seed-trend-ai-booking-2026") ?? null,
          trackedHashtagId: hashtagByTag.get("smallbusiness") ?? null,
          platform: "youtube_shorts",
          title: "Stop losing local leads in scattered DMs",
          hook: "If you still copy leads from Instagram DMs into a spreadsheet, you are losing 40% of your bookings.",
          scriptBeatsJson: JSON.stringify([
            {
              timeRange: "0-3s",
              spokenLine: "Still pasting customer DMs into a spreadsheet?",
              visualCue: "Close-up of chaotic sticky notes and unread phone notifications.",
              onScreenText: "40% of leads vanish in DMs",
            },
            {
              timeRange: "3-20s",
              spokenLine: "Every delayed reply sends local buyers straight to the next shop on Google Maps.",
              visualCue: "Quick split screen showing a prospect messaging a competitor.",
              onScreenText: "Speed wins local bookings",
            },
            {
              timeRange: "20-40s",
              spokenLine: "MSBP routes every intake form straight into your CRM and books the slot automatically.",
              visualCue: "Screen recording of MSBP booking widget confirming an appointment in 15 seconds.",
              onScreenText: "Lead -> Qualified -> Booked",
            },
            {
              timeRange: "40-48s",
              spokenLine: "Grab the free starter template in the pinned comment and win your evenings back.",
              visualCue: "Calm business owner closing laptop at 5 PM.",
              onScreenText: "Link in pinned comment",
            },
          ]),
          caption:
            "Local owners lose hours chasing DMs. Route leads straight into a qualified CRM + instant booking calendar with MSBP.",
          hashtagsJson: JSON.stringify(["Shorts", "smallbusiness", "crmtips", "bookingsystem"]),
          cta: "Try the free MSBP workflow link in the pinned comment.",
          estimatedDurationSec: 48,
          suggestedPostTime: "Thu 11:30 AM EST",
          higgsfieldPromptJson: JSON.stringify({
            visualStyle: "Crisp editorial documentary, natural warm studio lighting",
            aspectRatio: "9:16",
            scenes: [
              {
                prompt: "Overhead shot of cluttered desk with sticky notes transitioning cleanly to a minimalist tablet showing a green booking confirmation",
                durationSec: 6,
                cameraMotion: "smooth top-down push in",
              },
              {
                prompt: "Small business cafe owner smiling while checking a unified booking calendar on mobile",
                durationSec: 5,
                cameraMotion: "gentle handheld orbit",
              },
            ],
          }),
          confidenceScore: 0.91,
          aiModel: "gemini-2.5-flash",
          status: "scheduled",
          reviewedByUserId: adminUser.id,
          reviewedAt: daysFromNow(-4),
        },
      });
    }

    const rec2Existing = await tx.postRecommendation.findFirst({
      where: {
        tenantId,
        campaignId: campaign.id,
        title: "Cut weekend restaurant no-shows in 30 seconds",
      },
    });
    if (!rec2Existing) {
      await tx.postRecommendation.create({
        data: {
          tenantId,
          campaignId: campaign.id,
          trendSignalId: signalByExternalId.get("seed-trend-restaurant-no-shows") ?? null,
          trackedHashtagId: hashtagByTag.get("restaurantmarketing") ?? null,
          platform: "tiktok",
          title: "Cut weekend restaurant no-shows in 30 seconds",
          hook: "Two empty Friday four-tops just cost your kitchen $400 — here is the 30-second fix.",
          scriptBeatsJson: JSON.stringify([
            {
              timeRange: "0-3s",
              spokenLine: "Two Friday no-shows just cost your kitchen $400.",
              visualCue: "Empty reserved restaurant table during Friday dinner rush.",
              onScreenText: "$400 lost in 10 minutes",
            },
            {
              timeRange: "3-22s",
              spokenLine: "Automated 24-hour confirmation links let guests reconfirm or release the table with one tap.",
              visualCue: "Phone mockup showing one-tap confirm button updating waitlist.",
              onScreenText: "One-tap table confirmation",
            },
            {
              timeRange: "22-35s",
              spokenLine: "Save this for your next Friday service and follow for more small business systems.",
              visualCue: "Full dining room bustling with happy diners.",
              onScreenText: "Save for Friday rush",
            },
          ]),
          caption:
            "Empty reserved tables hurt margins fast. Automate confirmation reminders and keep Friday night full.",
          hashtagsJson: JSON.stringify(["restaurantmarketing", "smallbusiness", "cafebusiness", "bookingsystem"]),
          cta: "Comment TABLES for the free booking checklist.",
          estimatedDurationSec: 35,
          suggestedPostTime: "Fri 2:00 PM EST",
          higgsfieldPromptJson: JSON.stringify({
            visualStyle: "Warm golden-hour restaurant b-roll, shallow depth of field",
            aspectRatio: "9:16",
            scenes: [
              {
                prompt: "Reserved table tent on wooden bistro table transitioning into lively filled dining room",
                durationSec: 5,
                cameraMotion: "slow dolly forward",
              },
            ],
          }),
          confidenceScore: 0.87,
          aiModel: "gemini-2.5-flash",
          status: "pending_review",
        },
      });
    }

    // 8. Media Asset + 3 Scheduled Posts (including 1 published YouTube Short)
    let starterMedia = await tx.mediaAsset.findFirst({
      where: { tenantId, fileName: "msbp-stop-losing-leads-9x16.mp4" },
    });
    if (!starterMedia) {
      starterMedia = await tx.mediaAsset.create({
        data: {
          tenantId,
          source: "external_url",
          storageProvider: "external_url",
          storageKey: "",
          publicUrl: "https://drive.google.com/file/d/msbp-demo-vertical-clip/view",
          fileName: "msbp-stop-losing-leads-9x16.mp4",
          mimeType: "video/mp4",
          fileSizeBytes: 24_500_000,
          durationSec: 46,
          width: 1080,
          height: 1920,
          aspectRatio: "9:16",
          specCheckMode: "manual_confirmed",
          specWarningsJson: JSON.stringify([]),
        },
      });
    }

    let publishedShort = await tx.scheduledPost.findFirst({
      where: { tenantId, externalPostId: "msbpShort01" },
    });
    if (!publishedShort) {
      publishedShort = await tx.scheduledPost.create({
        data: {
          tenantId,
          campaignId: campaign.id,
          recommendationId: rec1.id,
          mediaAssetId: starterMedia.id,
          platform: "youtube_shorts",
          publishMode: "assisted_manual",
          status: "published",
          scheduledFor: daysFromNow(-3, 15),
          publishedAt: daysFromNow(-3, 15),
          title: "Stop losing local leads in scattered DMs",
          caption:
            "Local owners lose hours chasing DMs. Route leads straight into a qualified CRM + instant booking calendar with MSBP.",
          hashtagsJson: JSON.stringify(["Shorts", "smallbusiness", "crmtips", "bookingsystem"]),
          cta: "Try the free MSBP workflow link in the pinned comment.",
          externalPostId: "msbpShort01",
          externalPostUrl: "https://www.youtube.com/shorts/msbpShort01",
        },
      });
    }

    const readyTiktok = await tx.scheduledPost.findFirst({
      where: {
        tenantId,
        platform: "tiktok",
        title: "3-second visual proof hook for local service owners",
      },
    });
    if (!readyTiktok) {
      await tx.scheduledPost.create({
        data: {
          tenantId,
          campaignId: campaign.id,
          mediaAssetId: starterMedia.id,
          platform: "tiktok",
          publishMode: "assisted_manual",
          status: "ready",
          scheduledFor: daysFromNow(2, 16),
          title: "3-second visual proof hook for local service owners",
          caption:
            "Before vs. after switching a local shop from messy spreadsheets to automated booking + AI follow-ups.",
          hashtagsJson: JSON.stringify(["smallbusiness", "aiautomation", "crmtips", "localbusiness"]),
          cta: "Grab the workflow guide in bio.",
        },
      });
    }

    const scheduledReel = await tx.scheduledPost.findFirst({
      where: {
        tenantId,
        platform: "instagram_reels",
        title: "How 15-second lead qualification saves 6 hours every week",
      },
    });
    if (!scheduledReel) {
      await tx.scheduledPost.create({
        data: {
          tenantId,
          campaignId: campaign.id,
          platform: "instagram_reels",
          publishMode: "assisted_manual",
          status: "scheduled",
          scheduledFor: daysFromNow(4, 17),
          title: "How 15-second lead qualification saves 6 hours every week",
          caption:
            "Stop quoting tire-kickers manually. Qualify every incoming lead automatically before they ever hit your calendar.",
          hashtagsJson: JSON.stringify(["smallbusiness", "localbusiness", "bookingsystem", "saasgrowth"]),
          cta: "Link in bio to test the intake form.",
        },
      });
    }

    // 9. 3 PostMetricSnapshot rows for the published YouTube Short
    const existingMetricCount = await tx.postMetricSnapshot.count({
      where: { tenantId, scheduledPostId: publishedShort.id },
    });
    if (existingMetricCount === 0) {
      const metricSeeds = [
        {
          views: 1240,
          likes: 94,
          comments: 11,
          shares: 18,
          saves: 26,
          avgWatchSec: 34.2,
          capturedAt: daysFromNow(-2, 16),
          notes: "24h YouTube Shorts sync",
        },
        {
          views: 3180,
          likes: 248,
          comments: 29,
          shares: 47,
          saves: 64,
          avgWatchSec: 36.8,
          capturedAt: daysFromNow(-1, 16),
          notes: "48h YouTube Shorts sync",
        },
        {
          views: 5420,
          likes: 432,
          comments: 46,
          shares: 84,
          saves: 119,
          avgWatchSec: 38.1,
          capturedAt: hoursAgo(3),
          notes: "72h YouTube Shorts sync",
        },
      ];

      for (const m of metricSeeds) {
        const engagementRate =
          (m.likes + m.comments + m.shares + m.saves) / Math.max(m.views, 1);
        await tx.postMetricSnapshot.create({
          data: {
            tenantId,
            scheduledPostId: publishedShort.id,
            platform: "youtube_shorts",
            source: "youtube_api",
            views: m.views,
            likes: m.likes,
            comments: m.comments,
            shares: m.shares,
            saves: m.saves,
            avgWatchSec: m.avgWatchSec,
            engagementRate: Number(engagementRate.toFixed(4)),
            notes: m.notes,
            capturedAt: m.capturedAt,
          },
        });
      }
    }
  });

  console.log(`Seeded MSBP Marketing workspace (${workspace.id}) successfully.`);
}

main()
  .catch((error) => {
    console.error("Failed to seed database:", error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
