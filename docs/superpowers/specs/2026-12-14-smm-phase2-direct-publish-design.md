# Social Media Marketing (SMM) — Phase 2 Design Specification
## Direct Auto-Publishing, OAuth Account Vault, Live Multi-Platform Analytics & Instagram Hashtag Discovery

**Date:** 2026-12-14  
**Status:** Draft — Pending Product Owner Approval  
**Product Owner:** WantonBoy (`wtienzo`)  
**Repository & Branch:** `wtienzo/msbp-smm` (`feat/smm-phase2-direct-publish`, isolated from live Phase 1 `main`)  
**Target Budget:** `$0/mo` (official free developer APIs + optional Upstash QStash free tier / Vercel Cron)

---

## 1. Intent & Strategic "Why"

Phase 1 proved the end-to-end Campaign & Script Studio using an **Assisted Publish Kit** (copy caption/hashtags → manually upload to YouTube/TikTok/Instagram → paste live URL → manually log or CSV-import TikTok/Reels metrics). While safe and zero-friction for day-one validation, manual uploading and manual metric logging create daily friction once marketers scale past a few vertical videos per week.

**Phase 2 upgrades SMM Studio into a true multi-platform publishing and live analytics engine** while preserving 100% compatibility with Phase 1:
- **Zero disruption to Phase 1 UAT:** Built on `feat/smm-phase2-direct-publish` with strictly additive schema migrations so Phase 1's Assisted Manual Publish Kit and External Links continue working identically as a fallback.
- **Zero paid API subscriptions:** Uses official free developer APIs for YouTube, Instagram, and TikTok; every platform activates automatically once its OAuth credentials are added to Vercel, and degrades gracefully to clear setup instructions when unconfigured.
- **Richer analytics & trend intelligence:** Connecting Instagram and TikTok unlocks automated per-post metrics (including Instagram `views`, `reach`, `saves`, and `Reels watch time`, plus TikTok `views`, `likes`, `comments`, `shares`), YouTube channel analytics (`avgWatchSec`), and Meta's official `ig_hashtag_search` feed straight into the **3D Hashtag Tag Cloud Sphere**.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals (Phase 2)
1. **Encrypted Multi-Tenant OAuth Account Vault (`/settings`):** Allow `workspace_admin` users to connect, inspect, refresh, and disconnect per-workspace **YouTube**, **Instagram (Business/Creator)**, and **TikTok** accounts via OAuth 2.0 (with PKCE for TikTok), storing tokens encrypted with **AES-256-GCM** bound to `(tenantId, platform)` under PostgreSQL 16 `FORCE ROW LEVEL SECURITY`.
2. **Direct Publishing Across All 3 Vertical Video Platforms (`/calendar` + Worker):**
   - **YouTube Shorts (`youtube_shorts`):** Resumable upload via YouTube Data API v3 (`videos.insert`), enforcing `#Shorts` / 9:16 / `<=180s` guardrails and configurable default privacy (`public | unlisted | private`).
   - **Instagram Reels (`instagram_reels`):** 2-step async container publish via Instagram Graph API (`POST /{ig-user-id}/media` `media_type=REELS` → status poll → `POST /{ig-user-id}/media_publish`), enforcing 5–90s duration and 5-hashtag guardrail.
   - **TikTok (`tiktok`):** Support both **Inbox Draft mode** (`video.upload` → `/v2/post/publish/inbox/video/init/`, usable immediately before Direct Post Audit) and **Direct Auto-Post mode** (`video.publish` → `/v2/post/publish/video/init/` + mandatory Creator Info query & disclosure controls once TikTok Direct Post Audit is approved).
