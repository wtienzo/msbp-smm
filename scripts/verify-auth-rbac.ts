import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { prisma, withTenantRls } from "@/lib/prisma";
import {
  SESSION_COOKIE_NAME,
  hashPassword,
  isDemoModeEnabled,
  requireWorkspaceAuth,
  signSessionToken,
} from "@/lib/smm/auth";
import { POST as loginPost } from "@/app/api/v1/auth/login/route";
import { GET as meGet } from "@/app/api/v1/auth/me/route";
import { POST as switchWorkspacePost } from "@/app/api/v1/workspaces/switch/route";
import { POST as createWorkspacePost } from "@/app/api/v1/workspaces/route";
import { GET as listUsersGet, POST as createUserPost } from "@/app/api/v1/users/route";
import { PATCH as patchUser } from "@/app/api/v1/users/[id]/route";
import { publishSmmEvent } from "@/lib/smm/event-bus";
import { proxy } from "@/proxy";

async function main() {
  let wsBId: string | null = null;
  let wsCreatedId: string | null = null;
  let wsAId: string | null = null;
  const testEmail = `rbac-multi-ws-${Date.now()}@msbp-smm.io`;
  const testPassword = "RbacTestPassword2026!";

  try {
    const wsA = await prisma.workspace.findUnique({
      where: { slug: "msbp-marketing" },
    });
    assert.ok(wsA, 'Expected seeded workspace with slug "msbp-marketing"');
    wsAId = wsA.id;

    // Seed an ephemeral Workspace B and a multi-workspace user:
    // viewer in Workspace A, workspace_admin in Workspace B
    const wsBSlug = `rbac-verify-ws-b-${Date.now()}`;
    const wsB = await prisma.workspace.create({
      data: {
        name: "RBAC Verify Workspace B",
        slug: wsBSlug,
        brandVoice: "Bold",
        brandContext: "Ephemeral workspace for multi-workspace RBAC verification.",
        targetAudience: "Verification suite",
        timezone: "America/New_York",
        status: "active",
      },
    });
    wsBId = wsB.id;

    const passwordHash = hashPassword(testPassword);

    const userInWsA = await withTenantRls(wsA.id, (tx) =>
      tx.workspaceUser.create({
        data: {
          tenantId: wsA.id,
          email: testEmail,
          passwordHash,
          firstName: "Jordan",
          lastName: "Taylor",
          roleName: "viewer",
          isActive: true,
        },
      })
    );

    await withTenantRls(wsB.id, (tx) =>
      tx.workspaceUser.create({
        data: {
          tenantId: wsB.id,
          email: testEmail,
          passwordHash,
          firstName: "Jordan",
          lastName: "Taylor",
          roleName: "workspace_admin",
          isActive: true,
        },
      })
    );

    // -------------------------------------------------------------------------
    // Assertion 1: Unauthenticated request to requireWorkspaceAuth -> 401 ERR-4010
    // -------------------------------------------------------------------------
    const unauthReq = new NextRequest("http://localhost:3000/api/v1/workspaces");
    const unauthResult = await requireWorkspaceAuth(unauthReq);
    assert.equal(unauthResult.ok, false, "Expected unauthenticated request to fail");
    assert.equal(unauthResult.response.status, 401);
    assert.equal(
      unauthResult.response.headers.get("content-type")?.includes("application/problem+json"),
      true,
      "Expected RFC 7807 application/problem+json content-type"
    );
    const unauthBody = (await unauthResult.response.json()) as {
      code?: string;
      status?: number;
      type?: string;
    };
    assert.equal(unauthBody.code, "ERR-4010");
    assert.equal(unauthBody.status, 401);
    console.log("  [PASS] Check 1/5: Unauthenticated requireWorkspaceAuth returns 401 ERR-4010");

    // -------------------------------------------------------------------------
    // Assertion 2: Explicit X-Tenant-ID mismatching session.tenant_id -> 403 ERR-4030
    // -------------------------------------------------------------------------
    const wsAAdminToken = signSessionToken({
      sub: "admin-sub-test",
      email: "admin@msbp-smm.io",
      name: "Alex Rivera",
      role: "workspace_admin",
      tenant_id: wsA.id,
    });
    const mismatchReq = new NextRequest("http://localhost:3000/api/v1/workspaces/current", {
      headers: {
        authorization: `Bearer ${wsAAdminToken}`,
        "x-tenant-id": wsB.id,
      },
    });
    const mismatchResult = await requireWorkspaceAuth(mismatchReq);
    assert.equal(mismatchResult.ok, false, "Expected X-Tenant-ID mismatch to fail closed");
    assert.equal(mismatchResult.response.status, 403);
    const mismatchBody = (await mismatchResult.response.json()) as { code?: string };
    assert.equal(mismatchBody.code, "ERR-4030");
    console.log("  [PASS] Check 2/5: Explicit X-Tenant-ID mismatch returns 403 ERR-4030");

    // -------------------------------------------------------------------------
    // Assertion 3: Multi-workspace RBAC switch (viewer in WS A -> workspace_admin in WS B)
    // -------------------------------------------------------------------------
    // First verify multi-workspace login prompts for workspace selection without cookie
    const multiLoginReq = new NextRequest("http://localhost:3000/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    const multiLoginRes = await loginPost(multiLoginReq);
    assert.equal(multiLoginRes.status, 200);
    const multiLoginData = (await multiLoginRes.json()) as {
      requiresWorkspaceSelection?: boolean;
      workspaces?: Array<{ id: string; slug: string; name: string }>;
    };
    assert.equal(multiLoginData.requiresWorkspaceSelection, true);
    assert.ok(
      (multiLoginData.workspaces?.length ?? 0) >= 2,
      "Expected at least 2 workspaces in multi-workspace selection payload"
    );
    assert.equal(
      multiLoginRes.cookies.get(SESSION_COOKIE_NAME),
      undefined,
      "Must not issue smm_session cookie before workspace selection"
    );

    const viewerWsAToken = signSessionToken({
      sub: userInWsA.id,
      email: testEmail,
      name: "Jordan Taylor",
      role: "viewer",
      tenant_id: wsA.id,
    });

    const viewerMarketerReq = new NextRequest("http://localhost:3000/api/v1/campaigns", {
      headers: { authorization: `Bearer ${viewerWsAToken}` },
    });
    const viewerMarketerRes = await requireWorkspaceAuth(viewerMarketerReq, {
      roles: ["workspace_admin", "marketer"],
    });
    assert.equal(viewerMarketerRes.ok, false, "Viewer in WS A must be blocked on marketer routes");
    assert.equal(viewerMarketerRes.response.status, 403);
    assert.equal(((await viewerMarketerRes.response.json()) as { code?: string }).code, "ERR-4030");

    const viewerAdminReq = new NextRequest("http://localhost:3000/api/v1/users", {
      headers: { authorization: `Bearer ${viewerWsAToken}` },
    });
    const viewerAdminRes = await requireWorkspaceAuth(viewerAdminReq, {
      roles: ["workspace_admin"],
    });
    assert.equal(viewerAdminRes.ok, false, "Viewer in WS A must be blocked on admin routes");
    assert.equal(viewerAdminRes.response.status, 403);
    assert.equal(((await viewerAdminRes.response.json()) as { code?: string }).code, "ERR-4030");

    // Switch to Workspace B where same email has role="workspace_admin"
    const switchReq = new NextRequest("http://localhost:3000/api/v1/workspaces/switch", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${viewerWsAToken}`,
      },
      body: JSON.stringify({ workspaceId: wsB.id }),
    });
    const switchRes = await switchWorkspacePost(switchReq);
    assert.equal(switchRes.status, 200, "Workspace switch to Workspace B should succeed");
    const switchData = (await switchRes.json()) as {
      token: string;
      user: { role: string; tenant_id: string };
    };
    assert.equal(switchData.user.role, "workspace_admin");
    assert.equal(switchData.user.tenant_id, wsB.id);

    const wsBAdminReq = new NextRequest("http://localhost:3000/api/v1/users", {
      headers: { authorization: `Bearer ${switchData.token}` },
    });
    const wsBAdminRes = await requireWorkspaceAuth(wsBAdminReq, {
      roles: ["workspace_admin"],
    });
    assert.equal(wsBAdminRes.ok, true, "Switched Workspace B admin should pass admin route");
    assert.equal(wsBAdminRes.tenantId, wsB.id);
    assert.equal(wsBAdminRes.session.role, "workspace_admin");
    console.log(
      "  [PASS] Check 3/5: Viewer in WS A blocked (403 ERR-4030); after switch to WS B (workspace_admin) admin route succeeds"
    );

    // -------------------------------------------------------------------------
    // Assertion 4: role="marketer" passes marketer routes & gets 403 ERR-4030 on admin routes
    // -------------------------------------------------------------------------
    const marketerToken = signSessionToken({
      sub: "marketer-sub-test",
      email: "marketer@msbp-smm.io",
      name: "Maya Chen",
      role: "marketer",
      tenant_id: wsA.id,
    });
    const marketerAllowedReq = new NextRequest("http://localhost:3000/api/v1/campaigns", {
      headers: { authorization: `Bearer ${marketerToken}` },
    });
    const marketerAllowedRes = await requireWorkspaceAuth(marketerAllowedReq, {
      roles: ["workspace_admin", "marketer"],
    });
    assert.equal(marketerAllowedRes.ok, true, "Marketer should succeed on marketer routes");

    const marketerBlockedReq = new NextRequest("http://localhost:3000/api/v1/users", {
      headers: { authorization: `Bearer ${marketerToken}` },
    });
    const marketerBlockedRes = await listUsersGet(marketerBlockedReq);
    assert.equal(marketerBlockedRes.status, 403, "Marketer must get 403 on GET /api/v1/users");
    assert.equal(((await marketerBlockedRes.json()) as { code?: string }).code, "ERR-4030");
    console.log(
      "  [PASS] Check 4/5: Marketer passes marketer routes and gets 403 ERR-4030 on workspace_admin routes"
    );

    // -------------------------------------------------------------------------
    // Assertion 5: isDemoModeEnabled() returns false when NODE_ENV="production" and NEXT_PUBLIC_DEMO_MODE unset
    // -------------------------------------------------------------------------
    const prevNodeEnv = process.env.NODE_ENV;
    const prevDemoMode = process.env.NEXT_PUBLIC_DEMO_MODE;
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      delete process.env.NEXT_PUBLIC_DEMO_MODE;
      assert.equal(
        isDemoModeEnabled(),
        false,
        'Expected isDemoModeEnabled() to return false when NODE_ENV="production" and NEXT_PUBLIC_DEMO_MODE is unset'
      );

      process.env.NEXT_PUBLIC_DEMO_MODE = "true";
      assert.equal(
        isDemoModeEnabled(),
        true,
        'Expected isDemoModeEnabled() to return true when NEXT_PUBLIC_DEMO_MODE="true"'
      );
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
      if (prevDemoMode === undefined) {
        delete process.env.NEXT_PUBLIC_DEMO_MODE;
      } else {
        process.env.NEXT_PUBLIC_DEMO_MODE = prevDemoMode;
      }
    }
    console.log(
      '  [PASS] Check 5/5: isDemoModeEnabled() returns false in production when NEXT_PUBLIC_DEMO_MODE is unset'
    );

    // -------------------------------------------------------------------------
    // Bonus verification: Seeded login, /auth/me, workspace creation seeding, users CRUD, event bus, and proxy
    // -------------------------------------------------------------------------
    const seededLoginRes = await loginPost(
      new NextRequest("http://localhost:3000/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "admin@msbp-smm.io",
          password: "SmmDemo2026!",
        }),
      })
    );
    assert.equal(seededLoginRes.status, 200, "Seeded admin login should succeed");
    assert.ok(seededLoginRes.cookies.get(SESSION_COOKIE_NAME)?.value, "Expected smm_session cookie");
    const seededLoginBody = (await seededLoginRes.json()) as { token: string };

    const meRes = await meGet(
      new NextRequest("http://localhost:3000/api/v1/auth/me", {
        headers: { authorization: `Bearer ${seededLoginBody.token}` },
      })
    );
    assert.equal(meRes.status, 200);

    const createWsSlug = `created-ws-verify-${Date.now()}`;
    const createWsReq = new NextRequest("http://localhost:3000/api/v1/workspaces", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${switchData.token}`,
      },
      body: JSON.stringify({
        name: "Created Verify Workspace",
        slug: createWsSlug,
        brandVoice: "Direct",
      }),
    });
    const createWsRes = await createWorkspacePost(createWsReq);
    assert.equal(createWsRes.status, 201, "Expected POST /api/v1/workspaces to return 201");
    const createdWsBody = (await createWsRes.json()) as {
      workspace: { id: string; slug: string };
      categoriesSeeded: number;
    };
    wsCreatedId = createdWsBody.workspace.id;
    assert.equal(createdWsBody.categoriesSeeded, 6);
    const seededCats = await withTenantRls(wsCreatedId, (tx) => tx.trendCategory.findMany());
    assert.equal(seededCats.length, 6, "Expected 6 default TrendCategory rows seeded");

    // Teammate creation (one-time initialPassword) + role update/deactivation in Workspace B
    const createdUserRes = await createUserPost(
      new NextRequest("http://localhost:3000/api/v1/users", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${switchData.token}`,
        },
        body: JSON.stringify({
          email: `teammate-${Date.now()}@msbp-smm.io`,
          firstName: "Sam",
          lastName: "Lee",
          roleName: "marketer",
        }),
      })
    );
    assert.equal(createdUserRes.status, 201);
    const createdUserBody = (await createdUserRes.json()) as {
      user: { id: string; roleName: string };
      initialPassword?: string;
    };
    assert.ok(createdUserBody.initialPassword, "Expected auto-generated one-time initialPassword");

    const patchUserRes = await patchUser(
      new NextRequest(`http://localhost:3000/api/v1/users/${createdUserBody.user.id}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${switchData.token}`,
        },
        body: JSON.stringify({ roleName: "viewer", isActive: false }),
      }),
      { params: Promise.resolve({ id: createdUserBody.user.id }) }
    );
    assert.equal(patchUserRes.status, 200);
    const patchedUserBody = (await patchUserRes.json()) as {
      user: { roleName: string; isActive: boolean };
    };
    assert.equal(patchedUserBody.user.roleName, "viewer");
    assert.equal(patchedUserBody.user.isActive, false);

    await publishSmmEvent({
      tenantId: wsB.id,
      eventType: "smm.trend.detected.v1",
      payload: { test: true },
    });
    const eventCount = await withTenantRls(wsB.id, (tx) =>
      tx.smmDomainEvent.count({ where: { tenantId: wsB.id } })
    );
    assert.equal(eventCount, 1, "Expected SmmDomainEvent persisted under RLS");

    const proxyUnauthRes = proxy(new NextRequest("http://localhost:3000/trends"));
    assert.equal(proxyUnauthRes.status, 307);
    assert.ok(
      proxyUnauthRes.headers.get("location")?.includes("/login?next=%2Ftrends"),
      "Expected proxy to redirect unauthenticated workspace page to /login?next=..."
    );
    const proxyPublicRes = proxy(new NextRequest("http://localhost:3000/login"));
    assert.equal(proxyPublicRes.status, 200);
    console.log(
      "  [PASS] Bonus: Seeded login, /auth/me, workspace creation (6 categories), users CRUD, SmmDomainEvent outbox, and proxy verified"
    );
  } finally {
    if (wsAId) {
      await withTenantRls(wsAId, (tx) =>
        tx.workspaceUser.deleteMany({ where: { tenantId: wsAId!, email: testEmail } })
      ).catch(() => {});
    }
    if (wsBId) {
      await withTenantRls(wsBId, async (tx) => {
        await tx.smmDomainEvent.deleteMany({ where: { tenantId: wsBId! } });
        await tx.workspaceUser.deleteMany({ where: { tenantId: wsBId! } });
      }).catch(() => {});
      await prisma.workspace.delete({ where: { id: wsBId } }).catch(() => {});
    }
    if (wsCreatedId) {
      await withTenantRls(wsCreatedId, async (tx) => {
        await tx.trendCategory.deleteMany({ where: { tenantId: wsCreatedId! } });
        await tx.workspaceUser.deleteMany({ where: { tenantId: wsCreatedId! } });
      }).catch(() => {});
      await prisma.workspace.delete({ where: { id: wsCreatedId } }).catch(() => {});
    }
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("  [FAIL] Auth & RBAC verification failed:", err);
  process.exit(1);
});
