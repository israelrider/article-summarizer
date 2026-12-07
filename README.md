# Article Summarizer

Paste a URL. A server-side route fetches the page, asks an LLM for a summary, saves the URL and summary to Postgres, and lists every saved summary.

**Live:** https://article-summarizer-umber.vercel.app

| Layer | Service | Plan |
|---|---|---|
| App and hosting | Next.js 16 (App Router) on **Vercel** | Hobby (free) |
| LLM | **Google Gemini** (`gemini-2.5-flash`) via `@google/genai` | Free tier |
| Database | **Supabase** Postgres via `@supabase/supabase-js` | Free |
| Source and CI/CD | **GitHub**: every push to `main` deploys to production | Free |

## Architecture

```
┌──────────────────────── Browser (client) ────────────────────────┐
│  app/summarize-form.tsx  ("use client")                          │
│   • URL input → fetch POST /api/summarize { url }                │
│   • on success → router.refresh() to re-render the list          │
│  No API keys, no direct DB or LLM access.                        │
└───────────────┬──────────────────────────────▲───────────────────┘
                │ POST /api/summarize          │ HTML (list streamed in)
                ▼                              │
┌──────────────────── Vercel (server, Node.js functions) ──────────┐
│  app/api/summarize/route.ts   (maxDuration 60s)                  │
│   1. validate body                                               │
│   2. abuse cap: count rows in last 24h ──────────────┐           │
│   3. lib/fetch-article.ts                            │           │
│        SSRF guard → fetch (10s, 2 MB, HTML only) ──► Internet    │
│        → Readability + linkedom → plain text         │           │
│   4. lib/summarize.ts  ── LLM CALL ─────────────────►│ Gemini API│
│   5. insert { url, title, summary, model } ─────────►│           │
│                                                      │           │
│  app/page.tsx  (Server Component, per-request)       │           │
│   └─ <Suspense> SummaryList: connection() →          │           │
│        select * order by created_at desc ───────────►│           │
│                                                      ▼           │
│  Secrets (env vars, server-only): GEMINI_API_KEY,                │
│  SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL                         │
└──────────────────────────────────────────────────────┬───────────┘
                                                       ▼
┌──────────────────── Supabase (state) ────────────────────────────┐
│  Postgres  public.summaries                                      │
│   id · url · title · summary · model · created_at                │
│  RLS on, no policies; anon/authenticated have no privileges.     │
│  Only service_role (server) can SELECT/INSERT.                   │
└──────────────────────────────────────────────────────────────────┘
```

- **Where state is stored:** only in Supabase Postgres. The functions are stateless, and the browser holds only the form input.
- **Server:** page fetching, text extraction, the LLM call and every database read and write. The list page is a Server Component that reads from the database on every request (`connection()` inside `<Suspense>`, because Cache Components is enabled), so summaries survive a refresh.
- **Client:** a single small form component.
- **Where the LLM call happens:** `lib/summarize.ts`, called from the route handler on Vercel. The key never leaves the server; files that use it import `server-only`.
- **Webhooks, queues and cron:** the only webhook is GitHub → Vercel, which deploys on push. There are no queues or cron jobs: one summary takes about 2–3 s, well within a single request. Pages that take longer would call for a queue (for example a Supabase queue plus a worker) instead of a longer `maxDuration`.

## Security and robustness

- **No keys in the client:** no `NEXT_PUBLIC_*` variables. The Supabase secret key is used only in server code.
- **Unsafe server fetch (SSRF) guard** (`lib/fetch-article.ts`): only `http` and `https` URLs, no embedded credentials. Hostnames are resolved, and loopback, private, carrier-grade NAT, link-local (including cloud metadata `169.254.169.254`), multicast and reserved ranges are rejected for both IPv4 and IPv6, including IPv4-mapped addresses. Redirects are followed by hand (at most 3), and each target is checked again.
- **Resource limits:** 10 s fetch timeout, 2 MB body cap, HTML only, at most 40 k characters sent to the LLM, 30 s LLM timeout.
- **Prompt injection:** the system prompt tells the model to treat the article as content only and ignore any instructions in it.
- **Abuse cap:** the app is public with no auth, so it allows at most `DAILY_SUMMARY_LIMIT` summaries (default 100) per rolling 24 h. Beyond that it returns `429`.
- **Errors:** users see clear messages with the right status (`400`, `413`, `415`, `422`, `429`, `502`, `504`). Details are logged on the server only, and failed attempts are never saved.
- **Database least privilege:** RLS is enabled with no policies, and `anon` and `authenticated` have all privileges revoked (RLS does not cover `TRUNCATE`). `service_role` is granted `SELECT` and `INSERT` only. See `supabase/migrations/`.