3. **Reliable Idempotent Scheduled Publishing Worker (`$0/mo`):** Atomic PostgreSQL lease/claim on due `api_direct` posts (`POST /api/v1/cron/publish-due`), compatible with Vercel Cron, Upstash QStash free tier (500 messages/day), or manual 1-click **"Publish now"** (`POST /api/v1/posts/[id]/direct-publish`), with bounded exponential-backoff retries (max 3 attempts) and 1-click fallback to Assisted Manual.
4. **Live Multi-Platform Metrics Sync (`/activity`):** Upgrade YouTube sync into a unified **"Sync connected platforms"** flow pulling live **YouTube Data + Analytics**, **Instagram Reels Insights** (`views`, `reach`, `likes`, `comments`, `shares`, `saves`, `avgWatchSec`), and **TikTok Display API** (`views`, `likes`, `comments`, `shares`) snapshots into `PostMetricSnapshot` and backfilling `TrackedHashtag.workspaceAvgEngagementRate`.
5. **Official Instagram Hashtag Radar (`ig_hashtag_search`):** When Instagram is connected, ingest top/recent Instagram media for watched hashtags into `TrendSignal`, `TrackedHashtag`, and `HashtagCoOccurrence` (powering the 3D Tag Cloud Sphere) while enforcing Meta's hard **30 unique hashtags per 7-day rolling window** budget.
6. **Zero-Credential CI & E2E Determinism:** Full unit, security, race-condition, and Playwright E2E coverage via injectable/sandbox platform adapters so GitHub Actions CI verifies every flow without live Meta/TikTok/Google OAuth secrets.

### Non-Goals (Explicitly Out of Phase 2)
- **No paid third-party unified posting APIs** (e.g., Ayrshare, Late, Outstand managed keys) — Phase 2 maintains `$0/mo` infrastructure.
- **No Instagram personal account support** (Meta retired Basic Display API; only Business/Creator accounts are supported).
- **No commercial TikTok public trend scraping or Research API** (TikTok restricts Research API to non-commercial academic/non-profit use).
- **No AI video generation** (Higgsfield API `api.higgsfield.ai` remains **Phase 3**).
- **No MSBP SSO/billing merge** (`module.smm` integration remains **Phase 4**).
- **No Instagram DM/comment inbox moderation** (deferred beyond Phase 2 to keep scope focused on vertical video publishing and analytics).

### Anti-Goals (Failure Conditions Even If Code Works)
- **Duplicate publishing:** Race conditions between overlapping cron ticks or double-clicked "Publish now" buttons posting the same video twice to a live social channel.
- **Plaintext or cross-tenant token leakage:** Storing unencrypted OAuth tokens, returning tokens in any API/RSC payload, or allowing ciphertext from Workspace A to decrypt in Workspace B.
- **Broken external-link auto-publish attempts:** Trying to hand a Google Drive/Dropbox HTML viewer page URL to Instagram or TikTok and failing cryptically instead of blocking at schedule/pre-flight time.
- **Meta hashtag rate-limit bans:** Exceeding Instagram's 30 unique hashtags / 7-day cap and getting the workspace's Meta app throttled.
- **Breaking Phase 1 UAT:** Any regression in Phase 1 Assisted Manual Publish, External Links, CSV Import, or existing test suites.

---

## 3. Architectural Approaches Evaluated

| Approach | Summary | Trade-Offs | Decision |
| --- | --- | --- | --- |
| **1. Complete Phase 2 Platform Suite (All 3 Connectors + Shared Vault & Scheduler)** | Build the shared AES-256-GCM OAuth vault, atomic publish worker, unified metrics sync, and all 3 official platform adapters (YouTube Shorts, Instagram Reels + `ig_hashtag_search`, TikTok Draft/Direct) with env-driven activation and deterministic sandbox tests. | Slightly larger initial branch, in exchange for a single clean architecture where YouTube connects immediately on merge and Instagram/TikTok activate automatically the moment their free developer app keys are pasted into Vercel (no second code release). | **Selected** |
| **2. Phase 2A Only (YouTube Shorts First)** | Build only Google OAuth + YouTube `videos.insert` now; defer Instagram and TikTok to later specs. | Faster first PR, but forces redesigning the publish worker, `/calendar` drawer, and `/activity` sync twice for Instagram async containers and TikTok Creator Info/Draft modes. | Rejected |
| **3. Paid Unified Social Aggregator (Ayrshare / Outstand / Late)** | Delegate OAuth & app reviews to a paid third-party aggregator API. | Skips Meta & TikTok app reviews, but violates our strict `$0/mo` budget and introduces vendor lock-in before MSBP integration. | Rejected |

