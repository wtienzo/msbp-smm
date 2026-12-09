# SMM Studio — $0/mo Production Deployment Guide (Vercel Hobby + Neon PostgreSQL 16)

This guide deploys **SMM Studio (`wtienzo/msbp-smm`)** independently of MSBP at **$0/mo** infrastructure cost while enforcing full PostgreSQL 16 Row-Level Security (`FORCE ROW LEVEL SECURITY`), fail-closed authentication, and MSBP-compatible integration contracts.

---

## 1. Provision Neon PostgreSQL 16 ($0/mo Free Tier)

1. Create a new Neon project (PostgreSQL 16) in [console.neon.tech](https://console.neon.tech).
2. Copy the **Owner** connection string (`ADMIN_DATABASE_URL`).
3. Push the Prisma schema and seed the default `"MSBP Marketing"` workspace from your local machine or CI:
   ```bash
   export DATABASE_URL="<NEON_OWNER_CONNECTION_STRING>"
   npx prisma db push
   npm run db:seed
   ```
4. Open the **Neon SQL Editor**, paste [`prisma/rls/enable-rls.sql`](./prisma/rls/enable-rls.sql), **replace `'smm_app_dev_password'` on line 18 with a strong random password** (`openssl rand -hex 24`), and execute it.
   - Note: Re-running `enable-rls.sql` after future migrations will **never** overwrite your rotated `smm_app` password.
5. Construct your runtime `DATABASE_URL` using the non-superuser `smm_app` role (`NOBYPASSRLS`):
   ```text
   postgresql://smm_app:<YOUR_ROTATED_PASSWORD>@<YOUR_NEON_HOST>/neondb?sslmode=require
   ```
6. Verify RLS enforcement against Neon before exposing production:
   ```bash
   DATABASE_URL="postgresql://smm_app:<YOUR_ROTATED_PASSWORD>@<YOUR_NEON_HOST>/neondb?sslmode=require" npm run test:security
   ```

---

## 2. Deploy to Vercel Hobby ($0/mo)

1. Import `wtienzo/msbp-smm` in [vercel.com/new](https://vercel.com/new).
2. Leave Framework Preset as **Next.js** (Build Command: `npm run build`, which runs `prisma generate && next build`).
3. Configure **Required** Environment Variables in **Project Settings → Environment Variables**:
   - `DATABASE_URL` — your Neon `smm_app` (`NOBYPASSRLS`) connection string.
   - `SMM_AUTH_SECRET` — strong random 64-character secret (`openssl rand -hex 32`). Production refuses to sign/verify tokens if missing or shorter than 32 chars.
   - `NEXT_PUBLIC_DEMO_MODE` — leave unset or `"false"` so demo credentials are completely omitted from production `/login` HTML and client bundles.
4. Configure **Optional $0/mo Enhancements** whenever ready:
   - **Gemini AI Post Studio:** Set `GEMINI_API_KEY` (Google AI Studio free tier) and optionally `SMM_AI_MONTHLY_CALL_LIMIT` (default `250`). Without a key, SMM gracefully uses deterministic briefs and retrospectives.
   - **YouTube Shorts Trends, Hashtags & Auto-Stats:** Set `YOUTUBE_API_KEY` (Google Cloud Console → YouTube Data API v3, 10,000 free units/day). Google Trends RSS and Google News Category RSS work automatically with zero keys.
   - **Cloudflare R2 Direct 9:16 Video Uploads (10 GB free, zero egress):**
     1. Create an R2 bucket in Cloudflare and configure bucket CORS to allow `PUT` and `GET` from your Vercel domain (`https://<your-app>.vercel.app`).
     2. Set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME` (and optionally `R2_PUBLIC_BASE_URL` if using a public custom domain; private buckets automatically serve fresh presigned GET URLs on read).
     3. Without R2, external links (Google Drive, Dropbox, Loom, or direct HTTPS MP4 CDN URLs) work immediately at $0/mo.
   - **Optional Daily Feed Refresh (Vercel Hobby Cron — 1x/day free):** Set `CRON_SECRET` (`openssl rand -hex 24`) and schedule `GET /api/v1/cron/daily-refresh` with `Authorization: Bearer <CRON_SECRET>`.

---

## 3. Post-Deploy Security Checklist

1. **Rotate seeded passwords immediately:** Sign in as `admin@msbp-smm.io` / `SmmDemo2026!`, create your real `workspace_admin` account in `/settings`, and deactivate the seeded demo accounts (`admin@msbp-smm.io`, `marketer@msbp-smm.io`).
2. **Smoke-check the production security lock:**
   ```bash
   # Unauthenticated root must redirect (307 -> /login)
   curl -sI https://<your-app>.vercel.app/ | grep -iE "^HTTP|^location"

   # Internal APIs must reject unauthenticated requests with RFC 7807 401 ERR-4010
   curl -s https://<your-app>.vercel.app/api/v1/trends

   # /login HTML must contain zero demo password strings
   curl -s https://<your-app>.vercel.app/login | grep -i "SmmDemo2026" || echo "OK: no demo password in prod HTML"
   ```
3. **Confirm GitHub Actions CI is green:** Every push to `main` validates Conventional Commits, PostgreSQL 16 `FORCE ROW LEVEL SECURITY`, all 6 backend/security verification suites, ESLint, TypeScript, production build, and Playwright Chromium E2E tests.
