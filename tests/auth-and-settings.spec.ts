import { PrismaClient } from "@prisma/client";
import { expect, test, type Page } from "@playwright/test";

const ADMIN_EMAIL = "admin@msbp-smm.io";
const ADMIN_PASSWORD = "SmmDemo2026!";

const runId = Date.now().toString(36);
const createdWorkspaceSlug = `niche-test-restaurants-${runId}`;
const createdViewerEmail = `viewer-${runId}@msbp-smm.io`;
const createdCategoryName = `Local Bakeries ${runId}`;
const updatedCategoryName = `Artisan Bakeries ${runId}`;
const createdCategorySlug = `local-bakeries-${runId}`;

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

  // If the account belongs to multiple workspaces, select MSBP Marketing.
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

test.describe("Auth, Workspace Shell, Command Center & Settings", () => {
  test.afterAll(async () => {
    const prisma = new PrismaClient();
    try {
      await prisma.workspace.deleteMany({
        where: { slug: createdWorkspaceSlug },
      });

      const msbpWorkspace = await prisma.workspace.findUnique({
        where: { slug: "msbp-marketing" },
        select: { id: true },
      });

      if (msbpWorkspace) {
        await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.tenant_id', ${msbpWorkspace.id}, true)`;
          await tx.workspaceUser.deleteMany({
            where: {
              tenantId: msbpWorkspace.id,
              email: createdViewerEmail,
            },
          });
          await tx.trendCategory.deleteMany({
            where: {
              tenantId: msbpWorkspace.id,
              slug: createdCategorySlug,
            },
          });
        });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  test("redirects unauthenticated visitors from / to /login", async ({ page }) => {
    const { consoleErrors, pageErrors } = attachRuntimeErrorCollectors(page);

    await page.goto("/");

    await expect(page).toHaveURL(/\/login$/);
    await expect(
      page.getByRole("heading", { name: /sign in to msbp social media manager/i })
    ).toBeVisible();
    await expect(page.getByLabel(/work email/i)).toBeVisible();
    await expect(page.getByLabel(/^password$/i)).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("signs in as workspace_admin and renders Command Center KPIs and workspace switcher", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachRuntimeErrorCollectors(page);

    await signInAsAdmin(page);

    const switcher = page.getByLabel(/active workspace/i);
    await expect(switcher).toBeVisible();
    await expect(switcher.locator("option:checked")).toContainText(
      "MSBP Marketing"
    );

    const nav = page.getByRole("navigation", { name: /primary navigation/i });
    await expect(nav.getByRole("link", { name: /^overview$/i })).toBeVisible();
    await expect(nav.getByRole("link", { name: /^trend radar$/i })).toBeVisible();
    await expect(
      nav.getByRole("link", { name: /^ai post studio$/i })
    ).toBeVisible();
    await expect(nav.getByRole("link", { name: /^campaigns$/i })).toBeVisible();
    await expect(nav.getByRole("link", { name: /^calendar$/i })).toBeVisible();
    await expect(
      nav.getByRole("link", { name: /^post activity$/i })
    ).toBeVisible();
    await expect(nav.getByRole("link", { name: /^settings$/i })).toBeVisible();

    // Verify Command Center KPI cards render
    await expect(page.getByText(/active trend signals/i)).toBeVisible();
    await expect(page.getByText(/pending ai drafts/i)).toBeVisible();
    await expect(page.getByText(/upcoming scheduled posts/i)).toBeVisible();
    await expect(page.getByText(/published views/i)).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("creates a second workspace, adds a viewer teammate, adds a custom trend category, and verifies roadmap cards in /settings", async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachRuntimeErrorCollectors(page);

    await signInAsAdmin(page);

    await page
      .getByRole("navigation", { name: /primary navigation/i })
      .getByRole("link", { name: /^settings$/i })
      .click();

    await expect(page).toHaveURL(/\/settings$/);
    await expect(
      page.getByRole("heading", { name: /workspace settings/i })
    ).toBeVisible();

    // 1. Create a second workspace ("Niche Test Restaurants")
    await page
      .getByLabel(/new workspace name/i)
      .fill("Niche Test Restaurants");
    await page
      .getByLabel(/workspace url slug/i)
      .fill(createdWorkspaceSlug);
    await page.getByRole("button", { name: /create workspace/i }).click();

    await expect(
      page.getByText(/workspace "niche test restaurants" created/i)
    ).toBeVisible();

    const switcher = page.getByLabel(/active workspace/i);
    await expect(
      switcher.locator("option", { hasText: "Niche Test Restaurants" })
    ).toHaveCount(1);

    // 2. Add a viewer teammate (auto-generated one-time initialPassword shown)
    await page.getByLabel(/teammate email/i).fill(createdViewerEmail);
    await page.getByLabel(/first name/i).fill("Jordan");
    await page.getByLabel(/last name/i).fill("Lee");
    await page.getByLabel(/teammate role/i).selectOption("viewer");
    await page.getByRole("button", { name: /add teammate/i }).click();

    await expect(
      page.getByText(/one-time temporary password/i)
    ).toBeVisible();
    await expect(
      page.getByRole("cell", { name: new RegExp(createdViewerEmail, "i") })
    ).toBeVisible();

    // 3. Add, edit, and delete a custom trend category (full CRUD)
    await page.getByLabel(/^category name$/i).fill(createdCategoryName);
    await page
      .getByLabel(/^category description$/i)
      .fill("Artisan sourdough, pastry drops, and morning cafe promos.");
    await page
      .getByLabel(/^keywords \(comma-separated\)$/i)
      .fill("local bakery, sourdough, morning coffee");
    await page
      .getByLabel(/^youtube category id \(optional\)$/i)
      .fill("26");
    await page
      .getByLabel(/^subreddits \(comma-separated, optional\)$/i)
      .fill("Baking, Coffee");
    await page.getByRole("button", { name: /add category/i }).click();

    await expect(
      page.getByText(createdCategoryName, { exact: true })
    ).toBeVisible();
    await expect(page.getByText("r/Baking", { exact: true })).toBeVisible();

    // Edit the newly created custom category
    await page
      .getByRole("button", { name: new RegExp(`edit ${createdCategoryName}`, "i") })
      .click();

    await page
      .getByLabel(/^edit category name$/i)
      .fill(updatedCategoryName);
    await page
      .getByLabel(/^edit category description$/i)
      .fill("Neighborhood bakeries, croissants, and weekend espresso specials.");
    await page
      .getByLabel(/^edit keywords \(comma-separated\)$/i)
      .fill("artisan bakery, croissants");
    await page
      .getByLabel(/^edit youtube category id \(optional\)$/i)
      .fill("22");
    await page
      .getByLabel(/^edit subreddits \(comma-separated, optional\)$/i)
      .fill("Breadit, Coffee");
    await page.getByRole("button", { name: /save category/i }).click();

    await expect(
      page.getByText(updatedCategoryName, { exact: true })
    ).toBeVisible();
    await expect(page.getByText("r/Breadit", { exact: true })).toBeVisible();
    await expect(page.getByText("artisan bakery", { exact: true })).toBeVisible();

    // Delete the edited custom category (with inline confirmation)
    await page
      .getByRole("button", {
        name: new RegExp(`delete ${updatedCategoryName}`, "i"),
      })
      .click();
    await page.getByRole("button", { name: /confirm delete/i }).click();

    await expect(
      page.getByText(updatedCategoryName, { exact: true })
    ).toHaveCount(0);

    // 4. Verify live integration health & Phase 2 / Phase 3 roadmap cards
    await expect(
      page.getByText("Gemini 2.5 Flash", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByText("YouTube Data API v3", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByText("Google Trends & News RSS", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByText("External URL + Cloudflare R2 storage", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", {
        name: /phase 2: direct auto-publishing oauth & instagram hashtag search/i,
      })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", {
        name: /phase 3: higgsfield ai video generation/i,
      })
    ).toBeVisible();

    // 5. Sign out cleanly back to /login
    await page.getByRole("button", { name: /sign out/i }).click();
    await expect(page).toHaveURL(/\/login$/);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
