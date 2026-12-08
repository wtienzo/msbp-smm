import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";

const ADMIN_EMAIL = "admin@msbp-smm.io";
const ADMIN_PASSWORD = "SmmDemo2026!";

const TEST_CAMPAIGN_NAME = "Q3 Vertical Proof Sprint";
const EXPECTED_UTM_CAMPAIGN = "smm_q3_vertical_proof_sprint";
const TEST_BRIEF_TOPIC =
  "Three-second before-and-after booking turnaround for local salons";
const TEST_GDRIVE_URL =
  "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view";
const TEST_DROPBOX_URL =
  "https://www.dropbox.com/s/abc123/promo.mp4?dl=0";
const TEST_YOUTUBE_SHORTS_URL = "https://youtube.com/shorts/dQw4w9WgXcQ";

function attachRuntimeErrorCollectors(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });

  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });

  return { consoleErrors, pageErrors };
}

async function signInAsAdmin(page: Page) {
  await page.goto("/login");
  await expect(
    page.getByRole("heading", { name: /sign in to msbp social media manager/i })
  ).toBeVisible();

  await page.getByLabel(/work email/i).fill(ADMIN_EMAIL);
  await page.getByLabel(/^password$/i).fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: /^sign in$/i }).click();

  const continueButton = page.getByRole("button", {
    name: /continue to workspace/i,
  });
  const overviewHeading = page.getByRole("heading", {
    name: /command center/i,
  });

  await Promise.race([
    overviewHeading.waitFor({ state: "visible" }),
    continueButton.waitFor({ state: "visible" }),
  ]);

  if (await continueButton.isVisible()) {
    await page.getByRole("radio", { name: /msbp marketing/i }).check();
    await continueButton.click();
  }

  await expect(page).toHaveURL(/\/$/);
  await expect(overviewHeading).toBeVisible();
}

