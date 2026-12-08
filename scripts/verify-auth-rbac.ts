import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { prisma, withTenantRls } from "@/lib/prisma";
import {
  SESSION_COOKIE_NAME,
  getSigningSecret,
  hashPassword,
  isDemoModeEnabled,
  isSecureRequest,
  requireWorkspaceAuth,
  signSessionToken,
  verifySessionToken,
} from "@/lib/smm/auth";
import { handleIdempotency } from "@/lib/smm/api-helpers";
import { POST as loginPost } from "@/app/api/v1/auth/login/route";
import { GET as meGet } from "@/app/api/v1/auth/me/route";
import { POST as switchWorkspacePost } from "@/app/api/v1/workspaces/switch/route";
import {
  GET as listWorkspacesGet,
  POST as createWorkspacePost,
} from "@/app/api/v1/workspaces/route";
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

    const seededAdminUser = await withTenantRls(wsA.id, (tx) =>
      tx.workspaceUser.findFirst({
        where: { tenantId: wsA.id, email: "admin@msbp-smm.io", isActive: true },
      })
    );
    assert.ok(seededAdminUser, "Expected seeded admin@msbp-smm.io in Workspace A");

    const seededMarketerUser = await withTenantRls(wsA.id, (tx) =>
      tx.workspaceUser.findFirst({
        where: { tenantId: wsA.id, email: "marketer@msbp-smm.io", isActive: true },
      })
    );
    assert.ok(seededMarketerUser, "Expected seeded marketer@msbp-smm.io in Workspace A");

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
    console.log("  [PASS] Check 1/11: Unauthenticated requireWorkspaceAuth returns 401 ERR-4010");

    // -------------------------------------------------------------------------
    // Assertion 2: Explicit X-Tenant-ID mismatching session.tenant_id -> 403 ERR-4030
    // -------------------------------------------------------------------------
    const wsAAdminToken = signSessionToken({
      sub: seededAdminUser.id,
      email: seededAdminUser.email,
      name: `${seededAdminUser.firstName} ${seededAdminUser.lastName}`.trim(),
      role: "workspace_admin",
      tenant_id: wsA.id,
      authorized_tenants: [wsA.id],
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
    console.log("  [PASS] Check 2/11: Explicit X-Tenant-ID mismatch returns 403 ERR-4030");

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

    const viewerLoginWsARes = await loginPost(
      new NextRequest("http://localhost:3000/api/v1/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: testEmail,
          password: testPassword,
          workspaceSlug: wsA.slug,
        }),
      })
    );
    assert.equal(viewerLoginWsARes.status, 200);
    const viewerWsAToken = (
      (await viewerLoginWsARes.json()) as { token: string }
    ).token;
    const viewerClaims = verifySessionToken(viewerWsAToken);
    assert.ok(viewerClaims, "Expected valid session token after WS A login");
    assert.equal(viewerClaims.sub, userInWsA.id);
    assert.equal(viewerClaims.authorized_tenants.includes(wsA.id), true);
    assert.equal(viewerClaims.authorized_tenants.includes(wsB.id), true);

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
      "  [PASS] Check 3/11: Viewer in WS A blocked (403 ERR-4030); after switch to WS B (workspace_admin) admin route succeeds"
    );

    // -------------------------------------------------------------------------
    // Assertion 4: role="marketer" passes marketer routes & gets 403 ERR-4030 on admin routes
    // -------------------------------------------------------------------------
    const marketerToken = signSessionToken({
      sub: seededMarketerUser.id,
      email: seededMarketerUser.email,
      name: `${seededMarketerUser.firstName} ${seededMarketerUser.lastName}`.trim(),
      role: "marketer",
      tenant_id: wsA.id,
      authorized_tenants: [wsA.id],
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
      "  [PASS] Check 4/11: Marketer passes marketer routes and gets 403 ERR-4030 on workspace_admin routes"
    );

    // -------------------------------------------------------------------------
    // Assertion 5: isDemoModeEnabled() & fail-closed production signing secret
    // -------------------------------------------------------------------------
    const prevNodeEnv = process.env.NODE_ENV;
    const prevDemoMode = process.env.NEXT_PUBLIC_DEMO_MODE;
    const prevSmmSecret = process.env.SMM_AUTH_SECRET;
    const prevMsbpSecret = process.env.MSBP_AUTH_SECRET;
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

      delete process.env.SMM_AUTH_SECRET;
      delete process.env.MSBP_AUTH_SECRET;
      assert.throws(
        () => getSigningSecret(),
        /at least 32 characters/i,
        "Expected getSigningSecret() to throw in production when secret is unset"
      );

      process.env.SMM_AUTH_SECRET = "too-short-secret";
      assert.throws(
        () => getSigningSecret(),
        /at least 32 characters/i,
        "Expected getSigningSecret() to throw in production when secret is < 32 chars"
      );
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
      if (prevDemoMode === undefined) {
        delete process.env.NEXT_PUBLIC_DEMO_MODE;
      } else {
        process.env.NEXT_PUBLIC_DEMO_MODE = prevDemoMode;
      }
      if (prevSmmSecret === undefined) {
        delete process.env.SMM_AUTH_SECRET;
      } else {
        process.env.SMM_AUTH_SECRET = prevSmmSecret;
      }
      if (prevMsbpSecret === undefined) {
        delete process.env.MSBP_AUTH_SECRET;
      } else {
        process.env.MSBP_AUTH_SECRET = prevMsbpSecret;
      }
    }
    console.log(
      "  [PASS] Check 5/11: isDemoModeEnabled() and fail-closed production getSigningSecret() verified"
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
    const createdWsCookie = createWsRes.cookies.get(SESSION_COOKIE_NAME)?.value;
    assert.ok(createdWsCookie, "POST /api/v1/workspaces must re-issue smm_session cookie");
    const createdWsBody = (await createWsRes.json()) as {
      workspace: { id: string; slug: string };
      categoriesSeeded: number;
      token?: string;
    };
    wsCreatedId = createdWsBody.workspace.id;
    assert.equal(createdWsBody.categoriesSeeded, 6);
    const seededCats = await withTenantRls(wsCreatedId, (tx) => tx.trendCategory.findMany());
    assert.equal(seededCats.length, 6, "Expected 6 default TrendCategory rows seeded");

    // Creator can immediately switch into the newly created workspace using re-issued session cookie
    const switchCreatedRes = await switchWorkspacePost(
      new NextRequest("http://localhost:3000/api/v1/workspaces/switch", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${createdWsCookie}`,
        },
        body: JSON.stringify({ workspaceId: wsCreatedId }),
      })
    );
    assert.equal(
      switchCreatedRes.status,
      200,
      "Creator must be able to immediately switch into newly created workspace via re-issued session cookie"
    );

    // Duplicate workspace slug returns 409 ERR-4090
    const dupWsRes = await createWorkspacePost(
      new NextRequest("http://localhost:3000/api/v1/workspaces", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${switchData.token}`,
        },
        body: JSON.stringify({
          name: "Duplicate Slug Workspace",
          slug: createWsSlug,
          brandVoice: "Direct",
        }),
      })
    );
    assert.equal(dupWsRes.status, 409);
    assert.equal(((await dupWsRes.json()) as { code?: string }).code, "ERR-4090");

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

    // -------------------------------------------------------------------------
    // Security Check 6: Cross-tenant account takeover & workspace enumeration
    // -------------------------------------------------------------------------
    const attackerPassword = "AttackerOnlyPassword2026!";
    await withTenantRls(wsB.id, (tx) =>
      tx.workspaceUser.create({
        data: {
          tenantId: wsB.id,
          email: "admin@msbp-smm.io",
          passwordHash: hashPassword(attackerPassword),
          firstName: "Evil",
          lastName: "Actor",
          roleName: "workspace_admin",
          isActive: true,
        },
      })
    );

    const attackerLoginRes = await loginPost(
      new NextRequest("http://localhost:3000/api/v1/auth/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.0.0.99",
        },
        body: JSON.stringify({
          email: "admin@msbp-smm.io",
          password: attackerPassword,
        }),
      })
    );
    assert.equal(attackerLoginRes.status, 200, "Attacker login into WS B should succeed");
    const attackerLoginBody = (await attackerLoginRes.json()) as {
      requiresWorkspaceSelection: boolean;
      token: string;
      user: { tenant_id: string };
    };
    assert.equal(attackerLoginBody.requiresWorkspaceSelection, false);
    assert.equal(attackerLoginBody.user.tenant_id, wsB.id);

    // Attacker MUST NOT enumerate Workspace A via GET /api/v1/workspaces
    const attackerWsListRes = await listWorkspacesGet(
      new NextRequest("http://localhost:3000/api/v1/workspaces", {
        headers: { authorization: `Bearer ${attackerLoginBody.token}` },
      })
    );
    assert.equal(attackerWsListRes.status, 200);
    const attackerWsList = (await attackerWsListRes.json()) as {
      workspaces: Array<{ id: string }>;
    };
    assert.equal(
      attackerWsList.workspaces.some((w) => w.id === wsA.id),
      false,
      "Attacker in WS B must NOT enumerate Workspace A via GET /api/v1/workspaces"
    );

    // Attacker MUST NOT enumerate Workspace A via GET /api/v1/auth/me
    const attackerMeRes = await meGet(
      new NextRequest("http://localhost:3000/api/v1/auth/me", {
        headers: { authorization: `Bearer ${attackerLoginBody.token}` },
      })
    );
    assert.equal(attackerMeRes.status, 200);
    const attackerMeBody = (await attackerMeRes.json()) as {
      workspaces: Array<{ id: string }>;
    };
    assert.equal(
      attackerMeBody.workspaces.some((w) => w.id === wsA.id),
      false,
      "Attacker in WS B must NOT enumerate Workspace A via GET /api/v1/auth/me"
    );

    // Attacker MUST be denied (403 ERR-4030) when trying to switch into Workspace A
    const attackerSwitchRes = await switchWorkspacePost(
      new NextRequest("http://localhost:3000/api/v1/workspaces/switch", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${attackerLoginBody.token}`,
        },
        body: JSON.stringify({ workspaceId: wsA.id }),
      })
    );
    assert.equal(
      attackerSwitchRes.status,
      403,
      "Attacker must be denied switching into unauthorized Workspace A"
    );
    assert.equal(
      ((await attackerSwitchRes.json()) as { code?: string }).code,
      "ERR-4030"
    );

    // Wrong password step-up must also be denied (403 ERR-4030)
    const attackerWrongPwSwitch = await switchWorkspacePost(
      new NextRequest("http://localhost:3000/api/v1/workspaces/switch", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${attackerLoginBody.token}`,
        },
        body: JSON.stringify({ workspaceId: wsA.id, password: "NotTheRealPassword!" }),
      })
    );
    assert.equal(attackerWrongPwSwitch.status, 403);
    assert.equal(
      ((await attackerWrongPwSwitch.json()) as { code?: string }).code,
      "ERR-4030"
    );

    // Valid target workspace password step-up succeeds and adds wsA.id to authorized_tenants
    const stepUpSwitchRes = await switchWorkspacePost(
      new NextRequest("http://localhost:3000/api/v1/workspaces/switch", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${attackerLoginBody.token}`,
        },
        body: JSON.stringify({ workspaceId: wsA.id, password: "SmmDemo2026!" }),
      })
    );
    assert.equal(stepUpSwitchRes.status, 200);
    const stepUpBody = (await stepUpSwitchRes.json()) as { token: string };
    const stepUpClaims = verifySessionToken(stepUpBody.token);
    assert.ok(stepUpClaims);
    assert.equal(stepUpClaims.authorized_tenants.includes(wsA.id), true);
    assert.equal(stepUpClaims.authorized_tenants.includes(wsB.id), true);

    // Repeated wrong step-up password attempts must be throttled with 429 ERR-4290 + Retry-After
    let triggeredSwitchStepUpRateLimit = false;
    for (let attempt = 0; attempt < 15; attempt++) {
      const bruteRes = await switchWorkspacePost(
        new NextRequest("http://localhost:3000/api/v1/workspaces/switch", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${attackerLoginBody.token}`,
            "x-forwarded-for": `10.2.0.${attempt + 1}`,
          },
          body: JSON.stringify({
            workspaceId: wsA.id,
            password: `WrongGuess-${attempt}!`,
          }),
        })
      );
      if (bruteRes.status === 429) {
        assert.ok(
          bruteRes.headers.get("retry-after"),
          "Expected Retry-After header on 429 workspace switch step-up response"
        );
        assert.equal(
          ((await bruteRes.json()) as { code?: string }).code,
          "ERR-4290"
        );
        triggeredSwitchStepUpRateLimit = true;
        break;
      }
      assert.equal(bruteRes.status, 403);
    }
    assert.equal(
      triggeredSwitchStepUpRateLimit,
      true,
      "Expected repeated wrong step-up password attempts on POST /api/v1/workspaces/switch to return 429 ERR-4290"
    );
    console.log(
      "  [PASS] Check 6/11: Cross-tenant takeover & enumeration blocked (403 ERR-4030); step-up password verified & rate-limited (429 ERR-4290)"
    );

    // -------------------------------------------------------------------------
    // Security Check 7: Deactivated or demoted user's existing JWT rejected immediately
    // -------------------------------------------------------------------------
    const staleUserEmail = `stale-jwt-${Date.now()}@msbp-smm.io`;
    const staleUserPassword = "StaleJwtPassword2026!";
    const staleUser = await withTenantRls(wsB.id, (tx) =>
      tx.workspaceUser.create({
        data: {
          tenantId: wsB.id,
          email: staleUserEmail,
          passwordHash: hashPassword(staleUserPassword),
          firstName: "Casey",
          lastName: "Morgan",
          roleName: "workspace_admin",
          isActive: true,
        },
      })
    );
    const staleLoginRes = await loginPost(
      new NextRequest("http://localhost:3000/api/v1/auth/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.0.0.101",
        },
        body: JSON.stringify({
          email: staleUserEmail,
          password: staleUserPassword,
        }),
      })
    );
    assert.equal(staleLoginRes.status, 200);
    const staleJwt = ((await staleLoginRes.json()) as { token: string }).token;

    // Demote to viewer
    const demoteRes = await patchUser(
      new NextRequest(`http://localhost:3000/api/v1/users/${staleUser.id}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${switchData.token}`,
        },
        body: JSON.stringify({ roleName: "viewer" }),
      }),
      { params: Promise.resolve({ id: staleUser.id }) }
    );
    assert.equal(demoteRes.status, 200);

    // Existing admin JWT must immediately get 403 ERR-4030 on admin route
    const demotedAdminCall = await listUsersGet(
      new NextRequest("http://localhost:3000/api/v1/users", {
        headers: { authorization: `Bearer ${staleJwt}` },
      })
    );
    assert.equal(
      demotedAdminCall.status,
      403,
      "Demoted admin's stale JWT must be rejected with 403 on admin routes"
    );
    assert.equal(
      ((await demotedAdminCall.json()) as { code?: string }).code,
      "ERR-4030"
    );

    // Deactivate user
    const deactivateRes = await patchUser(
      new NextRequest(`http://localhost:3000/api/v1/users/${staleUser.id}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${switchData.token}`,
        },
        body: JSON.stringify({ isActive: false }),
      }),
      { params: Promise.resolve({ id: staleUser.id }) }
    );
    assert.equal(deactivateRes.status, 200);

    // Existing JWT must immediately get 401 ERR-4010
    const deactivatedMeCall = await meGet(
      new NextRequest("http://localhost:3000/api/v1/auth/me", {
        headers: { authorization: `Bearer ${staleJwt}` },
      })
    );
    assert.equal(
      deactivatedMeCall.status,
      401,
      "Deactivated user's stale JWT must be rejected with 401"
    );
    assert.equal(
      ((await deactivatedMeCall.json()) as { code?: string }).code,
      "ERR-4010"
    );
    console.log(
      "  [PASS] Check 7/11: Demoted (403 ERR-4030) and deactivated (401 ERR-4010) JWTs rejected immediately"
    );

    // -------------------------------------------------------------------------
    // Security Check 8: Cookie-authenticated switch omits raw token from JSON body
    // -------------------------------------------------------------------------
    const cookieSwitchReq = new NextRequest("http://localhost:3000/api/v1/workspaces/switch", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${switchData.token}`,
      },
      body: JSON.stringify({ workspaceId: wsA.id }),
    });
    const cookieSwitchRes = await switchWorkspacePost(cookieSwitchReq);
    assert.equal(cookieSwitchRes.status, 200, "Cookie-authenticated switch to authorized WS A should succeed");
    const cookieSwitchBody = (await cookieSwitchRes.json()) as Record<string, unknown>;
    assert.equal(
      "token" in cookieSwitchBody,
      false,
      "Cookie-authenticated workspace switch MUST NOT echo raw JWT in JSON body"
    );
    assert.ok(
      cookieSwitchRes.cookies.get(SESSION_COOKIE_NAME)?.value,
      "Cookie-authenticated switch must set HttpOnly smm_session cookie"
    );
    console.log(
      "  [PASS] Check 8/11: Cookie-authenticated workspace switch omits raw token from JSON body"
    );

    // -------------------------------------------------------------------------
    // Security Check 9: isSecureRequest rejects X-Forwarded-Proto: http spoofing in production
    // -------------------------------------------------------------------------
    const prevEnvForSecure = process.env.NODE_ENV;
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      const spoofedProdReq = new NextRequest("http://app.msbp.io/api/v1/auth/login", {
        headers: { "x-forwarded-proto": "http" },
      });
      assert.equal(
        isSecureRequest(spoofedProdReq),
        true,
        "Non-loopback production request with spoofed X-Forwarded-Proto: http must remain secure"
      );
      const loopbackReq = new NextRequest("http://127.0.0.1:3000/api/v1/auth/login");
      assert.equal(
        isSecureRequest(loopbackReq),
        false,
        "Loopback HTTP request should remain non-secure for local E2E runs"
      );
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevEnvForSecure;
    }
    console.log(
      "  [PASS] Check 9/11: isSecureRequest hardened against X-Forwarded-Proto: http spoofing"
    );

    // -------------------------------------------------------------------------
    // Security Check 10: handleIdempotency rejects method/path mismatch with 422 ERR-4220
    // -------------------------------------------------------------------------
    const idemKey = `idem-sec-${Date.now()}`;
    const idemFirst = await handleIdempotency(
      new NextRequest("http://localhost:3000/api/v1/campaigns", {
        method: "POST",
        headers: { "idempotency-key": idemKey },
      }),
      wsB.id,
      async () => ({ status: 201, body: { created: true } }),
      { name: "Launch" }
    );
    assert.equal(idemFirst.status, 201);

    const idemPathMismatch = await handleIdempotency(
      new NextRequest("http://localhost:3000/api/v1/users", {
        method: "POST",
        headers: { "idempotency-key": idemKey },
      }),
      wsB.id,
      async () => ({ status: 201, body: { created: false } }),
      { name: "Launch" }
    );
    assert.equal(
      idemPathMismatch.status,
      422,
      "Reusing Idempotency-Key on a different path must return 422"
    );
    assert.equal(
      ((await idemPathMismatch.json()) as { code?: string }).code,
      "ERR-4220"
    );

    const idemMethodMismatch = await handleIdempotency(
      new NextRequest("http://localhost:3000/api/v1/campaigns", {
        method: "PATCH",
        headers: { "idempotency-key": idemKey },
      }),
      wsB.id,
      async () => ({ status: 200, body: { updated: true } }),
      { name: "Launch" }
    );
    assert.equal(
      idemMethodMismatch.status,
      422,
      "Reusing Idempotency-Key with a different HTTP method must return 422"
    );
    assert.equal(
      ((await idemMethodMismatch.json()) as { code?: string }).code,
      "ERR-4220"
    );
    console.log(
      "  [PASS] Check 10/11: handleIdempotency rejects method and path mismatches (422 ERR-4220)"
    );

    // -------------------------------------------------------------------------
    // Security Check 11: Bounded login password (>128 chars -> 400) & per-email rate limit
    // -------------------------------------------------------------------------
    const oversizedPasswordRes = await loginPost(
      new NextRequest("http://localhost:3000/api/v1/auth/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "10.0.0.102",
        },
        body: JSON.stringify({
          email: "nobody@msbp-smm.io",
          password: "A".repeat(129),
        }),
      })
    );
    assert.equal(
      oversizedPasswordRes.status,
      400,
      "Password exceeding 128 characters must be rejected with 400"
    );
    assert.equal(
      ((await oversizedPasswordRes.json()) as { code?: string }).code,
      "ERR-4001"
    );

    const rlEmail = `ratelimit-${Date.now()}@msbp-smm.io`;
    let triggeredEmailRateLimit = false;
    for (let attempt = 0; attempt < 25; attempt++) {
      const attemptRes = await loginPost(
        new NextRequest("http://localhost:3000/api/v1/auth/login", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": `10.1.0.${attempt + 1}`,
          },
          body: JSON.stringify({
            email: rlEmail,
            password: "WrongPassword123!",
          }),
        })
      );
      if (attemptRes.status === 429) {
        assert.equal(
          ((await attemptRes.json()) as { code?: string }).code,
          "ERR-4290"
        );
        triggeredEmailRateLimit = true;
        break;
      }
    }
    assert.equal(
      triggeredEmailRateLimit,
      true,
      "Expected secondary per-email rate limit to trigger 429 ERR-4290 across distinct IPs"
    );
    console.log(
      "  [PASS] Check 11/11: Bounded login password (400 ERR-4001) and per-email rate limit (429 ERR-4290) verified"
    );
  } finally {
    if (wsAId) {
      await withTenantRls(wsAId, (tx) =>
        tx.workspaceUser.deleteMany({ where: { tenantId: wsAId!, email: testEmail } })
      ).catch(() => {});
    }
    if (wsBId) {
      await withTenantRls(wsBId, async (tx) => {
        await tx.idempotencyRecord.deleteMany({ where: { tenantId: wsBId! } });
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
