# SMM Studio Phase 2 (Direct Auto-Publishing, OAuth Vault & Live Insights) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver Phase 2 of standalone SMM Studio on branch `feat/smm-phase2-direct-publish` — adding an AES-256-GCM multi-tenant OAuth account vault (`YouTube Shorts`, `Instagram Reels`, `TikTok`), direct & scheduled auto-publishing with atomic lease claims, unified multi-platform live analytics sync, and budgeted Instagram `ig_hashtag_search` feeding the 3D Tag Cloud Sphere — strictly at `$0/mo` with zero regressions to Phase 1.

**Architecture:** All Phase 2 database changes are strictly additive (`SocialAccountConnection`, `ScheduledPost`, `PostMetricSnapshot` optional/defaulted columns plus one new RLS-enforced `InstagramHashtagQuota` table). A dedicated `src/lib/smm/social/` domain layer separates AES-256-GCM encryption + OAuth state/PKCE handling, platform adapters with injectable HTTP transports (enabling deterministic zero-credential CI & sandbox tests), a Media Delivery Gate blocking HTML viewer links for `api_direct`, an atomic publish dispatcher with stale-lease recovery and 3x exponential backoff, and a unified analytics/Instagram hashtag sync engine.

**Architecture Diagram:**

```mermaid
graph TD
    subgraph "UI Layer (Next.js 16)"
        SET["/settings: ConnectedAccountsPanel"]
        CAL["/calendar: DirectPublishControls"]
        ACT["/activity: Sync Connected Platforms"]
        TRN["/trends: 3D Sphere + IG Hashtags"]
    end

    subgraph "API Routes (/api/v1/*)"
        OA["/social/oauth/:platform/start & callback"]
        ACC["/social/accounts & /:platform"]
        DP["/posts/:id/direct-publish"]
        CRN["/cron/publish-due (CRON_SECRET / QStash)"]
        SYN["/activity/sync-connected"]
    end

    subgraph "Domain Layer (src/lib/smm/social/)"
        VLT["token-vault.ts (AES-256-GCM + CSRF/PKCE)"]
        PRV["oauth-providers.ts (YT / IG / TikTok)"]
        GAT["media-gate.ts (R2 / Direct MP4 Gate)"]
        PUB["publishers.ts (Injectable Adapters)"]
        DSP["publish-dispatcher.ts (Atomic Claim + Retry)"]
        MET["metrics-sync.ts & ig-hashtag-radar.ts"]
    end

    subgraph "PostgreSQL 16 (smm_app FORCE RLS)"
        DB["SocialAccountConnection, ScheduledPost,\nPostMetricSnapshot, InstagramHashtagQuota"]
    end

    SET --> OA & ACC
    CAL --> DP
    ACT --> SYN
    TRN --> MET
    OA --> VLT & PRV
    ACC --> VLT & DB
    DP & CRN --> DSP
    DSP --> GAT & PUB & VLT & DB
    SYN --> MET
    MET --> VLT & PRV & DB
```

**Tech Stack:** Next.js 16.4.6 (App Router, Turbopack), React 19, TypeScript 5, Prisma 6.19.3, PostgreSQL 16 (`smm_app` `NOBYPASSRLS` + `FORCE ROW LEVEL SECURITY`), Node.js `node:crypto` (AES-256-GCM, HMAC-SHA256, PKCE S256), Zod 4, Tailwind CSS v4, Playwright 1.65.

