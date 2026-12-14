import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";
import { hashPassword } from "../src/lib/smm/auth";

const ADMIN_EMAIL = "admin@msbp-smm.io";
const MARKETER_EMAIL = "marketer@msbp-smm.io";
const DEMO_PASSWORD = "SmmDemo2026!";

const runId = Date.now().toString(36);
const VIEWER_EMAIL = `phase2-viewer-${runId}@msbp-smm.io`;
const YT_POST_TITLE = `Phase2 YT Direct ${runId}`;
const TT_POST_TITLE = `Phase2 TikTok Draft ${runId}`;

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

async function signIn(page: Page, email: string, password = DEMO_PASSWORD) {
  await page.goto("/login");
  await expect(
    page.getByRole("heading", { name: /sign in to msbp social media manager/i })
  ).toBeVisible();

  await page.getByLabel(/work email/i).fill(email);
  await page.getByLabel(/^password$/i).fill(password);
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

test.describe.serial("Phase 2 Direct Auto-Publishing, OAuth Vault & Unified Metrics Sync", () => {
  test.beforeAll(async () => {
    const prisma = new PrismaClient();
    try {
      const ws = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.cron_admin', 'true', true)`;
        return tx.workspace.findUnique({
          where: { slug: "msbp-marketing" },
          select: { id: true },
        });
      });
      if (!ws) throw new Error("msbp-marketing workspace must be seeded");

      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${ws.id}, true)`;
        // Start with clean disconnected social accounts for deterministic test state
        await tx.socialAccountConnection.deleteMany({
          where: { tenantId: ws.id },
        });
        await tx.workspaceUser.upsert({
          where: {
            tenantId_email: { tenantId: ws.id, email: VIEWER_EMAIL },
          },
          create: {
            tenantId: ws.id,
            email: VIEWER_EMAIL,
            firstName: "Phase2",
            lastName: "Viewer",
            roleName: "viewer",
            passwordHash: hashPassword(DEMO_PASSWORD),
            isActive: true,
          },
          update: { isActive: true, roleName: "viewer" },
        });
      });
    } finally {
      await prisma.$disconnect();
    }
  });

  test.afterAll(async () => {
    const prisma = new PrismaClient();
    try {
      const ws = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.cron_admin', 'true', true)`;
        return tx.workspace.findUnique({
          where: { slug: "msbp-marketing" },
          select: { id: true },
        });
      });
      if (!ws) return;

      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${ws.id}, true)`;
        await tx.scheduledPost.deleteMany({
          where: {
            tenantId: ws.id,
            title: { in: [YT_POST_TITLE, TT_POST_TITLE] },
          },
        });
        await tx.socialAccountConnection.deleteMany({
          where: { tenantId: ws.id },
        });
        await tx.workspaceUser.deleteMany({
          where: { tenantId: ws.id, email: VIEWER_EMAIL },
        });
      });
    } finally {
      await prisma.$disconnect();
    }
  });

  test("workspace_admin connects YouTube & TikTok via sandbox OAuth, updates privacy, and disconnects/reconnects cleanly", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachRuntimeErrorCollectors(page);
    await signIn(page, ADMIN_EMAIL);

    await page.goto("/settings");
    const accountsSection = page.getByLabel("Connected social accounts");
    await expect(accountsSection).toBeVisible();
    await expect(
      accountsSection.getByRole("heading", { name: "YouTube Shorts" })
    ).toBeVisible();
    await expect(
      accountsSection.getByRole("heading", { name: "Instagram Reels" })
    ).toBeVisible();
    await expect(
      accountsSection.getByRole("heading", { name: "TikTok" })
    ).toBeVisible();

    // Connect YouTube Shorts via real OAuth start -> callback sandbox round-trip
    await accountsSection
      .getByRole("link", { name: /connect youtube/i })
      .click();
    await expect(page).toHaveURL(/\/settings\?connected=youtube_shorts/);
    await expect(
      accountsSection.getByText(/connected \(direct publish\)/i)
    ).toBeVisible();

    // Update YouTube default privacy to unlisted
    const privacySelect = accountsSection.getByLabel(
      /youtube default upload visibility/i
    );
    await privacySelect.selectOption("unlisted");
    await expect(
      accountsSection.getByText(/saved youtube shorts settings/i)
    ).toBeVisible();

    // Disconnect YouTube Shorts and reconnect cleanly
    await accountsSection
      .getByRole("button", { name: /disconnect youtube shorts/i })
      .click();
    await expect(
      accountsSection.getByText(/disconnected youtube shorts/i)
    ).toBeVisible();
    await expect(
      accountsSection.getByRole("link", { name: /connect youtube/i })
    ).toBeVisible();

    // Reconnect YouTube + Connect TikTok for subsequent marketer publish test
    await accountsSection
      .getByRole("link", { name: /connect youtube/i })
      .click();
    await expect(page).toHaveURL(/\/settings\?connected=youtube_shorts/);

    await accountsSection.getByRole("link", { name: /connect tiktok/i }).click();
    await expect(page).toHaveURL(/\/settings\?connected=tiktok/);
    await expect(
      accountsSection.getByText(/connected \(inbox draft\)/i)
    ).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("marketer sees read-only OAuth status, hits Media Delivery Gate on Drive link, publishes YT + TikTok draft, and syncs metrics", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachRuntimeErrorCollectors(page);
    // Fulfill mock CDN video bytes cleanly so <video preload="metadata"> never logs DNS errors offline
    await page.route("https://cdn.example.com/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "video/mp4",
        body: Buffer.from("00000018667479706d703432", "hex"),
      })
    );
    await signIn(page, MARKETER_EMAIL);

    // 1. Marketer cannot see Connect/Disconnect buttons in /settings
    await page.goto("/settings");
    const accountsSection = page.getByLabel("Connected social accounts");
    await expect(accountsSection).toBeVisible();
    await expect(
      accountsSection.getByText(/only workspace admins can connect/i)
    ).toBeVisible();
    await expect(
      accountsSection.getByRole("button", { name: /disconnect/i })
    ).toHaveCount(0);

    // 2. Calendar: Create a YouTube Shorts post, attach Google Drive link -> pre-flight warns & blocks Publish now
    await page.goto("/calendar");
    await page.getByRole("button", { name: /new scheduled post/i }).click();

    const createDialog = page.getByRole("dialog", {
      name: /new scheduled post/i,
    });
    await expect(createDialog).toBeVisible();
    await createDialog.getByLabel(/^platform$/i).selectOption("youtube_shorts");
    await createDialog.getByLabel(/post title/i).fill(YT_POST_TITLE);
    await createDialog
      .getByLabel(/^caption$/i)
      .fill("Phase 2 direct auto-publish test clip");
    await createDialog.getByRole("button", { name: /schedule post/i }).click();

    // Ready-to-Post drawer opens automatically
    const directControls = page.getByLabel("Direct auto-publish controls");
    await expect(directControls).toBeVisible();

    // Attach Google Drive viewer link first
    await page
      .getByLabel(/video url/i)
      .fill("https://drive.google.com/file/d/phase2demo123/view?usp=sharing");
    await page.getByRole("button", { name: /attach video link/i }).click();

    // Pre-flight must clearly block viewer links
    await expect(
      directControls.getByText(/viewer link not supported for direct api publish/i)
    ).toBeVisible();
    await expect(
      directControls.getByRole("button", { name: /publish now/i })
    ).toBeDisabled();

    // Replace with direct HTTPS .mp4 CDN URL
    await page.getByRole("button", { name: /replace video/i }).click();
    await page
      .getByLabel(/video url/i)
      .fill("https://cdn.example.com/videos/phase2-short.mp4");
    await page.getByRole("button", { name: /attach video link/i }).click();

    await expect(
      directControls.getByText(/direct https video url ready/i)
    ).toBeVisible();

    // Switch to Direct auto-publish and click Publish now
    await directControls
      .getByRole("button", { name: /direct auto-publish/i })
      .click();
    const publishNowBtn = directControls.getByRole("button", {
      name: /publish now/i,
    });
    await expect(publishNowBtn).toBeEnabled();
    await publishNowBtn.click();

    await expect(
      page.getByText(/published directly to youtube_shorts/i)
    ).toBeVisible();

    // Close drawer and create a TikTok post -> Delivered to TikTok Inbox
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /new scheduled post/i }).click();
    await expect(createDialog).toBeVisible();
    await createDialog.getByLabel(/^platform$/i).selectOption("tiktok");
    await createDialog.getByLabel(/post title/i).fill(TT_POST_TITLE);
    await createDialog
      .getByLabel(/^caption$/i)
      .fill("TikTok Inbox draft delivery test");
    await createDialog.getByRole("button", { name: /schedule post/i }).click();

    await expect(directControls).toBeVisible();
    await page
      .getByLabel(/video url/i)
      .fill("https://cdn.example.com/videos/phase2-tiktok.mp4");
    await page.getByRole("button", { name: /attach video link/i }).click();

    const sendInboxBtn = directControls.getByRole("button", {
      name: /send to tiktok inbox/i,
    });
    await expect(sendInboxBtn).toBeEnabled();
    await sendInboxBtn.click();
    await expect(
      directControls.getByText(/delivered to tiktok inbox/i)
    ).toBeVisible();

    // 3. Activity: Click Sync connected platforms and verify result pills
    await page.goto("/activity");
    await page
      .getByRole("button", { name: /sync connected platforms/i })
      .click();
    const syncPills = page.getByLabel("Connected platform sync results");
    await expect(syncPills).toBeVisible();
    await expect(syncPills.getByText(/youtube shorts:/i)).toBeVisible();
    await expect(syncPills.getByText(/tiktok:/i)).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("viewer role sees read-only views across /settings, /calendar, and /activity with zero Connect/Publish/Sync controls", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachRuntimeErrorCollectors(page);
    await signIn(page, VIEWER_EMAIL);

    // Settings
    await page.goto("/settings");
    const accountsSection = page.getByLabel("Connected social accounts");
    await expect(accountsSection).toBeVisible();
    await expect(
      accountsSection.getByRole("link", { name: /connect/i })
    ).toHaveCount(0);
    await expect(
      accountsSection.getByRole("button", { name: /disconnect/i })
    ).toHaveCount(0);

    // Calendar
    await page.goto("/calendar");
    await expect(page.getByText(/read-only viewer mode/i)).toBeVisible();
    await expect(
      page.getByRole("button", { name: /new scheduled post/i })
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /publish now/i })
    ).toHaveCount(0);

    // Activity
    await page.goto("/activity");
    await expect(page.getByText(/read-only viewer mode/i)).toBeVisible();
    await expect(
      page.getByRole("button", { name: /sync connected platforms/i })
    ).toHaveCount(0);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
