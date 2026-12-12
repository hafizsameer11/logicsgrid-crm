# Prompt: deploy LogicsGrid CRM on Dokploy

Paste everything below the line into Claude (for example Claude in Chrome) while you are signed in to your Dokploy dashboard. Sign in yourself first; Claude should not type your password. Have your domains and the contents of `.env.dokploy` ready: you paste the env values yourself in step 5.

---

Help me deploy a Docker Compose app on my Dokploy server. I'm already signed in to Dokploy in this browser. Work through the steps below in order, tell me what you see at each step, and stop and ask me if something doesn't match.

**The app**
- GitHub repo: `https://github.com/hafizsameer11/logicsgrid-crm` (branch `main`)
- Compose file in the repo: `./docker-compose.dokploy.yml`
- It defines six services in one file: `postgres`, `redis`, `migrate` (runs once, then exits), `web` (port 3100), `mcp` (port 3001), and `worker`. **Do not** create separate Postgres or Redis databases in Dokploy; the compose file runs its own.
- Domains (ask me for the real ones before step 6):
  - web: `crm.<my-domain>` → service `web`, port `3100`
  - MCP: `mcp.<my-domain>` → service `mcp`, port `3001`

**Steps**
1. **Project:** open Projects. Create a project called `LogicsGrid CRM`, or use an existing one if I say so.
2. **Service:** inside the project, choose Create Service → **Compose**. Name it `logicsgrid-crm` and set Compose Type to **Docker Compose** (not Stack).
3. **Source:** in the General tab, set the provider to GitHub. If GitHub isn't connected, stop and tell me, so I can connect it under Settings → Git. Pick the repo `hafizsameer11/logicsgrid-crm`, branch `main`, and set Compose Path to `./docker-compose.dokploy.yml`. Save.
4. **Isolated deployments:** in the Advanced tab, turn on **Isolated Deployments** and save. This stops the service names `postgres` and `redis` clashing with other apps on the server.
5. **Environment:** open the Environment tab and stop there. I will paste these six variables myself (don't invent values or type secrets): `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `ENCRYPTION_KEY`, `UNSUBSCRIBE_SECRET`, `PUBLIC_BASE_URL`. Wait until I say it's saved. Check that `PUBLIC_BASE_URL` starts with `https://` and matches the web domain.
6. **Domains:** in the Domains tab, add two domains:
   - Host `crm.<my-domain>`, service `web`, container port `3100`, path `/`, HTTPS on, certificate provider Let's Encrypt.
   - Host `mcp.<my-domain>`, service `mcp`, container port `3001`, path `/`, HTTPS on, certificate provider Let's Encrypt.

   Remind me that both DNS A records must point to the Dokploy server's IP.
7. **Deploy:** click Deploy and open the Deployments/Logs view. The first build takes a few minutes (pnpm install plus the Next.js build). Watch for:
   - `migrate` logs `All migrations have been successfully applied` (or "No pending migrations") and exits with code 0.
   - `web` logs `Ready` / `started server on ... 3100`.
   - `mcp` logs `MCP server on http://localhost:3001/mcp`.
   - `worker` logs `Worker running on BullMQ: send-due, sequence-steps, imap-sync, housekeeping`.

   If the build or a container fails, copy the exact error lines and show them to me. Don't change files in the repo.
8. **Check:** open `https://crm.<my-domain>/api/health` and confirm it returns `{"ok":true}`. Then open `https://mcp.<my-domain>/health`, which should also return `{"ok":true}`.
9. **Admin:** tell me to open `https://crm.<my-domain>` now and create the admin account myself. Until an admin exists, anyone who reaches the URL can create one.
10. **Backups (optional):** if Dokploy offers Volume Backups for this service and an S3 destination is set up, add a daily backup of the `pgdata` volume. Otherwise just tell me it's not set up.

**Rules for you**
- Don't delete anything, and never tick a "delete volumes" option.
- Don't change `POSTGRES_PASSWORD` after the first deploy.
- Don't type any password, key or token yourself; ask me to.
- Report what you did at the end: the project and service names, the domains added, the deploy status, and the health check results.
