# Social Media Marketing (SMM) Studio

Standalone vertical-video campaign platform for **YouTube Shorts, TikTok, and Instagram Reels**, built to prove real-world marketing ROI independently first and plug cleanly into the [Modular Small Business Platform (MSBP)](https://github.com/wtienzo/modular-small-business-platform) as `module.smm`.

---

## What's Included in Phase 1 (v1 — Campaign & Script Studio)

1. **Multi-Workspace Tenancy & Team RBAC (`/settings`, `/login`):**
   - PostgreSQL 16 `FORCE ROW LEVEL SECURITY` (`smm_app` `NOBYPASSRLS`) with `AsyncLocalStorage` transaction scoping (`src/lib/prisma.ts`), matching MSBP's tenant isolation contract.
   - Seeded `"MSBP Marketing"` workspace plus admin UI to spin up additional niche workspaces and manage teammates (`workspace_admin`, `marketer`, `viewer`).
   - Production-hardened Next.js 16 `src/proxy.ts` route guard, fail-closed `requireWorkspaceAuth()`, `httpOnly` HMAC-SHA256 sessions, and RFC 7807 `application/problem+json` error envelopes.
2. **Trend & Hashtag Radar + Interactive 3D Tag Cloud Sphere (`/trends`):**
   - Monitors **General trends**, **Category trends** (*Small Business, Restaurants, Games, Movies, Politics, Tech & AI*, plus unlimited custom categories), and **Hashtags** via free cloud-reliable feeds (YouTube Data API v3, Google Trends RSS, Google News Category RSS, optional Reddit OAuth, and manual capture).
   - **Interactive 3D Hashtag Tag Cloud Sphere:** Drag-to-orbit 3D Fibonacci sphere where hashtag typography scales with popularity/velocity, curved co-occurrence lines reveal hashtags frequently used together (`HashtagCoOccurrence`), clicking any tag opens the **Cluster Inspector** with paired counts and one-click AI post generation, plus an accessible **Table view** and full `prefers-reduced-motion` support.
3. **Gemini 2.5 Flash AI Post Studio (`/studio`):**
   - Generates platform-adapted vertical video briefs (0–3s hook, beat-by-beat script, visual/B-roll cues, caption, CTA, 9:16 storyboard preview, and Phase 3-ready `higgsfieldPromptJson`).
   - Enforces 2026 platform hashtag guardrails (**5-hashtag max** warning for Instagram Reels & TikTok; `#Shorts` signal for YouTube Shorts), prompt-injection sanitization, monthly workspace AI quotas, human-in-the-loop approval, and 1-click **Clone to all 3 platforms**.
4. **Campaigns, Calendar & Assisted Publish Kit (`/campaigns`, `/calendar`):**
   - Deterministic `utm_campaign` slugs and UTM link builder ready for MSBP CRM lead attribution.
   - Weekly/monthly calendar + Publish Queue with **Ready to post** drawer: attach finished 9:16 vertical MP4s via **External Links** (Google Drive, Dropbox, Loom, or direct CDN URLs with cloud-viewer safe handling) or optional **Cloudflare R2** presigned uploads (10 GB free, inline preview & automated spec checks), 1-click copy caption/hashtags, and **Mark published** with automatic YouTube Video ID extraction.
5. **Post Activity & Analytics Monitor (`/activity`):**
   - 14-day multi-platform performance chart, batched YouTube Shorts live stats sync (`videos.list`, 1 quota unit per 50 videos), manual metric snapshots, downloadable SMM CSV template + RLS-isolated CSV import, automatic hashtag engagement rate backfill, and Gemini **AI weekly retrospective**.

---

## Standalone 5-Phase SMM Product Roadmap

SMM maintains its own roadmap independent of MSBP. Native MSBP integration (Phase 4) is gated behind real-world campaign proof in Phase 1.5.

| Phase | Milestone | Core Capabilities | Budget |
| --- | --- | --- | --- |
| **Phase 1** *(Complete)* | **Standalone MVP — Campaign & Script Studio** | Multi-workspace RLS app, Trend & Hashtag Radar + **3D Tag Cloud Sphere**, Gemini AI Post Studio (HITL + 5-hashtag guardrail), Campaigns, Calendar + Assisted Publish Kit, External URL + optional Cloudflare R2, YouTube live stats + SMM CSV import, PG16 CI & Playwright E2E. | **$0/mo** |
| **Phase 1.5** *(Next)* | **Proving Ground — Dogfooding for MSBP** | Run live MSBP promotion campaigns across Shorts, TikTok, and Reels; A/B hook & hashtag attribution, CSV analytics export, prompt refinement, and Proof-Gate KPIs. | **$0/mo** |
| **Phase 2** | **Direct Auto-Publishing, OAuth Analytics & IG Hashtag API** | Schedule & publish directly from SMM via YouTube Data API v3 (`videos.insert`), Instagram Graph API (`media` → `media_publish`, Insights API, and official `ig_hashtag_search` budgeted within 30 unique tags / 7d), and TikTok Content Posting API (`video.upload` → `video.publish` post-audit). | **$0/mo** *(official free APIs)* |
| **Phase 3** | **AI Video Generation — Higgsfield API** | Connect **`api.higgsfield.ai`** (50+ video/image models) straight to `PostRecommendation.higgsfieldPromptJson`: 1-click 9:16 rendering with per-clip cost confirmation, async webhooks/polling, auto-save to Cloudflare R2 before 7-day retention expiry, and workspace spend caps. | **Pay-as-you-go** *(prepaid USD balance)* |
| **Phase 4** | **MSBP Native Module Integration (`module.smm`)** | Plug proven SMM into MSBP: `TenantEntitlement` & Stripe tier gating, unified `msbp_session` SSO, AsyncAPI v3 event bus wiring, closed-loop UTM → MSBP CRM/Booking revenue attribution, and AI Copilot daily briefing synergy. | Shared MSBP hosting |

---

## Local Development Setup

```bash
# 1. Start PostgreSQL 16
docker run -d --name smm-pg16 \
  -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=smm_db \
  -p 5432:5432 postgres:16-alpine

# 2. Install dependencies & configure .env
npm install
cp .env.example .env

# 3. Push schema, enable PostgreSQL 16 RLS, and seed starter workspace
DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/smm_db" npx prisma db push
docker exec -i smm-pg16 psql -v ON_ERROR_STOP=1 -U postgres -d smm_db < prisma/rls/enable-rls.sql
DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/smm_db" npm run db:seed

# 4. Run dev server (uses non-superuser smm_app role)
DATABASE_URL="postgresql://smm_app:smm_app_dev_password@127.0.0.1:5432/smm_db" \
  SMM_AUTH_SECRET="local-dev-secret-at-least-32-characters-long" \
  npm run dev
```

Seeded local demo credentials (hidden automatically in production unless `NEXT_PUBLIC_DEMO_MODE=true`):
- Admin: `admin@msbp-smm.io` / `SmmDemo2026!`
- Marketer: `marketer@msbp-smm.io` / `SmmDemo2026!`

## Verification Commands

```bash
npm run lint
npx tsc --noEmit
npm run build
DATABASE_URL="$SMM_APP_DATABASE_URL" npm run test:security
DATABASE_URL="$SMM_APP_DATABASE_URL" npm run test:auth
DATABASE_URL="$SMM_APP_DATABASE_URL" npm run test:trends
DATABASE_URL="$SMM_APP_DATABASE_URL" npm run test:ai
DATABASE_URL="$SMM_APP_DATABASE_URL" npm run test:calendar
DATABASE_URL="$SMM_APP_DATABASE_URL" npm run test:activity
DATABASE_URL="$SMM_APP_DATABASE_URL" CI=true npm run test:pw
```

See [DEPLOYMENT_GUIDE.md](./DEPLOYMENT_GUIDE.md) for $0/mo Vercel Hobby + Neon PostgreSQL 16 deployment steps.