**Spec:** [2026-12-14-smm-phase2-direct-publish-design.md](file:///home/antigravity/wtienzo/msbp-smm/docs/superpowers/specs/2026-12-14-smm-phase2-direct-publish-design.md)

## Global Constraints

- **Budget:** `$0/mo` official free APIs only (no paid unified social aggregators); zero live OAuth secrets required in CI or local dev.
- **Branch Isolation:** All work executes on `feat/smm-phase2-direct-publish`; `main` remains untouched during Phase 1 UAT.
- **PostgreSQL 16 RLS:** Every tenant-owned table (including new `InstagramHashtagQuota`) enforces `FORCE ROW LEVEL SECURITY` under non-superuser `smm_app` (`NOBYPASSRLS`) via `withTenantRls()` / `withCronAdminRls()`.
- **Token Security:** Dedicated 32-byte `SMM_TOKEN_ENCRYPTION_KEY` (separate from `SMM_AUTH_SECRET`, fail-closed in `NODE_ENV=production`), AES-256-GCM envelope `v1:<iv>:<tag>:<ciphertext>` with AAD `smm-oauth-v1:${tenantId}:${platform}`. `encryptedTokens` is NEVER returned in any API/RSC response, log, or `SmmDomainEvent`.
- **RBAC:** Only `workspace_admin` can Connect, Reconnect, switch bound IG account, update YouTube default privacy, or Disconnect OAuth accounts (`403 ERR-4030` for `marketer`/`viewer`). `workspace_admin` and `marketer` can toggle `publishMode`, run Publish Now / Retry, sync connected metrics, and refresh IG hashtags. `viewer` is strictly read-only (`403 ERR-4030` on all writes).
- **Backward Compatibility:** Strictly additive Prisma schema changes; all 6 Phase 1 verification scripts (`test:security`, `test:auth`, `test:trends`, `test:ai`, `test:calendar`, `test:activity`) and all 3 Phase 1 Playwright specs must stay green.
- **UI & Governance:** MSBP warm-stone `#F7F6F2` / forest-green `#135D3F` design tokens, sentence-case active copy, visible `:focus-visible`, `prefers-reduced-motion`, RFC 7807 `application/problem+json` errors, and Conventional Commits enforced by `.git/hooks/commit-msg`.

## Review Focus

1. **Cross-tenant / cross-platform ciphertext transplant:** Copying `encryptedTokens` from Workspace A (`youtube_shorts`) to Workspace B or `tiktok` must fail GCM tag verification (pinned in Task 1 `scripts/verify-phase2-vault.ts`).
2. **Concurrent double-publish race (`Promise.all` on `publish-due` / `direct-publish`):** Two simultaneous dispatch calls on the same due `ScheduledPost` must execute exactly **1** upstream platform upload and **0** duplicate posts (pinned in Task 3 `scripts/verify-phase2-publish.ts`).
3. **HTML viewer link gate & TikTok `inbox_draft` re-upload guard:** Attaching Google Drive/Dropbox/Loom viewer links to `api_direct` must fail with `422 ERR-4221` before calling any platform API; re-triggering Publish Now on an `inbox_draft` post must fail with `409 ERR-4091` (pinned in Task 3 `scripts/verify-phase2-publish.ts`).
4. **Meta 30-unique-hashtag / 7-day rolling quota overflow:** Querying a 31st unique hashtag within 7 days for the same Instagram account must skip the Meta API call, preserve cached signals, and emit a non-fatal warning while allowing re-queries of the 30 already-counted tags (pinned in Task 4 `scripts/verify-phase2-social.ts`).
5. **Expired / revoked OAuth token mid-publish or mid-sync:** Receiving upstream `401` or Meta error `190` must mark `SocialAccountConnection.status = "expired"`, emit `smm.account.expired.v1`, transition the post to `failed` immediately (no pointless retries), and never leak token fragments in `lastError` (pinned in Task 3 `scripts/verify-phase2-publish.ts` and Task 4 `scripts/verify-phase2-social.ts`).

---

### Task 1: Additive Schema, PostgreSQL 16 RLS (`InstagramHashtagQuota`), Event Bus Types & AES-256-GCM Token Vault

**Files:**
- Modify: `prisma/schema.prisma:270-360`
- Modify: `prisma/rls/enable-rls.sql:53-75`
- Modify: `src/lib/smm/event-bus.ts:4-55`
- Create: `src/lib/smm/social/token-vault.ts`
- Modify: `scripts/verify-rls.ts:100-185`
- Create: `scripts/verify-phase2-vault.ts`

**Interfaces:**
- Consumes: `prisma`, `withTenantRls` from `src/lib/prisma.ts`; `SmmPlatform` from `src/lib/smm/post-studio.ts`; `getSigningSecret` from `src/lib/smm/auth.ts`.
- Produces (`src/lib/smm/social/token-vault.ts`):
  - `export interface StoredOAuthTokens { accessToken: string; refreshToken?: string | null; tokenType?: string; scope?: string; igPageId?: string | null; }`
  - `export interface OAuthStateCookiePayload { tenantId: string; userId: string; platform: SmmPlatform; nonce: string; codeVerifier?: string; returnTo: string; exp: number; }`
  - `export const OAUTH_STATE_COOKIE_NAME = "smm_oauth_state";`
  - `export class TokenVaultConfigError extends Error`
  - `export class TokenDecryptError extends Error`
  - `export function getTokenEncryptionKey(): Buffer` (reads `SMM_TOKEN_ENCRYPTION_KEY`, 64-char hex or 32-byte base64url; throws `TokenVaultConfigError` in `NODE_ENV=production` if invalid/missing; deterministic 32-byte dev fallback otherwise)
  - `export function encryptSocialTokens(params: { tenantId: string; platform: SmmPlatform; tokens: StoredOAuthTokens }): string`
  - `export function decryptSocialTokens(params: { tenantId: string; platform: SmmPlatform; encryptedTokens: string }): StoredOAuthTokens`
  - `export function createPkcePair(): { codeVerifier: string; codeChallenge: string }`
  - `export function signOAuthStateCookie(payload: Omit<OAuthStateCookiePayload, "exp">, ttlSeconds?: number): string`
  - `export function verifyOAuthStateCookie(cookieValue: string | undefined): OAuthStateCookiePayload | null`
  - `export function signOAuthStateParam(nonce: string, tenantId: string, platform: SmmPlatform): string`
  - `export function verifyOAuthStateParam(stateParam: string | null, expected: { nonce: string; tenantId: string; platform: SmmPlatform }): boolean`

- [ ] **Step 1: Add strictly additive Phase 2 columns and `InstagramHashtagQuota` model to `prisma/schema.prisma`, update `prisma/rls/enable-rls.sql` and `src/lib/smm/event-bus.ts`**

Add columns to `SocialAccountConnection` (`publishCapability String @default("none")`, `accountMetadataJson String @default("{}")`, `lastSyncedAt DateTime?`, `lastError String?`), `ScheduledPost` (`publishAttempts Int @default(0)`, `nextRetryAt DateTime?`, `platformJobId String?`, `publishedCapability String?`, `platformOptionsJson String @default("{}")`), and `PostMetricSnapshot` (`reach Int?`). Add `InstagramHashtagQuota` model (`id`, `tenantId`, `workspace`, `igAccountId`, `normalizedTag`, `igHashtagId`, `firstQueriedAt`, `lastQueriedAt`, unique `[tenantId, igAccountId, normalizedTag]`, index `[tenantId, igAccountId, firstQueriedAt]`) and reverse relation on `Workspace`. Add `'InstagramHashtagQuota'` to `tenant_tables` in `prisma/rls/enable-rls.sql`. Add `"smm.account.connected.v1"`, `"smm.account.disconnected.v1"`, `"smm.account.expired.v1"`, and `"smm.post.publish_failed.v1"` to `SmmEventType` and `SMM_EVENT_SUBSCRIPTION_MATRIX` in `src/lib/smm/event-bus.ts`.

- [ ] **Step 2: Push schema, re-apply `enable-rls.sql`, and extend `scripts/verify-rls.ts` to assert RLS on `SocialAccountConnection` and `InstagramHashtagQuota`**

Run:
```bash
DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/smm_db?schema=public" npx prisma db push
docker exec -i smm-pg16 psql -v ON_ERROR_STOP=1 -U postgres -d smm_db < prisma/rls/enable-rls.sql
```
Extend `scripts/verify-rls.ts` with Check 5 asserting that `SocialAccountConnection` and `InstagramHashtagQuota` reject cross-tenant inserts with PostgreSQL `42501` and fail closed unscoped under `smm_app`.

- [ ] **Step 3: Write failing test `scripts/verify-phase2-vault.ts` (including Review Focus #1)**

Assertions:
1. `encryptSocialTokens` + `decryptSocialTokens` round-trips `{ accessToken, refreshToken, igPageId }` with `v1:` prefix and unique random 12-byte IVs per encryption.
2. **Review Focus #1:** Decrypting Workspace A's ciphertext with Workspace B's `tenantId` or a different `platform` throws `TokenDecryptError`; tampering with any byte of IV/tag/ciphertext throws `TokenDecryptError`.
3. `getTokenEncryptionKey()` throws `TokenVaultConfigError` in `NODE_ENV="production"` when `SMM_TOKEN_ENCRYPTION_KEY` is missing or short.
4. `createPkcePair()` produces RFC 7636 `S256` base64url challenge matching `sha256(codeVerifier)`.
5. `signOAuthStateCookie` / `verifyOAuthStateCookie` and `signOAuthStateParam` / `verifyOAuthStateParam` reject expired cookies, forged signatures, and tenant/platform mismatches.

- [ ] **Step 4: Run failing test to verify RED**

Run: `npx tsx scripts/verify-phase2-vault.ts`
Expected: FAIL (`Cannot find module '@/lib/smm/social/token-vault'`)

- [ ] **Step 5: Implement `src/lib/smm/social/token-vault.ts`**

Implement AES-256-GCM (`aes-256-gcm`, 12-byte IV, 16-byte authTag, AAD `Buffer.from(\`smm-oauth-v1:${tenantId}:${platform}\`, "utf8")`), key parsing (64-hex or 32-byte base64/base64url), PKCE `S256`, and HMAC-SHA256 `timingSafeEqual` OAuth state cookie + state param helpers.

- [ ] **Step 6: Verify GREEN + Phase 1 RLS regression check**

Run:
```bash
DATABASE_URL="postgresql://smm_app:smm_app_dev_password@127.0.0.1:5432/smm_db?schema=public" \
  SMM_AUTH_SECRET="smm-local-dev-signing-secret-rotate-in-production-64chars" \
  npx tsx scripts/verify-phase2-vault.ts && \
DATABASE_URL="postgresql://smm_app:smm_app_dev_password@127.0.0.1:5432/smm_db?schema=public" \
  npm run test:security
```
Expected: All vault checks PASS and `verify-rls.ts` 5/5 checks PASS.

- [ ] **Step 7: Commit Task 1**

```bash
git add prisma/schema.prisma prisma/rls/enable-rls.sql src/lib/smm/event-bus.ts src/lib/smm/social/token-vault.ts scripts/verify-rls.ts scripts/verify-phase2-vault.ts
git commit -m "feat(phase2): add additive social schema, ig hashtag quota rls, and aes-256-gcm token vault"
```

---

### Task 2: OAuth 2.0 Providers (YouTube, Instagram, TikTok) & Connected Accounts API

**Files:**
- Create: `src/lib/smm/social/oauth-providers.ts`
- Create: `src/app/api/v1/social/accounts/route.ts`
- Create: `src/app/api/v1/social/accounts/[platform]/route.ts`
- Create: `src/app/api/v1/social/oauth/[platform]/start/route.ts`
- Create: `src/app/api/v1/social/oauth/[platform]/callback/route.ts`
- Create: `scripts/verify-phase2-oauth.ts`

**Interfaces:**
- Consumes: `token-vault.ts` (`encryptSocialTokens`, `decryptSocialTokens`, `createPkcePair`, `signOAuthStateCookie`, `verifyOAuthStateCookie`, `signOAuthStateParam`, `verifyOAuthStateParam`, `OAUTH_STATE_COOKIE_NAME`), `requireWorkspaceAuth`, `isSecureRequest` from `src/lib/smm/auth.ts`, `problemJson`, `safeJsonParse` from `src/lib/smm/api-helpers.ts`, `publishSmmEvent` from `src/lib/smm/event-bus.ts`, `withTenantRls` from `src/lib/prisma.ts`.
- Produces (`src/lib/smm/social/oauth-providers.ts`):
  - `export type SocialFetch = typeof fetch;`
  - `export interface PlatformOAuthConfigStatus { platform: SmmPlatform; configured: boolean; sandboxEnabled: boolean; missingEnvVars: string[]; directPostEnabled: boolean; }`
  - `export interface SanitizedSocialAccount { id: string | null; platform: SmmPlatform; configured: boolean; sandboxEnabled: boolean; missingEnvVars: string[]; status: "disconnected" | "pending_review" | "connected" | "expired"; publishCapability: "none" | "inbox_draft" | "direct"; accountHandle: string; externalAccountId: string; scopes: string[]; tokenExpiresAt: string | null; lastSyncedAt: string | null; lastError: string | null; metadata: Record<string, unknown>; igHashtagBudget?: { used7d: number; limit7d: number; remaining7d: number }; }`
  - `export function isSocialSandboxAllowed(): boolean` (`process.env.SMM_SOCIAL_SANDBOX === "true"` — strictly `false` by default in all environments, explicitly enabled only in local/CI test runs, never set in Vercel production)
  - `export function getPlatformOAuthConfigStatus(platform: SmmPlatform): PlatformOAuthConfigStatus`
  - `export function buildPlatformAuthorizeUrl(params: { platform: SmmPlatform; redirectUri: string; state: string; codeChallenge?: string }): string`
  - `export async function exchangePlatformOAuthCode(params: { platform: SmmPlatform; code: string; redirectUri: string; codeVerifier?: string; fetchImpl?: SocialFetch }): Promise<{ tokens: StoredOAuthTokens; expiresAt: Date | null; scopes: string[]; accountHandle: string; externalAccountId: string; publishCapability: "inbox_draft" | "direct"; accountMetadata: Record<string, unknown> }>`
  - `export async function getFreshSocialAccessToken(params: { tenantId: string; platform: SmmPlatform; fetchImpl?: SocialFetch }): Promise<{ ok: true; accessToken: string; connectionId: string; externalAccountId: string; accountHandle: string; publishCapability: string; metadata: Record<string, unknown> } | { ok: false; reason: "not_connected" | "expired" | "refresh_failed"; detail: string }>`
  - `export async function markSocialAccountExpired(params: { tenantId: string; platform: SmmPlatform; reason: string }): Promise<void>`
  - `export async function listWorkspaceSocialAccounts(tenantId: string): Promise<SanitizedSocialAccount[]>`

- [ ] **Step 1: Write failing test `scripts/verify-phase2-oauth.ts`**

Assertions:
1. `GET /api/v1/social/accounts` returns all 3 platforms (`youtube_shorts`, `instagram_reels`, `tiktok`) for `workspace_admin`, `marketer`, and `viewer`, with `igHashtagBudget: { used7d: 0, limit7d: 30, remaining7d: 30 }` and NEVER includes `encryptedTokens` or `accessToken` in serialized JSON.
2. `GET /api/v1/social/oauth/youtube_shorts/start` rejects `marketer` and `viewer` with `403 ERR-4030`; succeeds for `workspace_admin` (in sandbox or configured mode), setting `httpOnly` `smm_oauth_state` cookie and redirecting with signed `state` (and PKCE `code_challenge` for `tiktok`).
3. `GET /api/v1/social/oauth/tiktok/callback` rejects mismatched/missing `state` or cookie with `400 ERR-4001`; succeeds with valid state + mocked code exchange (via `exchangePlatformOAuthCode`), stores AES-256-GCM encrypted tokens in `SocialAccountConnection`, clears `smm_oauth_state`, emits `smm.account.connected.v1`, and sets `publishCapability = "inbox_draft"` when `TIKTOK_DIRECT_POST_ENABLED` is unset.
4. `PATCH /api/v1/social/accounts/youtube_shorts` (updating `defaultPrivacy: "unlisted"`) and `instagram_reels` (switching bound IG account from `availableAccounts` in `accountMetadataJson`) enforce `workspace_admin` RBAC (`403` for marketer/viewer).
5. `getFreshSocialAccessToken` automatically refreshes an expiring token (<10 min for Google/TikTok, <10 days for Instagram), persists re-encrypted tokens, and marks `status = "expired"` + emits `smm.account.expired.v1` on HTTP `401` / invalid_grant refresh rejection.
6. `DELETE /api/v1/social/accounts/tiktok` enforces `workspace_admin` RBAC, wipes `encryptedTokens` (`""`), resets `status = "disconnected"`, and emits `smm.account.disconnected.v1`.

- [ ] **Step 2: Run failing test to verify RED**

Run: `npx tsx scripts/verify-phase2-oauth.ts`
Expected: FAIL (`Cannot find module '@/lib/smm/social/oauth-providers'`)

- [ ] **Step 3: Implement `src/lib/smm/social/oauth-providers.ts` and the 4 `/api/v1/social/*` route handlers**

- Google OAuth: `https://accounts.google.com/o/oauth2/v2/auth` (`access_type=offline&prompt=consent`), token exchange `https://oauth2.googleapis.com/token`, channel lookup `https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true`, default `metadata.defaultPrivacy = "private"`.
- Instagram (Meta Graph `v27.0` default): `https://www.facebook.com/v27.0/dialog/oauth`, short-to-long-lived exchange (`grant_type=fb_exchange_token`), `me/accounts?fields=id,name,instagram_business_account{id,username,name}`, reject personal accounts with clear error, store all available IG Business/Creator accounts in `accountMetadata.availableAccounts` and bind the first.
- TikTok OAuth v2 + PKCE: `https://www.tiktok.com/v2/auth/authorize/`, token exchange `https://open.tiktokapis.com/v2/oauth/token/`, user info `/v2/user/info/`, creator info `/v2/post/publish/creator_info/query/` cached in `accountMetadata.creatorInfo`, `publishCapability = process.env.TIKTOK_DIRECT_POST_ENABLED === "true" ? "direct" : "inbox_draft"`.
- In `SMM_SOCIAL_SANDBOX=true` (non-prod only), `start` redirects directly to `/api/v1/social/oauth/[platform]/callback?code=sandbox_ok&state=<signedState>` so Playwright E2E can exercise the real OAuth cookie/state/callback/redirect loop end-to-end!
- All routes return `Cache-Control: no-store`, RFC 7807 errors, and never return raw tokens.

- [ ] **Step 4: Run test to verify GREEN**

Run:
```bash
DATABASE_URL="postgresql://smm_app:smm_app_dev_password@127.0.0.1:5432/smm_db?schema=public" \
  SMM_AUTH_SECRET="smm-local-dev-signing-secret-rotate-in-production-64chars" \
  SMM_TOKEN_ENCRYPTION_KEY="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" \
  npx tsx scripts/verify-phase2-oauth.ts
```
Expected: All 6 OAuth/Accounts checks PASS.

- [ ] **Step 5: Commit Task 2**

```bash
git add src/lib/smm/social/oauth-providers.ts src/app/api/v1/social/ scripts/verify-phase2-oauth.ts
git commit -m "feat(phase2): add youtube, instagram, and tiktok oauth 2.0 flows and accounts api"
```

---

### Task 3: Media Delivery Gate, Platform Publishers & Atomic Publish Dispatcher (`direct-publish` + `publish-due`)

**Files:**
- Create: `src/lib/smm/social/media-gate.ts`
- Create: `src/lib/smm/social/publishers.ts`
- Create: `src/lib/smm/social/publish-dispatcher.ts`
- Create: `src/app/api/v1/posts/[id]/direct-publish/route.ts`
- Create: `src/app/api/v1/cron/publish-due/route.ts`
- Modify: `src/app/api/v1/posts/route.ts` (support `platformOptions` + `publishMode="api_direct"` Media Delivery Gate check + serialize new additive fields)
- Modify: `src/app/api/v1/posts/[id]/route.ts` (support updating `publishMode`, `platformOptions`, resetting `inbox_draft`/`failed` -> `scheduled`, and serialize new additive fields)
- Create: `scripts/verify-phase2-publish.ts`

**Interfaces:**
- Consumes: `getFreshSocialAccessToken`, `markSocialAccountExpired`, `isSocialSandboxAllowed`, `SocialFetch` from `oauth-providers.ts`; `resolveMediaAssetPublicUrl`, `createPresignedGetUrl`, `resolveSafeLocalFilePath`, `sanitizeLocalStorageKey` from `media-storage.ts`; `validateExternalMediaUrl`, `evaluateVideoSpecs` from `video-specs.ts`; `validatePlatformHashtags` from `post-studio.ts`; `publishSmmEvent` from `event-bus.ts`; `withTenantRls`, `withCronAdminRls` from `src/lib/prisma.ts`.
- Produces:
  - `src/lib/smm/social/media-gate.ts`:
    - `export type MediaDeliveryGateResult = { ok: true; deliveryUrl: string; sourceProvider: "cloudflare_r2" | "external_url" | "local_dev"; localFilePath?: string } | { ok: false; code: "ERR-4221"; reason: string }`
    - `export async function evaluateMediaForDirectPublish(mediaAsset: MediaAsset | null): Promise<MediaDeliveryGateResult>`
  - `src/lib/smm/social/publishers.ts`:
    - `export type PlatformPublishOutcome = { state: "published"; externalPostId: string; externalPostUrl: string; publishedCapability: "direct" } | { state: "inbox_draft"; platformJobId: string; publishedCapability: "inbox_draft"; detail: string } | { state: "processing"; platformJobId: string; detail: string } | { state: "retryable_error"; error: string } | { state: "permanent_error"; error: string; tokenExpired?: boolean }`
    - `export async function executePlatformPublish(params: { platform: SmmPlatform; accessToken: string; externalAccountId: string; publishCapability: string; accountMetadata: Record<string, unknown>; post: { id: string; title: string; caption: string; hashtags: string[]; cta: string; platformJobId: string | null; platformOptions: Record<string, unknown> }; media: { deliveryUrl: string; mimeType: string; fileSizeBytes: number | null; localFilePath?: string }; fetchImpl?: SocialFetch }): Promise<PlatformPublishOutcome>`
  - `src/lib/smm/social/publish-dispatcher.ts`:
    - `export async function dispatchDirectPublishForPost(params: { tenantId: string; postId: string; trigger: "manual_now" | "cron_worker"; fetchImpl?: SocialFetch }): Promise<{ ok: boolean; status: number; code?: string; postStatus?: string; detail: string }>`
    - `export async function processDueScheduledPosts(params?: { limit?: number; fetchImpl?: SocialFetch }): Promise<{ processedAt: string; candidatesFound: number; staleRecovered: number; results: Array<{ tenantId: string; postId: string; outcome: string; detail: string }> }>`
    - `export function verifyQStashOrCronAuth(request: NextRequest, rawBody?: string): boolean`

- [ ] **Step 1: Write failing test `scripts/verify-phase2-publish.ts` (including Review Focus #2, #3, and #5)**

Assertions:
1. **Review Focus #3a (Media Delivery Gate):** `evaluateMediaForDirectPublish` rejects `null` media and Google Drive / Dropbox / Loom viewer links with `{ ok: false, code: "ERR-4221" }`; accepts `cloudflare_r2` (minting presigned GET), `local_dev`, and direct HTTPS `.mp4` URLs.
2. **Review Focus #3b (TikTok `inbox_draft` re-upload guard):** Calling `POST /api/v1/posts/[id]/direct-publish` on a TikTok post with `publishedCapability = "inbox_draft"` returns `409 ERR-4091` without calling TikTok API.
3. **Review Focus #2 (Concurrent double-publish race):** Firing `Promise.all([dispatchDirectPublishForPost(...), dispatchDirectPublishForPost(...)])` on the same `scheduled` post results in **exactly 1** upstream platform API upload and 0 duplicates.
4. **Stale-lease recovery:** A post left in `status = "publishing"`, `platformJobId = null`, `updatedAt = 15 minutes ago` is recovered by `processDueScheduledPosts` and retried cleanly (or failed after attempt 3).
5. **YouTube / Instagram / TikTok adapters (mocked `fetchImpl`):**
   - YouTube: resumable init + PUT upload appends `#Shorts`, defaults `privacyStatus = "private"`, sets `status = "published"` and `externalPostUrl = "https://youtube.com/shorts/<id>"`, emits `smm.post.published.v1`.
   - Instagram: tick 1 creates container (`IN_PROGRESS` → saves `platformJobId`, keeps `status = "publishing"`); tick 2 polls (`FINISHED` → calls `media_publish` → marks `published` without re-uploading!).
   - TikTok Inbox Draft: uses `FILE_UPLOAD` by default, stores `platformJobId`, marks `status = "ready"` + `publishedCapability = "inbox_draft"`.
   - TikTok Direct Post: passes `privacy_level` + toggles from `platformOptions` to `/v2/post/publish/video/init/` and marks `published`.
6. **Retry backoff + Review Focus #5 (Token Expired):** Transient `503` reschedules `nextRetryAt` (+5m) with `publishAttempts = 1`; HTTP `401` / Meta code `190` marks `SocialAccountConnection.status = "expired"`, emits `smm.account.expired.v1` and `smm.post.publish_failed.v1`, sets post `status = "failed"` immediately (zero retries), and stores sanitized `lastError` containing no token string.
7. **`POST /api/v1/cron/publish-due` auth:** Rejects missing/invalid auth (`401 ERR-4010`), accepts `Bearer CRON_SECRET` (`timingSafeEqual`), and verifies signed Upstash QStash JWT/HMAC signature (`Upstash-Signature`).

- [ ] **Step 2: Run failing test to verify RED**

Run: `npx tsx scripts/verify-phase2-publish.ts`
Expected: FAIL (`Cannot find module '@/lib/smm/social/media-gate'`)

- [ ] **Step 3: Implement `media-gate.ts`, `publishers.ts`, `publish-dispatcher.ts`, `/api/v1/posts/[id]/direct-publish/route.ts`, `/api/v1/cron/publish-due/route.ts`, and update `/api/v1/posts` routes**

- Enforce `roles: ["workspace_admin", "marketer"]` + `handleIdempotency` on `POST /api/v1/posts/[id]/direct-publish`.
- Enforce Media Delivery Gate whenever creating/updating a post with `publishMode = "api_direct"` (when media is attached) and before claiming in `dispatchDirectPublishForPost`.
- In `publishers.ts`, support `isSocialSandboxAllowed()` deterministic simulated publish responses when no real credentials/custom `fetchImpl` are supplied in dev/CI.
- Ensure `lastError` sanitizes/strips any Bearer/access token patterns before DB write.

- [ ] **Step 4: Run tests to verify GREEN + Phase 1 calendar regression**

Run:
```bash
DATABASE_URL="postgresql://smm_app:smm_app_dev_password@127.0.0.1:5432/smm_db?schema=public" \
  SMM_AUTH_SECRET="smm-local-dev-signing-secret-rotate-in-production-64chars" \
  SMM_TOKEN_ENCRYPTION_KEY="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" \
  npx tsx scripts/verify-phase2-publish.ts && \
DATABASE_URL="postgresql://smm_app:smm_app_dev_password@127.0.0.1:5432/smm_db?schema=public" \
  SMM_AUTH_SECRET="smm-local-dev-signing-secret-rotate-in-production-64chars" \
  npm run test:calendar
```
Expected: All Phase 2 publish checks PASS and Phase 1 `test:calendar` 9/9 PASS.

- [ ] **Step 5: Commit Task 3**

```bash
git add src/lib/smm/social/media-gate.ts src/lib/smm/social/publishers.ts src/lib/smm/social/publish-dispatcher.ts src/app/api/v1/posts/ src/app/api/v1/cron/publish-due/ scripts/verify-phase2-publish.ts
git commit -m "feat(phase2): add media delivery gate, platform publishers, and atomic scheduled publish worker"
```

---

### Task 4: Unified Multi-Platform Metrics Sync & Budgeted Instagram `ig_hashtag_search` Engine

**Files:**
- Create: `src/lib/smm/social/metrics-sync.ts`
- Create: `src/lib/smm/social/ig-hashtag-radar.ts`
- Create: `src/app/api/v1/activity/sync-connected/route.ts`
- Modify: `src/app/api/v1/activity/route.ts` (include `reach` in snapshot & summary payloads)
- Modify: `src/lib/smm/trend-sources.ts` (invoke `refreshInstagramHashtagSignals` during `refreshWorkspaceTrends` when Instagram is connected)
- Create: `scripts/verify-phase2-social.ts` (unified runner invoking vault, oauth, publish, metrics-sync, and IG hashtag quota tests)
- Modify: `package.json` (add `"test:social": "tsx scripts/verify-phase2-social.ts"`)

**Interfaces:**
- Consumes: `getFreshSocialAccessToken`, `markSocialAccountExpired`, `isSocialSandboxAllowed`, `SocialFetch` from `oauth-providers.ts`; `syncYouTubePostMetrics`, `computeEngagementRate`, `recomputeHashtagEngagement` from `analytics.ts`; `upsertHashtagCoOccurrences`, `recordHashtagSnapshotInTx`, `extractHashtagsFromText`, `normalizeHashtag` from `hashtag-graph.ts`; `publishSmmEvent` from `event-bus.ts`; `withTenantRls` from `src/lib/prisma.ts`.
- Produces:
  - `src/lib/smm/social/metrics-sync.ts`:
    - `export interface PlatformSyncSummary { platform: SmmPlatform; connected: boolean; postsSynced: number; snapshotsCreated: number; warning?: string; }`
    - `export interface UnifiedMetricsSyncResult { syncedAt: string; totalSnapshotsCreated: number; platforms: PlatformSyncSummary[]; hashtagsUpdated: number; }`
    - `export async function syncConnectedPlatformMetrics(tenantId: string, options?: { fetchImpl?: SocialFetch }): Promise<UnifiedMetricsSyncResult>`
  - `src/lib/smm/social/ig-hashtag-radar.ts`:
    - `export const IG_HASHTAG_ROLLING_LIMIT_7D = 30;`
    - `export interface IgHashtagRefreshResult { connected: boolean; signalsCreated: number; signalsUpdated: number; hashtagsUpdated: number; budgetUsed7d: number; budgetLimit7d: number; warnings: string[]; }`
    - `export async function getInstagramHashtagBudget(tenantId: string, igAccountId: string): Promise<{ used7d: number; limit7d: number; remaining7d: number }>`
    - `export async function refreshInstagramHashtagSignals(tenantId: string, options?: { maxTagsPerRun?: number; fetchImpl?: SocialFetch }): Promise<IgHashtagRefreshResult>`

- [ ] **Step 1: Write failing test `scripts/verify-phase2-social.ts` (including Review Focus #4 & #5)**

Assertions:
1. `syncConnectedPlatformMetrics` calls YouTube Data + Analytics (`averageViewDuration` -> `avgWatchSec`), Instagram Graph v27 Reels Insights (`metric=views,reach,likes,comments,shares,saves,ig_reels_avg_watch_time` -> saves `reach` & `views` with `source="instagram_api"`), and TikTok Display API (`/v2/video/list/` -> saves `views/likes/comments/shares` with `source="tiktok_api"`), updates `SocialAccountConnection.lastSyncedAt`, backfills `TrackedHashtag.workspaceAvgEngagementRate`, and emits `smm.metrics.synced.v1`.
2. **Review Focus #4 (Instagram 30-unique-hashtag / 7-day cap):** Seed 30 `InstagramHashtagQuota` rows within the last 6 days for Workspace A's IG account; calling `refreshInstagramHashtagSignals` with a 31st watched hashtag skips the Meta API call, preserves cached signals, returns `budgetUsed7d === 30` and non-fatal warning; re-querying one of the 30 already-counted hashtags IS permitted without incrementing past 30; an expired row (>7 days old) frees a slot!
3. Instagram hashtag ingestion handles responses where `media_url` is omitted (Meta July 2026 rule) by falling back to `permalink` cleanly, and writes co-occurring `#hashtags` into `HashtagCoOccurrence`.
4. **Review Focus #5 (Token expiry during sync):** Meta error code `190` / HTTP `401` during `syncConnectedPlatformMetrics` marks `instagram_reels` `status = "expired"`, emits `smm.account.expired.v1`, and continues syncing other connected platforms cleanly without throwing.
5. `POST /api/v1/activity/sync-connected` enforces `roles: ["workspace_admin", "marketer"]` (`403 ERR-4030` for `viewer`).
6. Also verifies `GET /api/v1/activity` returns `reach` on Instagram snapshots without breaking Phase 1 fields.

- [ ] **Step 2: Run failing test to verify RED**

Run: `npx tsx scripts/verify-phase2-social.ts`
Expected: FAIL (`Cannot find module '@/lib/smm/social/metrics-sync'`)

- [ ] **Step 3: Implement `metrics-sync.ts`, `ig-hashtag-radar.ts`, `POST /api/v1/activity/sync-connected`, update `GET /api/v1/activity`, `trend-sources.ts`, and `package.json`**

- Use batched `createMany` for snapshots and keep external API calls outside DB transactions.
- Ensure `refreshWorkspaceTrends` calls `refreshInstagramHashtagSignals` gracefully (wrapped in try/catch so an IG outage never degrades Google/YouTube feeds) and includes `instagram_api` health status in `sources`.

- [ ] **Step 4: Run full backend verification suite (`test:social` + `test:trends` + `test:activity`)**

Run:
```bash
DATABASE_URL="postgresql://smm_app:smm_app_dev_password@127.0.0.1:5432/smm_db?schema=public" \
  SMM_AUTH_SECRET="smm-local-dev-signing-secret-rotate-in-production-64chars" \
  SMM_TOKEN_ENCRYPTION_KEY="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" \
  npm run test:social && \
DATABASE_URL="postgresql://smm_app:smm_app_dev_password@127.0.0.1:5432/smm_db?schema=public" \
  SMM_AUTH_SECRET="smm-local-dev-signing-secret-rotate-in-production-64chars" \
  npm run test:trends && \
DATABASE_URL="postgresql://smm_app:smm_app_dev_password@127.0.0.1:5432/smm_db?schema=public" \
  SMM_AUTH_SECRET="smm-local-dev-signing-secret-rotate-in-production-64chars" \
  npm run test:activity
```
Expected: All Phase 2 social, vault, oauth, publish, metrics, and IG hashtag quota checks PASS + Phase 1 `test:trends` (11/11) and `test:activity` (7/7) PASS.

- [ ] **Step 5: Commit Task 4**

```bash
git add src/lib/smm/social/metrics-sync.ts src/lib/smm/social/ig-hashtag-radar.ts src/app/api/v1/activity/ src/lib/smm/trend-sources.ts scripts/verify-phase2-social.ts package.json
git commit -m "feat(phase2): add unified multi-platform metrics sync and budgeted instagram hashtag radar"
```

---

### Task 5: Phase 2 UI (`/settings`, `/calendar`, `/activity`, `/trends`) & Playwright E2E Suite

**Files:**
- Create: `src/components/settings/ConnectedAccountsPanel.tsx`
- Modify: `src/components/settings/SettingsWorkspace.tsx` (replace static Phase 2 Roadmap card with `<ConnectedAccountsPanel />`)
- Modify: `src/app/settings/page.tsx` (load `listWorkspaceSocialAccounts(tenantId)` server-side)
- Create: `src/components/calendar/DirectPublishControls.tsx`
- Modify: `src/components/calendar/CalendarWorkspace.tsx` (add Publish Mode toggle, pre-flight readiness & `<DirectPublishControls />`, TikTok Inbox Draft & Retry/Fallback states)
- Modify: `src/app/calendar/page.tsx` (pass connected account status summary to `CalendarWorkspace`)
- Modify: `src/components/activity/ActivityWorkspace.tsx` (add **Sync connected platforms** button + per-platform result pills + `Reach` column on IG rows)
- Modify: `src/app/activity/page.tsx` (pass connected platform summary + `reach`)
- Modify: `src/components/trends/TrendRadarWorkspace.tsx` (show Instagram `ig_hashtag_search` source badge & 7-day budget pill when connected)
- Create: `tests/phase2-direct-publish.spec.ts`

**Interfaces:**
- Consumes: `SanitizedSocialAccount`, `listWorkspaceSocialAccounts` from `oauth-providers.ts`; `/api/v1/social/accounts`, `/api/v1/social/oauth/[platform]/start`, `/api/v1/posts/[id]/direct-publish`, `/api/v1/activity/sync-connected`.
- Produces: Focused, modular React client components (`ConnectedAccountsPanel.tsx`, `DirectPublishControls.tsx`) adhering to MSBP warm-stone/forest-green design tokens, sentence-case active copy, keyboard `:focus-visible`, and role-based UI locking (`workspace_admin` / `marketer` / `viewer`).

- [ ] **Step 1: Implement `ConnectedAccountsPanel.tsx` and wire into `/settings`**

Display all 3 platforms (`YouTube Shorts`, `Instagram Reels`, `TikTok`) with connection status badge (`Connected · Direct`, `Connected · Inbox Draft`, `Token expired`, `Not connected`, `Setup required`), `@handle`, granted scopes, last synced timestamp, YouTube default privacy selector (`private | unlisted | public`), Instagram multi-account selector + `X / 30 tags used (7d)` progress bar, and **Connect / Reconnect / Disconnect** controls strictly for `workspace_admin` (read-only status for `marketer`/`viewer`). Preserve the Phase 3 Higgsfield roadmap card cleanly below.

- [ ] **Step 2: Implement `DirectPublishControls.tsx` and wire into `/calendar`**

In the Ready-to-Post drawer and New Scheduled Post form:
- Mode switcher: **Assisted manual** vs **Direct auto-publish**.
- Pre-flight checklist pills when Direct Auto-Publish is selected: (1) Platform account connected, (2) Direct MP4 / Cloudflare R2 asset attached (shows clear warning if Google Drive/Dropbox link is attached), (3) Platform spec & 5-hashtag check.
- TikTok Direct Post compliance controls (privacy level dropdown + disable comment/duet/stitch checkboxes + commercial disclosure toggle when `publishCapability === "direct"`).
- **Publish now** button calling `POST /api/v1/posts/[id]/direct-publish`, async status badge (`Publishing`, `Delivered to TikTok Inbox`, `Failed`), and **Retry direct publish** / **Switch to Assisted Manual** recovery buttons.

- [ ] **Step 3: Wire unified **Sync connected platforms** & `Reach` into `/activity` and IG hashtag badge into `/trends`**

Update `/activity` with a **Sync connected platforms** button calling `POST /api/v1/activity/sync-connected` (showing per-platform sync badges and `Reach` on Instagram snapshots while keeping `Download CSV template`, `Import CSV`, `Log metrics`, and `AI weekly retrospective` intact). Update `/trends` source health badges to show `Instagram hashtags` when connected.

- [ ] **Step 4: Write Playwright E2E spec `tests/phase2-direct-publish.spec.ts` (Playwright 1.65 Golden Rules)**

Run with `SMM_SOCIAL_SANDBOX=true` (zero live platform credentials):
1. Sign in as `workspace_admin` → `/settings` → verify all 3 Connected Social Account cards render → connect `YouTube Shorts` & `TikTok` via sandbox OAuth round-trip → verify handles, badges, and YouTube default privacy update → disconnect and reconnect cleanly.
2. Sign in as `marketer` → verify Connect/Disconnect buttons are hidden in `/settings` → go to `/calendar`, attach a Google Drive link and confirm Direct Auto-Publish pre-flight blocks with clear explanation → switch to direct HTTPS `.mp4` URL, click **Publish now**, verify status updates to `Published` (YouTube) and `Delivered to TikTok Inbox` (TikTok) → go to `/activity`, click **Sync connected platforms**, verify zero console/page errors!
3. Sign in as `viewer` → verify `/settings`, `/calendar`, and `/activity` show read-only status with zero Connect/Publish/Sync buttons.

- [ ] **Step 5: Run TypeScript, ESLint, production build, and ALL Playwright specs (Phase 1 + Phase 2)**

Run (using port `3005` cleanly with `SMM_SOCIAL_SANDBOX=true` for Phase 2 E2E, plus standard production build check):
```bash
npx tsc --noEmit && npm run lint && npm run build
```
And run `BASE_URL="http://127.0.0.1:3005" CI=true npm run test:pw` — expected: all Phase 1 + Phase 2 Playwright specs PASS with 0 console/page errors.

- [ ] **Step 6: Commit Task 5**

```bash
git add src/components/settings/ src/app/settings/ src/components/calendar/ src/app/calendar/ src/components/activity/ src/app/activity/ src/components/trends/ tests/phase2-direct-publish.spec.ts
git commit -m "feat(phase2-ui): add connected accounts, direct auto-publish controls, and unified metrics sync ui"
```

---

### Task 6: CI Workflow, Env Docs, Neon Bootstrap SQL Update & Operator OAuth Setup Guide

**Files:**
- Modify: `.github/workflows/ci.yml` (add `SMM_TOKEN_ENCRYPTION_KEY`, `SMM_SOCIAL_SANDBOX` test step, and `npm run test:social` to PG16 CI)
- Modify: `.env.example` (document `SMM_TOKEN_ENCRYPTION_KEY`, Google/Meta/TikTok OAuth vars, `TIKTOK_DIRECT_POST_ENABLED`, `QSTASH_CURRENT_SIGNING_KEY`, `QSTASH_NEXT_SIGNING_KEY`)
- Modify: `DEPLOYMENT_GUIDE.md` (add Phase 2 `$0/mo` Operator Setup Guide: Google OAuth, Meta App Review, TikTok Developer App, Upstash QStash 15-min free trigger, and additive Neon SQL upgrade snippet)
- Modify: `prisma/sql/neon-bootstrap.sql` (regenerate cleanly for fresh installs + add `prisma/sql/phase2-upgrade.sql` for existing Phase 1 Neon databases!)
- Modify: `README.md` (update Phase 2 status & `test:social` verification command)

- [ ] **Step 1: Create `prisma/sql/phase2-upgrade.sql` (idempotent additive SQL for existing Phase 1 Neon DBs) and regenerate `prisma/sql/neon-bootstrap.sql`**

Test `phase2-upgrade.sql` on a Phase 1 bootstrapped PG16 test DB to verify zero errors and intact RLS (`npm run test:security`).

- [ ] **Step 2: Update `.github/workflows/ci.yml`, `.env.example`, `DEPLOYMENT_GUIDE.md`, and `README.md`**

Ensure CI runs `npm run test:security`, `test:auth`, `test:trends`, `test:ai`, `test:calendar`, `test:activity`, `test:social`, `build`, production `/login` demo-password check, and full Playwright E2E suite against PostgreSQL 16 `smm_app`.

- [ ] **Step 3: Run full end-to-end verification suite from scratch (`tsc`, `lint`, all 7 `test:*` scripts, `build`, prod login lock, full `test:pw`)**

Expected: 100% PASS across every check, 0 console/page errors.

- [ ] **Step 4: Commit Task 6**

```bash
git add .github/workflows/ci.yml .env.example DEPLOYMENT_GUIDE.md README.md prisma/sql/
git commit -m "ci(phase2): wire social verification into pg16 ci and add phase 2 operator setup guide"
```
