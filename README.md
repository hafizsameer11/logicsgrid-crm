# LogicsGrid CRM

A self-hosted outreach CRM for selling white-label web and AI work to agencies. You use it through the web app. Claude uses it through an MCP server. Both go through the same service layer (`packages/core`), so Claude can't get around any rule the UI enforces.

**Status: phases 1 and 2.** Leads, contacts, the pipeline, tasks, notes, CSV import, the activity log, the REST API, the MCP server, the email composer and the approval queue (phase 1), plus real sending over SMTP, time-based scheduling, mailbox caps with warm-up, sequences that stop on reply, IMAP reply sync with classification, and a unified inbox (phase 2).

## Layout

```
apps/web       Next.js 15 app: UI + REST API (/api/v1) + OpenAPI (/api/v1/openapi.json)
apps/mcp       MCP server (Streamable HTTP; OAuth sign-in or API-key bearer) on :3001/mcp
apps/worker    BullMQ worker (phase 1: housekeeping only)
packages/core  Prisma schema, services, validation, email rendering, business rules
```

Every write goes through a service function in `packages/core` and records an `activity_log` row with `actor = user | claude`.

## Run it locally (macOS, no Docker)

You need Node 20+ and Postgres 16. Redis is optional locally: without `REDIS_URL` the worker runs its jobs on a built-in timer. Docker Compose uses Redis with BullMQ.

```bash
brew install postgresql@16
brew services start postgresql@16
createuser -s crm 2>/dev/null; psql postgres -c "ALTER USER crm WITH PASSWORD 'crm';"
createdb -O crm logicsgrid_crm
createdb -O crm logicsgrid_crm_test

cp .env.example .env
# put a key in ENCRYPTION_KEY and another in UNSUBSCRIBE_SECRET:
openssl rand -base64 32

corepack enable          # gives you pnpm
pnpm install
pnpm db:deploy           # apply migrations
pnpm db:seed             # optional demo data (8 agencies, 3 templates)
pnpm dev                 # web on http://localhost:3100, MCP on http://localhost:3001/mcp, plus the sending worker
```

Open http://localhost:3100. The first visit asks you to create the admin account. Then:

1. **Settings → Your account:** turn on 2FA.
2. **Settings → Business details:** add your postal address. Every cold email gets it, plus the unsubscribe line. Pre-send checks block emails until it's set.
3. **Settings → Sending mailboxes:** add a mailbox on your *sending* domain. Hostinger defaults are filled in (smtp.hostinger.com:465, imap.hostinger.com:993).
4. **Import:** upload your Agency Leads sheet. In Google Sheets, use File → Download → CSV.

If you get locked out, run `pnpm create-admin`. It creates or resets an admin account from the terminal.

To see the phase 2 screens with data, `cd packages/core && npx tsx scripts/demo-phase2.ts` adds a demo sequence, a few scheduled emails and three fake replies. It sends nothing.

## Leads workspace

`/leads` (top of the sidebar) answers "who should I email next, and where is each lead". Each company's stage is
worked out from its contacts, drafts, replies and follow-ups in one SQL query (`packages/core/src/services/leads.ts`);
nothing is stored, so it can't drift. First match wins:

excluded (competitor, status not active, or tagged `exclude`) → do not contact (every emailed address unsubscribed,
invalid or bounced) → interested → replied (out-of-office and bounces don't count) → in sequence (sent, follow-ups
running) → emailed → queued → awaiting approval → drafted → ready (best contact has a verified email) → ready
(catch-all) (best email unverified or risky) → needs contact. Bounced and not-interested are flags on the row.
The best contact is a decision maker first, then the best email status.

Category tabs come from `segment` and tags (Apollo batches appear from `apollo-YYYY-MM` tags). Bulk actions: create
drafts from a template ({{firstName}}, {{company}}, {{customLine}} filled; rows it can't write to are skipped and
counted by reason), submit for approval, tag, exclude with a reason (cancels unsent email), set fit score, export CSV.
Saved views live in the `saved_views` table. API: `GET /api/v1/leads`, `/leads/counts`, `/leads/today`, `/leads/{id}`,
`POST /leads/bulk`; MCP: `list_leads`, `lead_stage_counts`, `bulk_create_drafts`.

