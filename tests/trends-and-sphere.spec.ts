import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";

const ADMIN_EMAIL = "admin@msbp-smm.io";
const ADMIN_PASSWORD = "SmmDemo2026!";

const TEST_WATCH_TAG = "testvertical";
const TEST_TREND_TITLE = "Vertical hook pacing benchmark for local service demos";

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

test.describe("Trend & Hashtag Radar UI (/trends) and 3D Tag Cloud Sphere", () => {
  test.beforeAll(async () => {
    const prisma = new PrismaClient();
    try {
      const workspace = await prisma.workspace.findUnique({
        where: { slug: "msbp-marketing" },
        select: { id: true },
      });
      if (workspace) {
        await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.tenant_id', ${workspace.id}, true)`;
          await tx.trackedHashtag.deleteMany({
            where: { tenantId: workspace.id, tag: TEST_WATCH_TAG },
          });
          await tx.trendSignal.deleteMany({
            where: { tenantId: workspace.id, title: TEST_TREND_TITLE },
          });
        });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  test.afterAll(async () => {
    const prisma = new PrismaClient();
    try {
      const workspace = await prisma.workspace.findUnique({
        where: { slug: "msbp-marketing" },
        select: { id: true },
      });
      if (workspace) {
        await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.tenant_id', ${workspace.id}, true)`;
          await tx.trackedHashtag.deleteMany({
            where: { tenantId: workspace.id, tag: TEST_WATCH_TAG },
          });
          await tx.trendSignal.deleteMany({
            where: { tenantId: workspace.id, title: TEST_TREND_TITLE },
          });
        });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  test("renders General trends, Category trends, manual trend capture, and /studio deep-links", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachRuntimeErrorCollectors(page);

    await signInAsAdmin(page);

    await page
      .getByRole("navigation", { name: /primary navigation/i })
      .getByRole("link", { name: /^trend radar$/i })
      .click();

    await expect(page).toHaveURL(/\/trends$/);
    await expect(
      page.getByRole("heading", { name: /trend & hashtag radar/i })
    ).toBeVisible();

    const tablist = page.getByRole("tablist", { name: /trend radar views/i });
    const generalTab = tablist.getByRole("tab", { name: /^general trends$/i });
    const categoryTab = tablist.getByRole("tab", {
      name: /^category trends$/i,
    });
    const hashtagsTab = tablist.getByRole("tab", { name: /^hashtags$/i });

    await expect(generalTab).toBeVisible();
    await expect(categoryTab).toBeVisible();
    await expect(hashtagsTab).toBeVisible();
    await expect(generalTab).toHaveAttribute("aria-selected", "true");

    // Seeded general trend is visible and links cleanly to /studio?trendId=...
    await expect(
      page.getByText(/free ai workflow stacks for solo operators/i)
    ).toBeVisible();

    const ideaLinks = page.getByRole("link", {
      name: /generate ai post ideas/i,
    });
    await expect(ideaLinks.first()).toBeVisible();
    await expect(ideaLinks.first()).toHaveAttribute(
      "href",
      /^\/studio\?trendId=[a-zA-Z0-9_-]+$/
    );

    // Switch to Category trends and filter by workspace category pills
    await categoryTab.click();
    await expect(categoryTab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByLabel(/search trend signals/i)).toBeVisible();

    const restaurantsPill = page.getByRole("button", {
      name: /^restaurants/i,
    });
    await expect(restaurantsPill).toBeVisible();
    await restaurantsPill.click();

    await expect(
      page.getByText(/how independent restaurants cut weekend no-shows/i)
    ).toBeVisible();

    // Capture a manual trend via drawer
    await page.getByRole("button", { name: /\+ capture trend/i }).click();
    const captureDialog = page.getByRole("dialog", {
      name: /capture trend signal/i,
    });
    await expect(captureDialog).toBeVisible();

    await captureDialog.getByLabel(/^trend title$/i).fill(TEST_TREND_TITLE);
    await captureDialog
      .getByLabel(/^summary$/i)
      .fill("Three-second visual proof clips consistently beat talking-head intros.");
    await captureDialog
      .getByLabel(/^hashtags \(comma-separated\)$/i)
      .fill("#smallbusiness, #verticalvideo");
    await captureDialog
      .getByRole("button", { name: /^save trend signal$/i })
      .click();

    await expect(captureDialog).toBeHidden();
    await generalTab.click();
    await expect(
      page.getByRole("heading", { name: TEST_TREND_TITLE })
    ).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("renders Interactive 3D Tag Cloud Sphere, Cluster Inspector, Table view toggle, + Watch hashtag, and /studio cluster handoff", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachRuntimeErrorCollectors(page);

    await signInAsAdmin(page);
    await page.goto("/trends");

    await expect(
      page.getByRole("heading", { name: /trend & hashtag radar/i })
    ).toBeVisible();

    // Open Hashtags tab (defaults to 3D Tag Cloud sphere)
    const hashtagsTab = page
      .getByRole("tablist", { name: /trend radar views/i })
      .getByRole("tab", { name: /^hashtags$/i });
    await hashtagsTab.click();
    await expect(hashtagsTab).toHaveAttribute("aria-selected", "true");

    // Verify 3D Tag Cloud Sphere canvas renders with non-zero dimensions
    const sphereCanvas = page.locator(
      'canvas[aria-label*="3D hashtag co-occurrence sphere"]'
    );
    await expect(sphereCanvas).toBeVisible();
    const box = await sphereCanvas.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(200);
    expect(box!.height).toBeGreaterThan(200);

    // Verify sphere controls work
    const showAllLinks = page.getByLabel(/show all links/i);
    await expect(showAllLinks).toBeVisible();
    await showAllLinks.check();
    await expect(showAllLinks).toBeChecked();

    const pauseOrResume = page.getByRole("button", {
      name: /(pause spin|resume spin)/i,
    });
    await expect(pauseOrResume).toBeVisible();
    await pauseOrResume.click();

    const resetView = page.getByRole("button", { name: /^reset$/i });
    await expect(resetView).toBeVisible();
    await resetView.click();

    // Verify Cluster Inspector shows connected co-occurring hashtags & 5-tag bundle
    const inspector = page.getByRole("complementary", {
      name: /cluster inspector/i,
    });
    await expect(inspector).toBeVisible();
    await expect(
      inspector.getByText(/connected hashtags \(used together\)/i)
    ).toBeVisible();
    await expect(inspector.getByText(/paired in \d+/i).first()).toBeVisible();
    await expect(
      inspector.getByText(/recommended 5-tag platform bundle/i)
    ).toBeVisible();

    // Verify "Generate AI post with this cluster" link carries hashtagId + cluster query params
    const clusterCta = inspector.getByRole("link", {
      name: /generate ai post with this cluster/i,
    });
    await expect(clusterCta).toBeVisible();
    await expect(clusterCta).toHaveAttribute(
      "href",
      /^\/studio\?hashtagId=[a-zA-Z0-9_-]+&cluster=[a-zA-Z0-9_%,-]+$/
    );

    // Click a connected hashtag in the Cluster Inspector to pivot focus
    const connectedButtons = inspector.getByRole("button", {
      name: /select #[a-z0-9]+/i,
    });
    await expect(connectedButtons.first()).toBeVisible();
    await connectedButtons.first().click();

    // Toggle to Table view and verify accessible hashtag table renders
    await page.getByRole("button", { name: /^table view$/i }).click();
    const hashtagTable = page.getByRole("table", {
      name: /tracked hashtags/i,
    });
    await expect(hashtagTable).toBeVisible();
    await expect(
      hashtagTable.getByRole("cell", { name: /#smallbusiness/i })
    ).toBeVisible();

    // Add #testvertical via "+ Watch hashtag" drawer and verify it renders without reload errors
    await page.getByRole("button", { name: /\+ watch hashtag/i }).click();
    const watchDialog = page.getByRole("dialog", { name: /watch hashtag/i });
    await expect(watchDialog).toBeVisible();

    await watchDialog.getByLabel(/^hashtag$/i).fill(`#${TEST_WATCH_TAG}`);
    await watchDialog
      .getByLabel(/^notes \(optional\)$/i)
      .fill("Playwright smoke test vertical hashtag");
    await watchDialog
      .getByRole("button", { name: /^add to watchlist$/i })
      .click();

    await expect(watchDialog).toBeHidden();
    await expect(
      hashtagTable.getByRole("cell", { name: new RegExp(`#${TEST_WATCH_TAG}`, "i") })
    ).toBeVisible();

    // Switch back to 3D Tag Cloud sphere and confirm canvas remains healthy
    await page.getByRole("button", { name: /3d tag cloud sphere/i }).click();
    await expect(sphereCanvas).toBeVisible();
    await expect(
      inspector.getByRole("heading", { name: new RegExp(`#${TEST_WATCH_TAG}`, "i") })
    ).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("respects prefers-reduced-motion by defaulting 3D sphere spin to paused", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachRuntimeErrorCollectors(page);
    await page.emulateMedia({ reducedMotion: "reduce" });

    await signInAsAdmin(page);
    await page.goto("/trends");

    await page
      .getByRole("tablist", { name: /trend radar views/i })
      .getByRole("tab", { name: /^hashtags$/i })
      .click();

    const sphereCanvas = page.locator(
      'canvas[aria-label*="3D hashtag co-occurrence sphere"]'
    );
    await expect(sphereCanvas).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^resume spin$/i })
    ).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
