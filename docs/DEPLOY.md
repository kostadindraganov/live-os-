# Deploy on Coolify

Not done yet. Written for whoever does it after review.

1. New application from this repository, build pack **Dockerfile**, port `3000`, health check `/api/health`.
2. Persistent volume on `/data`, writable by user `node` (1000). If it cannot be opened, the server stops at start, so
   the health check fails and a rolling deploy does not switch to it. It holds sessions and login attempts. Losing it signs you out and forgets which
   requests were answered, so a request less than 24 hours old could be answered again. Back it up once approvals are on.
   Do not set `LIVEOS_DB_PATH` on Coolify: the image sets `/data/live-os.db`. The first line of the log says where sessions are kept.
   A session ends after 24 hours without use, and 7 days after signing in at the latest, used or not. A deploy no longer ends it.
3. One instance only. Sessions and the login limit live in one SQLite file.
4. Settings, in the Coolify environment only (see `.env.example`):
   - `LIVEOS_ORIGIN=https://live.kokimoto.net`. If it does not match the address in the browser, login answers 403.
   - `LIVEOS_PASSWORD`, long and unique, at least 16 characters.
   - `LIVEOS_DATA_MODE=live`.
   - The two addresses and read-only keys, once they exist. Empty is fine: the map says "Не е свързано".
5. `LIVEOS_TRUSTED_PROXY_HOPS`: `1` for Traefik alone. If Cloudflare proxies the domain in front of Traefik, use `2`,
   and check that Traefik keeps the incoming `X-Forwarded-For`. Too low: everyone shares one login limit, so a stranger
   can lock the login for 15 minutes. Too high: a stranger can dodge the limit.

6. Approvals are off until their four settings exist. See [APPROVALS.md](APPROVALS.md). Update the site and the collector before setting them.

## Check after deploy

- `curl -i https://live.kokimoto.net/api/status` answers `401`.
- `curl -i https://live.kokimoto.net/` redirects to `/login`.
- Sign in, redeploy, reload: still signed in. If not, `/data` is not the persistent volume.
- Five wrong passwords, then the sixth answers "Твърде много опити". Another network can still log in.

## Roll back

Redeploy the previous image or commit in Coolify. New tables are added by themselves, and an older version ignores them.

## Sign everyone out

Change `LIVEOS_PASSWORD` and redeploy. Every session ends at once.