Raw SQL in core uses the small builder in `packages/core/src/sql.ts`, not `Prisma.sql`: under Next.js a second copy
of Prisma's Sql class gets loaded and nested fragments are then sent as parameters.

## Scheduling and sending

Nothing goes out unless an admin approved it. When an email is approved it gets a send time from these rules, checked in this order:

- **Mailbox window** (Settings → mailbox): the hours and days a mailbox may send, in the mailbox's time zone. All day, every day by default.
- **Recipient business hours** (Settings → Sending rules): 09:00–17:00, Monday to Friday, in the recipient's own time zone. The zone comes from the contact, else from the company's country (UK, US, AU, NZ and others), else the fallback zone. Replies to someone who wrote in skip this rule.
- **Daily cap with warm-up:** a new mailbox starts at 5 a day and adds 2 a day until it reaches its cap (30 by default).
- **Spacing:** a random 4–9 minute gap between sends from one mailbox.
- **Sequence send time:** each step can ask for a time of day (for example 09:30 recipient time); it's kept even when a weekend pushes the email to Monday.

When you approve, pick **Next available time**, **Not before…** a time, or **Exactly at…** a time, and read that time as the recipient's, the mailbox's or yours. The dialog previews the result live. An exact time that breaks a hard rule (in the past, outside the recipient's hours, cap full) is refused with the next allowed time. The **Schedule** page shows capacity per mailbox per day and every queued email, with reschedule, unschedule and retry.

The worker (`apps/worker`) sends due emails every minute, drafts sequence steps every 5 minutes, and syncs IMAP every 5 minutes. Just before sending it re-checks unsubscribes, bounces and the cap. Failed sends retry 3 times; a hard bounce marks the contact bounced and stops their sequences. Replies stop sequences (out-of-office doesn't), and "unsubscribe" replies unsubscribe the contact.

## Environment variables

| Variable | Needed by | What it is |
| --- | --- | --- |
| `DATABASE_URL` | all | Postgres connection string |
| `TEST_DATABASE_URL` | tests | A **separate** database. Tests wipe it on every run. |
| `ENCRYPTION_KEY` | web, mcp | 32 bytes, base64. Encrypts mailbox passwords and 2FA secrets (AES-256-GCM). Back it up: without it, stored mailbox passwords can't be read. |
| `UNSUBSCRIBE_SECRET` | web | Signs unsubscribe links. Falls back to `ENCRYPTION_KEY`. |
| `PUBLIC_BASE_URL` | web | Public URL used in unsubscribe links. Settings can override it. |
| `MCP_PORT` | mcp | Default 3001 |
| `REDIS_URL` | worker | Phase 2 jobs |
| `SEED_ADMIN_*` | seed | Optional: creates an admin during `pnpm db:seed` |
| `POSTGRES_PASSWORD`, `CRM_DOMAIN`, `MCP_DOMAIN` | docker compose | Production only |

## Roles and rules

| | Write drafts | Submit for approval | Approve / reject | Send | Settings, users, keys |
| --- | --- | --- | --- | --- | --- |
| Admin | yes | not needed | yes | phase 2 | yes |
| Member | yes | yes | no | no | no |
| Claude (API key) | yes | yes | **never** | **never** | no |

The server enforces these hard rules in `packages/core`, never only in prompts:

- Emails can't be submitted or approved for contacts marked **unsubscribed** or **bounced**.
- **Daily cap** per mailbox (default 30). It's checked when you schedule. Phase 2's sender will check it again.
- Every cold email gets the **unsubscribe line and business address**. Pre-send checks fail without them.
- **Deletes are soft.** For members and Claude, a delete becomes an approval request.
- **Only admins approve.** Claude's API keys have role `claude` and can't approve, whatever scopes they hold.

Email lifecycle: `draft → pending_approval → approved → scheduled → sent`. A rejection goes back to the author as `rejected`, with the admin's comment. Editing it turns it back into a draft. Every step is saved as a version, so you can see who wrote, changed, approved and scheduled each email.

What gets sent: `multipart/alternative` (HTML plus generated plain text, UTF-8), simple inline-styled HTML, no tracking pixel. It includes `List-Unsubscribe` and `List-Unsubscribe-Post` for one-click unsubscribe, and `In-Reply-To` / `References` when replying. To check the exact MIME output, call `GET /api/v1/emails/{id}/mime`.

## Connect Claude (MCP)

The MCP endpoint is `https://<MCP_DOMAIN>/mcp`, or `http://localhost:3001/mcp` locally. Keys in the URL (`?key=`) are refused, because URLs end up in logs.

**claude.ai / Claude Desktop (sign-in):** go to Settings → Connectors → Add custom connector, enter `https://<MCP_DOMAIN>/mcp` and leave the OAuth fields empty. Claude registers itself, opens the CRM's sign-in page, and you click **Allow** as an admin. That creates a Claude key named "Claude (signed in)" in **Settings → API keys**; revoke it there to disconnect. Access tokens last an hour and refresh on their own. The server must be public with HTTPS, because claude.ai connects from Anthropic's servers.

**Claude Code (API key):** in **Settings → API keys**, create a key with scopes `read` and `write` (it's shown once), then:
```bash
claude mcp add --transport http logicsgrid-crm https://<MCP_DOMAIN>/mcp --header "Authorization: Bearer lgc_xxx.yyy"
```

Tools: `search_leads`, `get_company`, `get_contact`, `create_lead`, `update_lead`, `add_contact` (another person at an existing company), `bulk_import`, `set_fit_scores` (score up to 500 companies per call; `search_leads` with `unscored: true` finds the ones without a score), `verify_email`, `add_note`, `create_task`, `move_deal_stage`, `get_stats`, `list_templates`, `draft_email` (creates a draft and submits it for approval; can reply in a thread and suggest a send time), `get_draft`, `update_draft` (fix the subject or body of a draft, including one waiting for approval; it is resubmitted), `get_approval_status`, `delete_records` (creates an approval request only), `send_email` and `enroll_in_sequence` (both create approval requests only), `preview_send_time`, `get_schedule`, `list_sequences`, `list_inbox`, `get_thread`, `classify_reply`.

## Sending safety

- **Verification before approval.** Add a MillionVerifier or ZeroBounce key in **Settings → Email verification**. When an admin approves an email, the address is checked if it hasn't been in the last 60 days (configurable). Invalid addresses are refused; catch-all and unknown results are allowed unless you turn that off. With no service set up, only addresses marked valid can be approved.
- **Bounces stop everything.** A hard bounce at send time, a bounce message in the inbox, a reply tagged as a bounce, or a contact marked bounced or invalid: the contact's sequences stop and every unsent email to them is cancelled.
- **One running sequence per company.** Enrolling a second person at a company that already has someone in an active or paused sequence is skipped with the reason.
- **Follow-ups on approval.** Approving a first cold email can queue follow-ups on day 3 and day 7 (on by default; Settings → Email verification and tests). They thread under the first email, are written 24 hours before they're due and wait for approval, and stop on any reply, bounce or unsubscribe. Edit the wording in Sequences → "Follow-ups after a first email".
- **One-click scheduling.** "Next weekday, 9am their time", "Tomorrow morning", a weekdays-only switch, and bulk approve that spreads a batch over chosen days. On the Schedule page, drag an email to another day.
- **Start follow-ups on a sent email.** A sent first cold email has a "Start follow-ups" button: the same follow-up sequence, timed from its real send date and threaded on its Message-ID. Refused if they've already replied.
- **Spread across weekdays.** Approve selected now defaults to filling each weekday up to the mailbox's daily limit (warm-up included), and shows every email's send time before you confirm.
- **Replies from colleagues.** A reply from an address that isn't a contact, at a known company's domain, is kept against the company (it stops that company's follow-ups and moves the deal), and the thread offers "Link to contact".
- **Pipeline moves on its own.** First email sent: New/Researched → Contacted. Reply: → Replied. "Not interested" or unsubscribe: → Lost with the reason. Research marked done: New → Researched. An hourly pass catches up deals whose mail didn't move them, but never undoes a move you made by hand. Cards show the last email, the next one due, and bounced addresses.
- **Styled emails.** Drafts with their own styling open in an HTML view so the visual editor can't strip them, and CSS written in a `<style>` block is copied onto each element when sending, because Gmail and Outlook drop `<style>` blocks.
- **Send now (internal tests).** In the schedule picker, "Send now" ignores business hours, the daily cap and spacing. The mailbox must still be active and not paused.

Example prompt: *"Find UK design agencies with fit 70+ still in New, research each one, add a note, and draft a first email from the 'First touch' template."* Then review the drafts in **Approvals**.

## REST API

Base `/api/v1`. Authenticate with `Authorization: Bearer <api key>`, or the web session cookie. The OpenAPI 3 spec is at `/api/v1/openapi.json`. Scopes: `read` for GETs, `write` for creating and editing, `send` for approval actions (which are also admin-only). Errors look like `{ "error": { "code", "message", "details" } }`. Business-rule failures return HTTP 422.

## Tests

```bash
pnpm test     # needs TEST_DATABASE_URL; covers services, rules, email rendering, MIME, auth and the MCP tools
```

## How it's split

There is no separate "backend" server for the UI: the **web** service (Next.js) serves both the pages and the REST API at `/api/v1`. Everything else runs as its own service, and they all share the same business rules in `packages/core`:

| Service | What it does | Public? |
|---|---|---|
| `web` | UI and REST API, port 3100 | yes: `crm.yourdomain.com` |
| `mcp` | MCP server for Claude, port 3001, `/mcp` | yes: `mcp.yourdomain.com` |
| `worker` | sends due emails, drafts sequence steps, syncs IMAP | no |
| `migrate` | applies database migrations on each deploy, then exits | no |
| `postgres`, `redis` | data and job queue | no |

All four app services use one Docker image; only the start command differs.

## Deploy on Dokploy

1. **DNS:** point two A records at the Dokploy server, for example `crm.yourdomain.com` and `mcp.yourdomain.com`.
2. **Push this folder to a Git repo** (GitHub, GitLab or any Git URL) that Dokploy can reach.
3. In Dokploy: **Create Service → Compose**, type **Docker Compose**. Pick the repo and branch, and set **Compose Path** to `./docker-compose.dokploy.yml`.
4. **Advanced → Isolated Deployments:** turn it on, so the `postgres` and `redis` names can't clash with other apps on the same server.
5. **Environment:** add one line, `PUBLIC_BASE_URL=https://crm.yourdomain.com`. The database password and the app keys are generated on the first deploy and kept in the `secrets` volume. Back them up once: in Dokploy open a terminal on the `worker` container and run `cat /secrets/app.env`. Without `ENCRYPTION_KEY`, saved mailbox passwords can't be read.
6. **Domains:** add `crm.yourdomain.com` → service `web`, port `3100`, HTTPS on. Add `mcp.yourdomain.com` → service `mcp`, port `3001`, HTTPS on.
7. **Deploy.** The first build takes a few minutes. `migrate` runs, exits, and then `web`, `mcp` and `worker` start. Check them in the Logs tab.
8. Open `https://crm.yourdomain.com` straight away and create the admin account. Until an admin exists, anyone who reaches the URL can create one.
9. **Backups:** in Dokploy, add a **Volume Backup** for the `pgdata` volume to S3, or run `pg_dump` from a scheduled job.

Each push to the branch can redeploy automatically if you turn on Auto Deploy. Migrations run on every deploy.

## Deploy on a VPS without Dokploy (Docker Compose + Caddy)

Any VPS with 2 GB+ RAM works, including a Hostinger VPS.

```bash
# on the server
git clone <your repo> /opt/logicsgrid-crm && cd /opt/logicsgrid-crm
cp .env.example .env
# fill in: ENCRYPTION_KEY, UNSUBSCRIBE_SECRET, POSTGRES_PASSWORD,
# CRM_DOMAIN=crm.yourdomain.com, MCP_DOMAIN=mcp.yourdomain.com,
# PUBLIC_BASE_URL=https://crm.yourdomain.com
# (DATABASE_URL and REDIS_URL are set by compose)
docker compose up -d --build
```

Point both DNS names at the server first. Caddy gets the TLS certificates automatically. Migrations run in the `migrate` service before the apps start. After that:

- Open `https://crm.yourdomain.com` and create the admin account. Do this immediately: until an admin exists, anyone who reaches the URL can create one.
- Back up daily with cron: `0 3 * * * cd /opt/logicsgrid-crm && ./scripts/backup.sh`, then sync `backups/` off the server.
- Rate limits are in-memory per process. That's fine on one box. Add Cloudflare or Caddy rate limiting if you expose the server widely.

## Not tested yet

Sending and IMAP have been tested against a stubbed transport, not a live Hostinger mailbox. Use **Settings → mailbox → Test** first, then send a test to yourself before approving real outreach.