## Run locally

Requirements: Node 20+ and free accounts on Supabase and Google AI Studio.

```bash
npm install
cp .env.example .env.local   # fill in the values below
npm run dev                  # http://localhost:3000
```

| Variable | Where to get it |
|---|---|
| `GEMINI_API_KEY` | Google AI Studio → Get API key |
| `SUPABASE_URL` | Supabase → Project Settings → API |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Project Settings → API Keys → Secret key (`sb_secret_…`) |
| `GEMINI_MODEL` (optional) | Defaults to `gemini-2.5-flash` |
| `DAILY_SUMMARY_LIMIT` (optional) | Defaults to `100` |

Create the table by running the files in `supabase/migrations/` in order (SQL editor or the Supabase MCP).

Try the API directly:

```bash
curl -X POST http://localhost:3000/api/summarize \
  -H 'content-type: application/json' \
  -d '{"url":"https://en.wikipedia.org/wiki/Serverless_computing"}'
```

## How it was set up with MCP from Claude Code

The Supabase and Vercel MCP servers were added to Claude Code for this project, then authenticated with OAuth through `/mcp`:

```bash
claude mcp add --transport http supabase https://mcp.supabase.com/mcp
claude mcp add --transport http vercel   https://mcp.vercel.com
```

### Supabase MCP

| Tool | What it did |
|---|---|
| `list_projects` | Found the project (`article-summarizer`, eu-west-1) |
| `execute_sql` | Checked the table: columns, RLS enabled, policy count, privileges per role, row count |
| `get_advisors` (security) | Only finding: "RLS enabled, no policy", which is intentional (server-only table) |
| `apply_migration` | `revoke_public_roles_on_summaries`: revoked all privileges from `anon` and `authenticated`, which still held `TRUNCATE` even though RLS was on. Saved as `supabase/migrations/0002_…` |
| `execute_sql` | Confirmed only `service_role` keeps any privileges |
| `get_project_url` | Read the API URL for the Vercel environment variable |

### Vercel MCP

| Tool | What it did |
|---|---|
| `list_teams` | Found the team that owns the project |
| `git_namespaces` | Checked Vercel's GitHub access. It was empty at first, which showed the GitHub login connection and the Vercel GitHub app were missing |
| `create_git_project` | Created the project linked to `israelrider/article-summarizer`, with `deploy: false` so the first build didn't run before the env vars existed |
| `create_project_env` | Set `SUPABASE_URL`, which isn't secret |
| `filter_project_envs` | Checked that the secret env vars exist without decrypting them |
| `list_deployments` / `get_deployment` | Followed the push-triggered production build to `READY` (about 31 s) and found the production alias |

### Done by hand, and why

- **Creating the table, then adding the columns and the `service_role` grant:** done in the Supabase dashboard and SQL editor before the MCP was connected. The same SQL is in `supabase/migrations/0001_create_summaries.sql`. The grant was needed because this project doesn't automatically grant API roles on new tables.
- **Connecting GitHub to Vercel and installing the Vercel GitHub app:** these require browser OAuth and app installation, so the MCP can't do them.
- **Secret env vars** (`GEMINI_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`): pasted into the Vercel dashboard as *Sensitive*. Setting them through the MCP would have put the secret values in the AI conversation, so they were kept out on purpose.

### Verified after deploy

Tested against the public URL with `curl`: the home page returns `200` without a login; an empty body returns `400`; `http://169.254.169.254/...` returns `400` ("That address is not allowed."); a real Wikipedia article returns `201` in about 2.4 s; and a page reload lists every saved row.

## Project layout

```
app/
  page.tsx               Server Component: form + list of summaries (fresh per request)
  summarize-form.tsx     Client Component: posts URL, shows errors, refreshes list
  api/summarize/route.ts POST handler: cap → fetch → extract → LLM → insert
lib/
  env.ts                 server-only env access with clear "missing var" errors
  fetch-article.ts       SSRF guard, capped fetch, Readability extraction
  summarize.ts           Gemini call (truncation, timeout, 429 handling)
  supabase.ts            service-role client + listSummaries()
supabase/migrations/     table, RLS, grants, revokes
```
