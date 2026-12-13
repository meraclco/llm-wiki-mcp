# Self-hosted deploy (Node + SQLite + Caddy)

The Worker code runs unchanged on Node: `src/node/server.ts` serves it over HTTP, and one SQLite file stands in for D1 and KV.

1. Build: `node scripts/build-node.mjs` (writes `dist-node/server.mjs`).
2. Stage: copy `dist-node/server.mjs`, `migrations/` and the files in this folder to the server, plus `kb-config.json` (the KB_CONFIG JSON) and `env` with the secrets
   (`KB_CONFIG`, `GITHUB_TOKEN`, `REINDEX_SECRET`, `ALLOWED_GITHUB_LOGINS`, `TZ_OFFSET_MINUTES`, and for OAuth `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `COOKIE_ENCRYPTION_KEY`).
3. `sudo bash setup.sh`. Then reindex every KB (`POST /reindex` with `{"kb":"<id>","all":true}`).
4. Point the DNS name at the server with the Cloudflare proxy off. Caddy then gets the certificate.

Update: rebuild, copy `server.mjs` (and new `migrations/`), `sudo systemctl restart aios-kb`. Migrations run at start.

Bot tokens: `sudo -u aioskb node --no-warnings /opt/aios-kb/token.mjs list | create <name> | revoke <name>`.
