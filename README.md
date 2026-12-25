# RepoDoctor

AI-powered security & code-health triage platform built with **Next.js (App Router)**, **TypeScript**, **Tailwind CSS**, **React Three Fiber**, **Docker Sandboxing**, **Claude API**, and **Supabase/PostgreSQL**.

---

## Architecture

- **Frontend & API (`src/`)**: Deployable on **Vercel**. Handles GitHub OAuth, encrypted token storage, Demo Mode, rate limiting, Claude API orchestration, 3D/2D flow visualization, SSE log streaming, and PR creation.
- **Sandbox Worker (`worker/`)**: Standalone Node + Docker HTTP service secured with `WORKER_SHARED_SECRET` (`x-worker-secret` header). Runs locally via Docker Compose or deploys to **Railway / Fly.io / Render** (since Vercel cannot run Docker containers).
- **Database (`supabase/schema.sql`)**: Supabase PostgreSQL for users, encrypted tokens, scan history, issues, 3D dependency graphs, test runs, PR links, and rate limits (with local `.repodoctor-data/store.json` fallback in dev).

---

## Environment Variables (`.env.example`)

Copy `.env.example` to `.env.local`:

| Variable | Purpose | Required in Prod? |
|---|---|---|
| `NEXT_PUBLIC_APP_URL` | App origin (`http://localhost:3000`) | Yes |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub OAuth App credentials | Yes (optional for Demo Mode) |
| `GITHUB_PUBLIC_ONLY` | `true` requests only `read:user public_repo`; `false` requests `read:user repo` | No (`false` default) |
| `SESSION_SECRET` | 32+ byte secret for HMAC-SHA256 `HttpOnly` session cookies | Yes |
| `TOKEN_ENCRYPTION_KEY` | 64 hex chars (32 bytes) for AES-256-GCM GitHub token encryption | Yes |
| `ANTHROPIC_API_KEY` | Server-side Claude API key | Yes (optional for Demo Mode) |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | Supabase project URL & service-role key | Yes |
| `WORKER_URL` / `WORKER_SHARED_SECRET` | URL & shared secret for the standalone sandbox worker | Yes on Vercel |
| `SANDBOX_MODE` | `docker` (default) or `local-static` | No |
| `MAX_REPO_SIZE_MB` / `SCAN_RATE_LIMIT_PER_HOUR` | Safety caps (`50` MB, `10` scans/hour default) | No |

### Minimal GitHub OAuth Scopes Explained
- `read:user`: Reads GitHub ID, login, name, and avatar for authentication.
- `repo` (or `public_repo` when `GITHUB_PUBLIC_ONLY=true`): Lists repositories, clones selected repos, pushes the `ai-fixes-<date>` branch, and opens Pull Requests.

---

## Quick Start (Local Development)

1. **Install dependencies**
   ```bash
   npm install --legacy-peer-deps
   ```
2. **Try Demo Mode immediately (no API keys or Docker required)**
   ```bash
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000) and click **Try demo**.
3. **Run unit tests**
   ```bash
   npm test
   ```

---

## Running the Sandbox Worker with Docker

1. Build the hardened analysis/test container image (`--network=none`, non-root user, ESLint, Bandit, Semgrep, pip-audit, pytest):
   ```bash
   docker build -f docker/Dockerfile.sandbox -t repodoctor-sandbox:latest .
   ```
2. Start the worker service (with Docker Compose or directly):
   ```bash
   docker compose up --build worker
   ```
   Or locally without Compose:
   ```bash
   cd worker && npm install && WORKER_SHARED_SECRET=dev-secret npm start
   ```
3. Set `WORKER_URL=http://localhost:4000` and `WORKER_SHARED_SECRET=dev-secret` in `.env.local`.

---

## Deployment

- **Next.js App -> Vercel**: Import the repo in Vercel, set all environment variables from `.env.example` (pointing `WORKER_URL` to your deployed worker), and run `supabase/schema.sql` in your Supabase SQL Editor.
- **Worker Service -> Railway / Fly.io / Render**: Deploy `worker/Dockerfile` with `WORKER_SHARED_SECRET`, `SANDBOX_MODE=docker`, and Docker socket/DinD support.

## Screenshots

*(Add screenshots of the 3D Neon Dependency Flow, Diff Viewer, and Sandbox Test Stream after running `npm run dev`.)*
