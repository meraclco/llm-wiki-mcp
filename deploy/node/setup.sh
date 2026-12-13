#!/usr/bin/env bash
# One-time setup of llm-wiki-mcp on a fresh Ubuntu VPS. Run as root: sudo bash setup.sh
# Expects in the same folder: server.mjs, migrations/, aios-kb.service, Caddyfile, env (the secrets).
set -euo pipefail
cd "$(dirname "$0")"
apt-get update -y
apt-get install -y ca-certificates curl gnupg sqlite3 ufw debian-keyring debian-archive-keyring apt-transport-https
# Node 24 (node:sqlite with FTS5)
curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
apt-get install -y nodejs
# Caddy
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
apt-get update -y && apt-get install -y caddy
# App user and files
id aioskb >/dev/null 2>&1 || useradd --system --home /opt/aios-kb --shell /usr/sbin/nologin aioskb
mkdir -p /opt/aios-kb/data
cp server.mjs server.mjs.map token.mjs /opt/aios-kb/ 2>/dev/null || cp server.mjs /opt/aios-kb/
rm -rf /opt/aios-kb/migrations && cp -r migrations /opt/aios-kb/
install -m 600 env /opt/aios-kb/.env
install -m 644 kb-config.json /opt/aios-kb/kb-config.json
chown -R aioskb:aioskb /opt/aios-kb
# Services
cp aios-kb.service /etc/systemd/system/
cp Caddyfile /etc/caddy/Caddyfile
systemctl daemon-reload
systemctl enable --now aios-kb.service
systemctl reload caddy || systemctl restart caddy
# Firewall: SSH, HTTP, HTTPS only
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable
sleep 2
echo "aios-kb: $(systemctl is-active aios-kb)  health: $(curl -s localhost:8787/health)"