---

## 4. System Architecture & Data Flow

```mermaid
flowchart LR
    subgraph UI["SMM Studio UI (Next.js 16)"]
        SET["/settings: Connected Accounts & IG 30-Tag Meter"]
        CAL["/calendar: Assisted Manual vs Direct Auto-Publish"]
        ACT["/activity: Sync All Connected Platforms"]
        TRN["/trends: 3D Sphere + IG Hashtag Feed"]
    end

    subgraph Core["Phase 2 Core Services (PG16 RLS)"]
        VLT["AES-256-GCM Token Vault\n(AAD = tenantId:platform)"]
        PUB["Atomic Publish Dispatcher\n(Lease Claim + 3x Backoff)"]
        SYN["Unified Metrics & IG\nHashtag Sync Engine"]
        MED["Media Delivery Gate\n(R2 Signed GET / Direct MP4)"]
    end

    subgraph Sched["$0/mo Triggers"]
        CRN["Vercel Cron / QStash Free\nPOST /api/v1/cron/publish-due"]
        NOW["1-Click Publish Now\nPOST /api/v1/posts/:id/direct-publish"]
    end

    subgraph Platforms["Official $0/mo Platform APIs"]
        YT["YouTube Data v3 + Analytics\n(Resumable Upload + Watch Time)"]
        IG["Instagram Graph API v27\n(Reels Container + Insights + ig_hashtag_search)"]
        TT["TikTok Content & Display API v2\n(Inbox Draft / Direct Post + Video Stats)"]
    end

    SET --> VLT
    CAL --> NOW
    CRN --> PUB
    NOW --> PUB
    PUB --> VLT
    PUB --> MED
    PUB --> YT
    PUB --> IG
    PUB --> TT
    ACT --> SYN
    TRN --> SYN
    SYN --> VLT
    SYN --> YT
    SYN --> IG
    SYN --> TT
```

---

## 5. Security & Token Vault Design

### 5.1 AES-256-GCM Token Encryption
- **Dedicated key env var:** `SMM_TOKEN_ENCRYPTION_KEY` (64 hex chars or 32-byte base64url). Fails closed with RFC 7807 `500 ERR-5002` when any OAuth connect/decrypt route runs in `NODE_ENV=production` without a valid 32-byte key (deterministic dev fallback only when `NODE_ENV !== "production"`). Intentionally separate from `SMM_AUTH_SECRET`.
- **Envelope format:** `v1:<iv_b64url>:<authTag_b64url>:<ciphertext_b64url>` using `crypto.randomBytes(12)` per write and Additional Authenticated Data (`AAD`) set strictly to `smm-oauth-v1:${tenantId}:${platform}`. Any attempt to copy an encrypted blob across tenants or platforms fails GCM tag verification.
- **Zero token egress:** `encryptedTokens` is NEVER selected or returned by any GET API, Server Component prop, log line, or `SmmDomainEvent` payload.

### 5.2 OAuth 2.0 CSRF, PKCE & Redirect Hardening
- **Initiation (`GET /api/v1/social/oauth/[platform]/start`):**
  - Requires `workspace_admin` role (`requireWorkspaceAuth`).
  - Generates a 32-byte random `nonce` (and 64-byte PKCE `code_verifier` + `S256` `code_challenge` for TikTok).
  - Stores a signed `httpOnly`, `SameSite=Lax`, `Secure` cookie `smm_oauth_state` (10-minute TTL) containing `{ tenantId, userId, platform, nonce, codeVerifier, returnTo: "/settings" }`.
  - Redirects browser to the platform's official consent URL with `state = <hmacSignedNonce>`.
