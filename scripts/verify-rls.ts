import assert from "node:assert/strict";
import {
  prisma,
  withTenantRls,
  withCronAdminRls,
  resolveLoginTenantIds,
} from "../src/lib/prisma";

function extractPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const err = error as {
    code?: string;
    meta?: { code?: string; message?: string };
    message?: string;
  };
  if (err.meta?.code) return err.meta.code;
  if (typeof err.message === "string") {
    const match = err.message.match(/\b(42501)\b/);
    if (match) return match[1];
  }
  if (typeof err.meta?.message === "string") {
    const match = err.meta.message.match(/\b(42501)\b/);
    if (match) return match[1];
  }
  return err.code;
}

async function main() {
  let wsBId: string | null = null;

  try {
    const roleRows = await prisma.$queryRaw<
      Array<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>
    >`
      SELECT current_user, rolsuper, rolbypassrls
      FROM pg_roles
      WHERE rolname = current_user
    `;
    const role = roleRows[0];
    assert.ok(role, "Failed to inspect current PostgreSQL role");
    assert.equal(
      role.rolsuper,
      false,
      `RLS verification must run as non-superuser (smm_app), got superuser "${role.current_user}"`
    );
    assert.equal(
      role.rolbypassrls,
      false,
      `RLS verification must run with NOBYPASSRLS (smm_app), got BYPASSRLS on "${role.current_user}"`
    );

    const wsA = await prisma.workspace.findUnique({
      where: { slug: "msbp-marketing" },
    });
    assert.ok(wsA, 'Expected seeded workspace with slug "msbp-marketing"');

    const wsB = await prisma.workspace.upsert({
      where: { slug: "rls-verify-ws-b" },
      update: { name: "RLS Isolation Test Workspace B" },
      create: {
        name: "RLS Isolation Test Workspace B",
        slug: "rls-verify-ws-b",
        brandVoice: "Direct",
        brandContext: "Ephemeral workspace used to verify PostgreSQL 16 RLS isolation.",
        targetAudience: "Security verification suite",
        timezone: "America/New_York",
      },
    });
    wsBId = wsB.id;

    await withTenantRls(wsB.id, async (tx) => {
      await tx.trendCategory.upsert({
        where: {
          tenantId_slug: {
            tenantId: wsB.id,
            slug: "rls-test-only",
          },
        },
        update: { name: "RLS Test Only" },
        create: {
          tenantId: wsB.id,
          slug: "rls-test-only",
          name: "RLS Test Only",
          description: "Tenant B isolated trend category",
          keywordsJson: JSON.stringify(["rls", "isolation"]),
        },
      });
    });

    // 1. Fail-closed outside withTenantRls
    const unscopedCategories = await prisma.trendCategory.findMany();
    assert.equal(
      unscopedCategories.length,
      0,
      `Expected 0 TrendCategory rows outside withTenantRls (fail-closed), got ${unscopedCategories.length}`
    );
    console.log("  [PASS] Check 1/4: Unscoped trendCategory.findMany() fails closed (0 rows)");

    // 2. Inside withTenantRls(wsA.id, ...), findMany() without WHERE returns only Workspace A rows
    const wsACategories = await withTenantRls(wsA.id, async () =>
      prisma.trendCategory.findMany()
    );
    assert.ok(
      wsACategories.length >= 6,
      `Expected at least 6 seeded TrendCategory rows for Workspace A, got ${wsACategories.length}`
    );
    assert.ok(
      wsACategories.every((cat) => cat.tenantId === wsA.id),
      "RLS leaked rows from another workspace into Workspace A transaction"
    );
    assert.equal(
      wsACategories.some((cat) => cat.tenantId === wsB.id),
      false,
      "Workspace B rows must never appear in Workspace A transaction"
    );
    console.log(
      `  [PASS] Check 2/4: withTenantRls(wsA.id) returned ${wsACategories.length} Workspace A rows and 0 Workspace B rows`
    );

    // 3. Inside withTenantRls(wsA.id, ...), inserting a Campaign with tenantId: wsB.id throws PG 42501
    let crossTenantError: unknown = null;
    try {
      await withTenantRls(wsA.id, async (tx) => {
        await tx.campaign.create({
          data: {
            tenantId: wsB.id,
            name: "Cross-tenant breach attempt",
            goal: "awareness",
            targetPlatformsJson: JSON.stringify(["youtube_shorts"]),
            utmCampaign: `smm_rls_breach_${Date.now()}`,
          },
        });
      });
    } catch (error) {
      crossTenantError = error;
    }
    assert.ok(
      crossTenantError,
      "Expected cross-tenant Campaign INSERT inside withTenantRls(wsA.id) to throw"
    );
    const pgCode = extractPgErrorCode(crossTenantError);
    assert.equal(
      pgCode,
      "42501",
      `Expected PostgreSQL RLS violation code "42501", got "${pgCode ?? "unknown"}" (${String(crossTenantError)})`
    );
    console.log('  [PASS] Check 3/4: Cross-tenant Campaign INSERT rejected with PostgreSQL 42501');

    // 4. resolveLoginTenantIds("admin@msbp-smm.io") returns [wsA.id] under smm_app without bypassing RLS
    const resolvedTenants = await resolveLoginTenantIds("admin@msbp-smm.io");
    assert.deepEqual(
      resolvedTenants,
      [wsA.id],
      `Expected resolveLoginTenantIds("admin@msbp-smm.io") to return [${wsA.id}], got ${JSON.stringify(resolvedTenants)}`
    );
    console.log("  [PASS] Check 4/4: resolveLoginTenantIds resolved Workspace A via SECURITY DEFINER");

    // 5. Phase 2 tables (SocialAccountConnection & InstagramHashtagQuota) enforce FORCE RLS under smm_app
    const unscopedSocial = await prisma.socialAccountConnection.findMany();
    const unscopedIgQuota = await prisma.instagramHashtagQuota.findMany();
    assert.equal(
      unscopedSocial.length,
      0,
      "Expected unscoped SocialAccountConnection.findMany() to fail closed (0 rows)"
    );
    assert.equal(
      unscopedIgQuota.length,
      0,
      "Expected unscoped InstagramHashtagQuota.findMany() to fail closed (0 rows)"
    );

    let crossTenantSocialErr: unknown = null;
    try {
      await withTenantRls(wsA.id, async (tx) => {
        await tx.socialAccountConnection.create({
          data: {
            tenantId: wsB.id,
            platform: "youtube_shorts",
            accountHandle: "@breach",
            status: "connected",
          },
        });
      });
    } catch (error) {
      crossTenantSocialErr = error;
    }
    assert.equal(
      extractPgErrorCode(crossTenantSocialErr),
      "42501",
      "Expected cross-tenant SocialAccountConnection INSERT to fail with PostgreSQL 42501"
    );

    let crossTenantIgErr: unknown = null;
    try {
      await withTenantRls(wsA.id, async (tx) => {
        await tx.instagramHashtagQuota.create({
          data: {
            tenantId: wsB.id,
            igAccountId: "ig_breach",
            normalizedTag: "smallbusiness",
            igHashtagId: "17841562498105353",
          },
        });
      });
    } catch (error) {
      crossTenantIgErr = error;
    }
    assert.equal(
      extractPgErrorCode(crossTenantIgErr),
      "42501",
      "Expected cross-tenant InstagramHashtagQuota INSERT to fail with PostgreSQL 42501"
    );
    console.log(
      "  [PASS] Check 5/5: SocialAccountConnection and InstagramHashtagQuota enforce FORCE RLS (42501)"
    );

    // Verify cron admin helper can read across both workspaces for scheduled daily refresh
    const allCronCategories = await withCronAdminRls(async (tx) =>
      tx.trendCategory.findMany({ select: { tenantId: true } })
    );
    const seenTenants = new Set(allCronCategories.map((c) => c.tenantId));
    assert.ok(
      seenTenants.has(wsA.id) && seenTenants.has(wsB.id),
      "Expected withCronAdminRls to see categories across both Workspace A and Workspace B"
    );
    console.log(
      `  [PASS] Bonus: withCronAdminRls scoped cross-tenant read verified (role=${role.current_user})`
    );
  } finally {
    if (wsBId) {
      await withTenantRls(wsBId, async (tx) => {
        await tx.instagramHashtagQuota.deleteMany({ where: { tenantId: wsBId! } });
        await tx.socialAccountConnection.deleteMany({ where: { tenantId: wsBId! } });
        await tx.trendCategory.deleteMany({ where: { tenantId: wsBId! } });
      }).catch(() => {});
      await prisma.workspace.delete({ where: { id: wsBId } }).catch(() => {});
    }
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("  [FAIL] RLS verification failed:", err);
  process.exit(1);
});