async function cleanupTestJourneyData() {
  const prisma = new PrismaClient();
  try {
    const workspace = await prisma.workspace.findUnique({
      where: { slug: "msbp-marketing" },
      select: { id: true },
    });
    if (!workspace) return;

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${workspace.id}, true)`;

      const campaigns = await tx.campaign.findMany({
        where: {
          tenantId: workspace.id,
          OR: [
            { name: TEST_CAMPAIGN_NAME },
            { utmCampaign: EXPECTED_UTM_CAMPAIGN },
          ],
        },
        select: { id: true },
      });
      const campaignIds = campaigns.map((c) => c.id);

      const posts = await tx.scheduledPost.findMany({
        where: {
          tenantId: workspace.id,
          OR: [
            ...(campaignIds.length > 0
              ? [{ campaignId: { in: campaignIds } }]
              : []),
            { externalPostUrl: TEST_YOUTUBE_SHORTS_URL },
          ],
        },
        select: { id: true, mediaAssetId: true, recommendationId: true },
      });

      const postIds = posts.map((p) => p.id);
      const mediaIds = posts
        .map((p) => p.mediaAssetId)
        .filter((id): id is string => Boolean(id));
      const recIds = posts
        .map((p) => p.recommendationId)
        .filter((id): id is string => Boolean(id));

      if (postIds.length > 0) {
        await tx.postMetricSnapshot.deleteMany({
          where: { tenantId: workspace.id, scheduledPostId: { in: postIds } },
        });
        await tx.scheduledPost.deleteMany({
          where: { tenantId: workspace.id, id: { in: postIds } },
        });
      }

      if (mediaIds.length > 0) {
        await tx.mediaAsset.deleteMany({
          where: { tenantId: workspace.id, id: { in: mediaIds } },
        });
      }

      await tx.mediaAsset.deleteMany({
        where: {
          tenantId: workspace.id,
          publicUrl: { in: [TEST_GDRIVE_URL, TEST_DROPBOX_URL] },
        },
      });

      if (recIds.length > 0 || campaignIds.length > 0) {
        await tx.postRecommendation.deleteMany({
          where: {
            tenantId: workspace.id,
            OR: [
              ...(recIds.length > 0 ? [{ id: { in: recIds } }] : []),
              ...(campaignIds.length > 0
                ? [{ campaignId: { in: campaignIds } }]
                : []),
            ],
          },
        });
      }

      if (campaignIds.length > 0) {
        await tx.campaign.deleteMany({
          where: { tenantId: workspace.id, id: { in: campaignIds } },
        });
      }
    });
  } finally {
    await prisma.$disconnect();
  }
}

test.describe("Full campaign workflow: /campaigns -> /studio -> /calendar -> /activity", () => {
  test.beforeEach(async () => {
    await cleanupTestJourneyData();
  });

  test.afterAll(async () => {
    await cleanupTestJourneyData();
  });

  test("completes full vertical video campaign journey end-to-end with zero runtime errors", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachRuntimeErrorCollectors(page);
    await signInAsAdmin(page);

    const nav = page.getByRole("navigation", { name: /primary navigation/i });

    // =========================================================================
    // STEP 1: Create a campaign in /campaigns & verify deterministic utm_campaign
    // =========================================================================
    await nav.getByRole("link", { name: /^campaigns$/i }).click();
    await expect(page).toHaveURL(/\/campaigns$/);
    await expect(
      page.getByRole("heading", { name: /^campaigns$/i })
    ).toBeVisible();

    await page.getByRole("button", { name: /\+ new campaign/i }).click();
    const campaignDialog = page.getByRole("dialog", {
      name: /create campaign/i,
    });
    await expect(campaignDialog).toBeVisible();

    await campaignDialog.getByLabel(/^campaign name$/i).fill(TEST_CAMPAIGN_NAME);
    await campaignDialog.getByLabel(/^goal$/i).selectOption("lead_gen");
    await campaignDialog
      .getByLabel(/^description$/i)
      .fill("Short-form vertical proof clips driving salon demo bookings.");
    await campaignDialog
      .getByRole("button", { name: /^create campaign$/i })
      .click();

    await expect(campaignDialog).toBeHidden();
    const campaignCard = page
      .locator("article")
      .filter({ hasText: TEST_CAMPAIGN_NAME })
      .first();
    await expect(campaignCard).toBeVisible();
    await expect(
      campaignCard.getByText(new RegExp(EXPECTED_UTM_CAMPAIGN, "i"))
    ).toBeVisible();

    // =========================================================================
    // STEP 2: Open /studio, generate vertical brief, inspect preview/guardrails/Higgsfield, Approve & Schedule
    // =========================================================================
    await nav.getByRole("link", { name: /^ai post studio$/i }).click();
    await expect(page).toHaveURL(/\/studio$/);
    await expect(
      page.getByRole("heading", { name: /^ai post studio$/i })
    ).toBeVisible();

    await page.getByLabel(/^campaign$/i).selectOption({ label: TEST_CAMPAIGN_NAME });
    await page.getByLabel(/^topic or angle$/i).fill(TEST_BRIEF_TOPIC);
    await page
      .getByRole("button", { name: /generate vertical video brief/i })
      .click();

    // Verify 9:16 storyboard preview, hashtag guardrail badge, and Phase 3 Higgsfield prompt
    const storyboard = page.getByRole("region", {
      name: /9:16 vertical storyboard preview/i,
    });
    await expect(storyboard).toBeVisible();
    await expect(storyboard.getByText(/safe zone/i)).toBeVisible();

    await expect(page.getByText(/2026 guardrail/i)).toBeVisible();

    const higgsfieldToggle = page.getByRole("button", {
      name: /higgsfield 9:16 scene prompt/i,
    });
    await expect(higgsfieldToggle).toBeVisible();
    await higgsfieldToggle.click();
    await expect(page.getByText(/aspect ratio: 9:16/i)).toBeVisible();

    // Edit generated brief title inline without clicking "Save edits" — Approve must persist it atomically
    const titleInput = page.getByLabel(/^brief title$/i);
    const originalTitle = await titleInput.inputValue();
    expect(originalTitle.trim().length).toBeGreaterThan(3);
    const briefTitle = `${originalTitle.trim().slice(0, 60)} — Verified Edit`;
    await titleInput.fill(briefTitle);

    // Approve brief in HITL review, verify inline edit survived, then schedule
    await page.getByRole("button", { name: /^approve$/i }).click();
    await expect(
      page.getByRole("button", { name: /^schedule post$/i })
    ).toBeEnabled();
    await expect(titleInput).toHaveValue(briefTitle);

    await page.getByRole("button", { name: /^schedule post$/i }).click();
    await expect(
      page.getByText(/scheduled to publishing calendar/i)
    ).toBeVisible();

    // =========================================================================
    // STEP 3: Open /calendar, open Assisted Publish Kit, attach Google Drive link, copy kit, mark published
    // =========================================================================
    await nav.getByRole("link", { name: /^calendar$/i }).click();
    await expect(page).toHaveURL(/\/calendar$/);
    await expect(
      page.getByRole("heading", { name: /calendar & publish kit/i })
    ).toBeVisible();

    await page.getByRole("button", { name: /^publish queue$/i }).click();
    const scheduledPostBtn = page
      .getByRole("button", { name: new RegExp(briefTitle.slice(0, 28).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") })
      .first();
    await expect(scheduledPostBtn).toBeVisible();
    await scheduledPostBtn.click();

    const publishDrawer = page.getByRole("dialog", {
      name: /ready to post/i,
    });
    await expect(publishDrawer).toBeVisible();

    // Attach Google Drive external viewer link + manual 9:16 confirmation
    await publishDrawer.getByLabel(/^video url$/i).fill(TEST_GDRIVE_URL);
    await publishDrawer
      .getByLabel(/confirm this video is vertical 9:16/i)
      .check();
    await publishDrawer
      .getByRole("button", { name: /^attach video link$/i })
      .click();

    const openExternalLink = publishDrawer.getByRole("link", {
      name: /open external video/i,
    });
    await expect(openExternalLink).toBeVisible();
    await expect(openExternalLink).toHaveAttribute("href", TEST_GDRIVE_URL);
    await expect(
      publishDrawer.getByText(/manual 9:16 confirmed/i)
    ).toBeVisible();
    // Viewer page links MUST NOT render a broken <video> player
    await expect(publishDrawer.locator("video")).toHaveCount(0);

    // Replace with a Dropbox share link ending in .mp4?dl=0 — must ALSO render as external viewer link, never <video>
    await publishDrawer
      .getByRole("button", { name: /^replace video$/i })
      .click();
    await publishDrawer.getByLabel(/^video url$/i).fill(TEST_DROPBOX_URL);
    await publishDrawer
      .getByLabel(/confirm this video is vertical 9:16/i)
      .check();
    await publishDrawer
      .getByRole("button", { name: /^attach video link$/i })
      .click();

    await expect(openExternalLink).toBeVisible();
    await expect(openExternalLink).toHaveAttribute("href", TEST_DROPBOX_URL);
    await expect(
      publishDrawer.getByText(/manual 9:16 confirmed/i)
    ).toBeVisible();
    await expect(publishDrawer.locator("video")).toHaveCount(0);

    // Copy caption & hashtags
    await publishDrawer.getByRole("button", { name: /^copy caption$/i }).click();
    await publishDrawer
      .getByRole("button", { name: /^copy hashtags$/i })
      .click();

    // Mark as published with live YouTube Shorts URL
    await publishDrawer
      .getByLabel(/^published post url$/i)
      .fill(TEST_YOUTUBE_SHORTS_URL);
    await publishDrawer
      .getByRole("button", { name: /^mark published$/i })
      .click();

    await expect(
      publishDrawer.getByRole("link", { name: /view live post/i })
    ).toBeVisible();
    await publishDrawer.getByRole("button", { name: /close drawer/i }).click();
    await expect(publishDrawer).toBeHidden();

    // =========================================================================
    // STEP 4: Open /activity, log snapshot, import 1-row CSV, run AI retrospective, verify updated metrics
    // =========================================================================
    await nav.getByRole("link", { name: /^post activity$/i }).click();
    await expect(page).toHaveURL(/\/activity$/);
    await expect(
      page.getByRole("heading", { name: /post activity & analytics/i })
    ).toBeVisible();

    // Log a manual metrics snapshot
    await page.getByRole("button", { name: /^log metrics$/i }).click();
    const metricsDialog = page.getByRole("dialog", {
      name: /log metrics snapshot/i,
    });
    await expect(metricsDialog).toBeVisible();

    await metricsDialog
      .getByLabel(/^video post$/i)
      .selectOption({ label: `${briefTitle} (YouTube Shorts)` });
    // Switching to a newly published post with no snapshots must reset prior post's counts
    await expect(metricsDialog.getByLabel(/^views$/i)).toHaveValue("");
    await metricsDialog.getByLabel(/^views$/i).fill("1200");
    await metricsDialog.getByLabel(/^likes$/i).fill("84");
    await metricsDialog.getByLabel(/^comments$/i).fill("12");
    await metricsDialog.getByLabel(/^shares$/i).fill("18");
    await metricsDialog.getByLabel(/^saves$/i).fill("6");
    await metricsDialog
      .getByRole("button", { name: /^save metrics snapshot$/i })
      .click();

    await expect(metricsDialog).toBeHidden();

    const activityRow = page
      .getByRole("row")
      .filter({ hasText: briefTitle })
      .first();
    await expect(activityRow).toBeVisible();
    await expect(activityRow).toContainText("1,200");

    // Upload a valid 1-row SMM CSV referencing the published YouTube Shorts post
    await page.getByRole("button", { name: /^import csv$/i }).click();
    const csvDialog = page.getByRole("dialog", {
      name: /import metrics csv/i,
    });
    await expect(csvDialog).toBeVisible();

    await expect(
      csvDialog.getByRole("link", { name: /download smm csv template/i })
    ).toHaveAttribute("href", "/api/v1/activity/csv-template");

    const futureCapturedAt = new Date(Date.now() + 60_000).toISOString();
    const csvContent = [
      "external_post_url,scheduled_post_id,views,likes,comments,shares,saves,avg_watch_sec,captured_at,notes",
      `${TEST_YOUTUBE_SHORTS_URL},,5000,400,50,30,20,38.4,${futureCapturedAt},72h CSV check`,
    ].join("\n");

    await csvDialog.getByLabel(/upload csv file/i).setInputFiles({
      name: "smm-metrics-test.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csvContent, "utf8"),
    });

    await csvDialog
      .getByRole("button", { name: /^import metrics csv$/i })
      .click();

    await expect(csvDialog.getByText(/imported 1 snapshot/i)).toBeVisible();
    await csvDialog.getByRole("button", { name: /close dialog/i }).click();
    await expect(csvDialog).toBeHidden();

    // Verify updated view count (5,000) & engagement rate (10.0%) in the table
    await expect(activityRow).toContainText("5,000");
    await expect(activityRow).toContainText("10.0%");

    // Run AI weekly retrospective
    await page
      .getByRole("button", { name: /generate fresh digest/i })
      .click();

    const retroPanel = page.getByRole("region", {
      name: /ai weekly retrospective/i,
    });
    await expect(retroPanel.getByText(/next week's focus/i)).toBeVisible();
    await expect(retroPanel.locator("ol li")).toHaveCount(3);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