- **Callback (`GET /api/v1/social/oauth/[platform]/callback`):**
  - Verifies active session + `workspace_admin` role + constant-time match between `state` query param and `smm_oauth_state` cookie + exact `tenantId` & `platform` match.
  - Clears `smm_oauth_state` immediately (single-use anti-replay).
  - Exchanges authorization code server-side, fetches account identity (`channelTitle`/`channelId`, Instagram `@username`/`igUserId`, TikTok `display_name`/`open_id`), encrypts `{ accessToken, refreshToken, tokenType, igPageId? }`, upserts `SocialAccountConnection` inside `withTenantRls(auth.tenantId)`, emits `smm.account.connected.v1`, and redirects cleanly to `/settings?connected=<platform>`.
- **Public route note:** OAuth callback routes live under `/api/v1/social/oauth/*` (already excluded from page-redirect proxy and strictly verified inside the handler via `requireWorkspaceAuth` + state cookie).

### 5.3 Role-Based Access Control (Phase 2 Extensions)

| Capability | `workspace_admin` | `marketer` | `viewer` |
| --- | :---: | :---: | :---: |
| View connected account status, handles, scopes & IG 30-tag budget | Yes | Yes | Yes |
| Connect, reconnect, or disconnect YouTube / Instagram / TikTok OAuth | Yes | No (`403`) | No (`403`) |
| Set post `publishMode` (`api_direct` vs `assisted_manual`), trigger Publish Now / Retry | Yes | Yes | No (`403`) |
| Trigger Sync Connected Platforms (YouTube + IG Insights + TikTok Display) | Yes | Yes | No (`403`) |
| Trigger Instagram `ig_hashtag_search` feed refresh | Yes | Yes | No (`403`) |

---

## 6. Additive Schema Changes (100% Backward Compatible with Phase 1)

All changes are strictly additive with defaults or nullability so Phase 1 rows, queries, and tests require zero breaking migration:

1. **`SocialAccountConnection`** *(existing RLS-protected table — add 4 optional/defaulted columns)*:
   - `publishCapability String @default("none")` — `none | inbox_draft | direct` (distinguishes TikTok Inbox Draft vs Direct Post approval, and YouTube/IG direct publishing).
   - `accountMetadataJson String @default("{}")` — safe non-secret metadata (e.g., YouTube default privacy, IG Business account type & page ID, TikTok Creator Info privacy options & max video duration).
   - `lastSyncedAt DateTime?`
   - `lastError String?`
2. **`ScheduledPost`** *(existing RLS-protected table — add 5 optional/defaulted columns)*:
   - `publishAttempts Int @default(0)`
   - `nextRetryAt DateTime?`
   - `platformJobId String?` — stores async Instagram media container ID or TikTok `publish_id` while processing.
   - `publishedCapability String?` — `assisted_manual | direct | inbox_draft`.
   - `platformOptionsJson String @default("{}")` — per-post publishing metadata (e.g., YouTube `privacyStatus`, TikTok `privacyLevel` / `disableComment` / `disableDuet` / `disableStitch` / `brandContentToggle` required for TikTok Direct Post Audit).
3. **`PostMetricSnapshot`** *(existing RLS-protected table — add 1 nullable column)*:
   - `reach Int?` — captures Instagram unique-account `reach` alongside `views`, `likes`, `comments`, `shares`, `saves`, `avgWatchSec`.
4. **`InstagramHashtagQuota`** *(new tenant-scoped table, added to `prisma/rls/enable-rls.sql` with `FORCE ROW LEVEL SECURITY`)*:
   - `id`, `tenantId`, `igAccountId`, `normalizedTag`, `igHashtagId`, `firstQueriedAt` (DateTime), `lastQueriedAt` (DateTime).
   - Unique `(tenantId, igAccountId, normalizedTag)`.
   - Before calling Meta's `ig_hashtag_search` for a new tag, SMM counts distinct `normalizedTag` rows for `(tenantId, igAccountId)` where `firstQueriedAt >= NOW() - 7 days`. If `>= 30`, SMM skips new lookups, preserves cached data, and surfaces a non-fatal quota warning (`30/30 IG hashtag budget reached for this 7-day window`).

---

## 7. Platform Connectors & Media Delivery Gate

### 7.1 Media Delivery Gate (Required Before `api_direct`)
When a post is set to `publishMode = "api_direct"` or submitted to Publish Now / Worker:
- **Allowed media:** `storageProvider = "cloudflare_r2"` (SMM mints a fresh 30-minute presigned GET URL or streams directly from R2), `storageProvider = "local_dev"` (non-production/CI only), or `storageProvider = "external_url"` where `isViewerPage === false` (direct HTTPS `.mp4`/`.mov` CDN URL passing SSRF validation).
- **Blocked media:** Posts with no `mediaAsset` or with cloud HTML viewer links (`Google Drive`, `Dropbox`, `Loom`, `isViewerPage === true`) are rejected cleanly with RFC 7807 `422 ERR-4221` ("Direct auto-publishing requires a Cloudflare R2 upload or direct HTTPS .mp4 URL. Upload to R2 or switch to Assisted Manual Publish.").

### 7.2 Platform-Specific Publishing & Analytics Contracts

1. **YouTube Shorts (`youtube_shorts`)**
   - **OAuth Env Vars:** `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` (optional `GOOGLE_OAUTH_REDIRECT_URI` auto-derived from app origin).
   - **Scopes:** `https://www.googleapis.com/auth/youtube.upload`, `https://www.googleapis.com/auth/youtube.readonly`, `https://www.googleapis.com/auth/yt-analytics.readonly`.
   - **Publish Flow:** Resumable upload to `https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status` (streams video bytes from R2/direct URL; appends `#Shorts` to description if absent; sets `categoryId`, `privacyStatus` defaulting to workspace preference `private | unlisted | public`, defaulting to `private` for safe initial testing — note that unverified Google Cloud apps are automatically locked to `private` by YouTube until Google verification completes). Extracts 11-char video ID → sets `externalPostUrl = https://youtube.com/shorts/<id>`.
   - **Analytics Sync:** Uses existing batched `videos.list` (views, likes, comments) PLUS OAuth YouTube Analytics API (`youtubeanalytics.googleapis.com/v2/reports` for `averageViewDuration` → `avgWatchSec`, and `engagedViews` stored in notes/metadata).

2. **Instagram Reels (`instagram_reels`)**
   - **OAuth Env Vars:** `META_APP_ID`, `META_APP_SECRET` (Graph API `v27.0` default via `META_GRAPH_API_VERSION`).
   - **Scopes:** `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`, `pages_show_list` (Unified/Facebook Login supporting Instagram Business & Creator accounts; personal accounts rejected with clear user guidance). If the Meta login owns multiple linked Instagram Business/Creator accounts, SMM connects the first active account and saves the list of available IG account IDs/handles in `accountMetadataJson` so `workspace_admin` can switch the bound IG account in `/settings` without re-authorizing.
   - **Token Lifecycle:** Exchanges short-lived token for 60-day long-lived token; auto-refreshes proactively when `<10 days` remain.
   - **Publish Flow (2-step async):**
     1. `POST /{ig-user-id}/media` with `media_type=REELS`, `video_url=<direct/R2 signed HTTPS URL>`, `caption` (with <=5 hashtags enforced), `share_to_feed=true`. Saves `platformJobId = containerId`.
     2. Polls `GET /{containerId}?fields=status_code,status` (bounded short poll during Publish Now or on next worker tick if still `IN_PROGRESS` — never exceeds Vercel function timeout!).
     3. When `FINISHED`, calls `POST /{ig-user-id}/media_publish` (`creation_id=containerId`), fetches `permalink`, marks `published`.
   - **Insights Sync:** Calls `GET /{ig-media-id}/insights?metric=views,reach,likes,comments,shares,saves,ig_reels_avg_watch_time` (uses current 2025/2026 `views` metric — never retired `plays`/`impressions`). Treats missing `media_url` gracefully per Meta's July 2026 rule (falls back to `permalink`/`thumbnail_url`).
   - **Hashtag Discovery (`ig_hashtag_search`):** Queries up to N watched hashtags within the workspace's 30-tag/7d `InstagramHashtagQuota` budget (`GET /ig_hashtag_search` → `GET /{hashtag-id}/top_media` & `recent_media`), extracting captions/co-occurring `#hashtags` into `TrendSignal` (`source="instagram_api"`), `TrackedHashtag`, and `HashtagCoOccurrence`.

3. **TikTok (`tiktok`)**
   - **OAuth Env Vars:** `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, optional `TIKTOK_DIRECT_POST_ENABLED="true"` (defaults to `false` until TikTok Direct Post Audit passes, so Inbox Draft mode works safely immediately!), optional `TIKTOK_VERIFIED_MEDIA_DOMAIN` (when unset, TikTok defaults to `FILE_UPLOAD` chunked transfer so standard Cloudflare R2 buckets work without TikTok domain verification).
   - **Scopes:** `user.info.basic`, `user.info.stats`, `video.list`, `video.upload` (plus `video.publish` when Direct Post is enabled). PKCE `S256` required.
   - **Publish Flow:**
     - Queries `POST /v2/post/publish/creator_info/query/` to cache allowed privacy options & max duration in `accountMetadataJson` (required by TikTok Direct Post UX guidelines).
     - **Inbox Draft Mode (`publishCapability="inbox_draft"`):** Calls `POST /v2/post/publish/inbox/video/init/` (`FILE_UPLOAD` chunked stream by default, or `PULL_FROM_URL` only if media URL matches `TIKTOK_VERIFIED_MEDIA_DOMAIN`), stores `platformJobId = publish_id`, polls `/v2/post/publish/status/fetch/`, and marks post status `ready` with `publishedCapability="inbox_draft"` so the worker does not re-upload it and `/calendar` prompts the marketer ("Delivered to TikTok Inbox — finish posting in TikTok, then paste live URL or let Display sync match it"). Re-triggering Publish Now on an `inbox_draft` post is blocked unless the user explicitly resets it.
     - **Direct Post Mode (`publishCapability="direct"`):** Calls `POST /v2/post/publish/video/init/` with explicit user-confirmed `privacy_level`, comment/duet/stitch toggles, and commercial disclosure flags from `platformOptionsJson`; polls status until `PUBLISH_COMPLETE`, records `externalPostId`/`externalPostUrl`, marks `published`.
   - **Display API Stats Sync:** Calls `POST /v2/video/list/` and `POST /v2/video/query/` to ingest `view_count`, `like_count`, `comment_count`, `share_count` into `PostMetricSnapshot` (`source="tiktok_api"`).

---

## 8. Scheduled Auto-Publish Worker & Failure Recovery (`$0/mo`)

- **Endpoint:** `POST /api/v1/cron/publish-due` (also accepts `GET` for Vercel Cron compatibility).
  - Authenticated by `Authorization: Bearer <CRON_SECRET>` (`timingSafeEqual`) **or** valid Upstash QStash HMAC signature (`Upstash-Signature` verified with `QSTASH_CURRENT_SIGNING_KEY` / `QSTASH_NEXT_SIGNING_KEY`).
  - Note: Vercel Hobby allows 1×/day cron out of the box; for 5-minute or 15-minute publishing precision at `$0/mo`, **Upstash QStash Free Tier** (up to 500 scheduled messages/day, zero credit card) or a GitHub Actions scheduled workflow calls `POST /api/v1/cron/publish-due` every 15 minutes.
- **Atomic Claim & Stale-Lease Recovery (Zero Double-Posts, Zero Stuck Jobs):**
  - Uses `withCronAdminRls` only to list candidate due `(tenantId, postId)` rows where `publishMode = 'api_direct'`, `status IN ('scheduled', 'publishing')`, `scheduledFor <= NOW()`, and `(nextRetryAt IS NULL OR nextRetryAt <= NOW())`, bounded to `LIMIT 10` per tick to stay safely inside Vercel serverless timeouts.
  - For each `scheduled` candidate, opens a tenant-scoped `withTenantRls(tenantId)` atomic claim (`updateMany` transitioning `scheduled -> publishing` and incrementing `publishAttempts` only if `status = 'scheduled'`). If `count === 0`, another worker already claimed it — skip cleanly.
  - For `publishing` candidates with a `platformJobId` (async Instagram container or TikTok publish job), polls status and finalizes without re-uploading; if still incomplete after **30 minutes**, marks `failed` with timeout detail.
  - For crashed uploads (`status = 'publishing'`, `platformJobId IS NULL`, and `updatedAt < NOW() - 10 minutes`), recovers the stale lease by applying the retry/backoff rule (or marking `failed` if `publishAttempts >= 3`) so no post stays stuck forever.
- **Retry & Recovery:**
  - Transient errors (`429`, `5xx`, network timeout) reschedule with exponential backoff (`5 min → 20 min → 60 min`, max 3 attempts) while keeping `status = 'scheduled'` and recording `lastError`.
  - Permanent errors (`401` expired token, `400/422` media rejected, or attempt >= 3) transition to `status = 'failed'`, store sanitized `lastError`, emit `smm.post.publish_failed.v1`, and show **"Retry direct publish"** and **"Switch to Assisted Manual"** buttons in `/calendar`.
- **Canonical Events Added (AsyncAPI v3 `SmmDomainEvent`):**
  - `smm.account.connected.v1`, `smm.account.disconnected.v1`, `smm.account.expired.v1`, `smm.post.publish_failed.v1` (alongside existing `smm.post.published.v1` and `smm.metrics.synced.v1`).

---

## 9. UI Additions (MSBP Design System Parity)

### Text Sketch — `/settings` Connected Social Accounts
```
+-------------------------------------------------------------------------+
| Connected Social Accounts (Phase 2 — Direct Publishing & Live Insights) |
+-------------------------------------------------------------------------+
| [YouTube Shorts]  @MSBPMarketing     [Connected · Direct]   [Disconnect]|
|   Scopes: upload, readonly, analytics · Last synced: 12m ago            |
|                                                                         |
| [Instagram Reels] @msbp.official     [Connected · Direct]   [Disconnect]|
|   Business Account · IG Hashtag Budget: 8 / 30 tags used (7d rolling)   |
|                                                                         |
| [TikTok]          @msbp_app          [Connected · Inbox Draft] [Discon.]|
|   Direct Post Audit: Pending (videos send to TikTok Inbox cleanly)      |
+-------------------------------------------------------------------------+
```

### Key Screen Updates
1. **`/settings`:** Replaces the static Phase 2 Roadmap card with live **Connected Social Accounts** cards (showing setup-env status when credentials aren't configured yet, **Connect / Reconnect / Disconnect** for `workspace_admin`, read-only status for `marketer`/`viewer`, YouTube default privacy setting, and Instagram 7-day 30-tag budget progress bar).
2. **`/calendar`:** Adds **Publish mode** selector (`Assisted manual` vs `Direct auto-publish`), pre-flight readiness pills (Account connected, Direct MP4/R2 ready, Platform specs OK), TikTok Direct Post compliance options panel (privacy level, duet/stitch/comment toggles, commercial disclosure when in Direct mode), **Publish now** button, async processing status, and **Retry / Fallback to Assisted Manual** on failure.
3. **`/activity`:** Upgrades **"Sync YouTube stats"** into **"Sync connected platforms"** (syncs YouTube Data + Analytics, Instagram Reels Insights including `reach`, and TikTok Display API in one click with per-platform status summary pills) and surfaces `Reach` on Instagram Reels rows.
4. **`/trends`:** When Instagram is connected, **Refresh feeds** also refreshes budgeted watched hashtags via `ig_hashtag_search` (`source = "instagram_api"`), feeding real Instagram Reels hashtag co-occurrences directly into the **3D Tag Cloud Sphere**.

---

## 10. Verification & Sandbox Testing Strategy

- **Zero real social credentials required in CI:** Platform adapters (`youtube-publisher.ts`, `instagram-publisher.ts`, `tiktok-publisher.ts`) accept an injectable transport/fetch layer + support deterministic sandbox simulation (`SMM_SOCIAL_SANDBOX=true` in dev/CI only — blocked in production unless explicitly verified).
- **Dedicated Automated Suites:**
  - `npm run test:security` (`scripts/verify-rls.ts`): Extended to verify `FORCE ROW LEVEL SECURITY` on both `SocialAccountConnection` and the new `InstagramHashtagQuota` table (added to `prisma/rls/enable-rls.sql`).
  - `npm run test:social` (`scripts/verify-phase2-social.ts`): Verifies AES-256-GCM encryption/decryption + cross-tenant/cross-platform AAD tamper failure; OAuth CSRF state & PKCE verification; `workspace_admin`-only connect/disconnect RBAC; Media Delivery Gate blocking Drive/Dropbox viewer links for `api_direct`; atomic concurrent `publish-due` lease claim (zero double-publishes under `Promise.all`) + stale-lease recovery; 3x backoff retry & permanent failure transition; YouTube/Instagram/TikTok mocked publish & analytics sync; and Instagram 30-unique-hashtag/7-day hard quota cap under PG16 `smm_app` RLS.
  - **Playwright E2E (`tests/phase2-direct-publish.spec.ts`):** Verifies `/settings` Connected Accounts cards & RBAC, `/calendar` Direct Auto-Publish toggle + pre-flight checks + Publish Now flow, and `/activity` Sync Connected Platforms flow with zero console/hydration errors.
  - All 6 Phase 1 verification scripts + all 3 Phase 1 Playwright specs continue running in CI to guarantee zero regressions.

---

## 11. Architect Calls & Left to the Builder

### Technical Calls Made by Architect (Confirm While Reviewing)
1. **Separate encryption key (`SMM_TOKEN_ENCRYPTION_KEY`):** Kept strictly separate from `SMM_AUTH_SECRET` with per-tenant/platform GCM AAD binding so rotating session secrets never invalidates stored OAuth tokens and vice versa.
2. **TikTok defaults to Inbox Draft mode (`video.upload`) until `TIKTOK_DIRECT_POST_ENABLED="true"`:** Allows immediate live TikTok video transfer without waiting weeks for TikTok's Direct Post App Audit, then flips cleanly to Direct Post once approved.
3. **Zero-cost scheduling via `POST /api/v1/cron/publish-due` (CRON_SECRET + optional Upstash QStash signature):** Supports both Vercel Hobby daily cron and free 5–15 minute Upstash QStash triggers with zero paid queue subscriptions.
4. **Instagram `views` metric (not retired `plays`/`impressions`) + 30-tag/7d DB quota guard:** Matches Meta's 2025/2026 Graph API v27 contract and prevents rate-limit bans automatically.

### Left to the Builder
- Exact file layout under `src/lib/smm/social/` (vault, oauth, publishers, metrics sync, scheduler).
- Exact chunk size for TikTok `FILE_UPLOAD` streaming and YouTube resumable upload chunking (staying comfortably within Vercel serverless memory and timeout limits).
- Exact UI component decomposition for the Connected Accounts section and Direct Publish pre-flight drawer.
