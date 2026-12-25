#!/bin/bash
# Run from a freshly unpacked release on a dedicated Ubuntu VM.
set -euo pipefail
cd "$(dirname "$0")"
[[ $EUID == 0 && $# == 1 && $1 =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] ||
  { echo 'Usage: sudo bash install.sh lexicon.your-domain.tld'; exit 1; }
domain=$1
node=/usr/local/bin/node
"$node" -e "if(+process.versions.node.split('.')[0]<24)process.exit(1)"
command -v caddy >/dev/null
test -s /etc/mylexicon/server.env ||
  { echo 'Create /etc/mylexicon/server.env with Google credentials and owner email.'; exit 1; }
for key in GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET OWNER_EMAIL; do
  grep -q "^${key}=." /etc/mylexicon/server.env || { echo "Missing $key"; exit 1; }
done
if ! id mylexicon >/dev/null 2>&1; then
  useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin mylexicon
fi
chown root:mylexicon /etc/mylexicon
chmod 0750 /etc/mylexicon
chown root:root /etc/mylexicon/server.env
chmod 0600 /etc/mylexicon/server.env
printf 'APP_ORIGIN=https://%s\n' "$domain" >/etc/mylexicon/origin.env
sed "s/MYLEXICON_DOMAIN/$domain/g" Caddyfile >/etc/mylexicon/Caddyfile
caddy validate --adapter caddyfile --config /etc/mylexicon/Caddyfile
APP_ORIGIN="https://$domain" "$node" scripts/build-extension.mjs dist/web/mylexicon-capture.zip
"$node" scripts/generate-sw.mjs
install -d -m 0755 /opt/mylexicon /srv/mylexicon
install -m 0644 dist/api/main.js /opt/mylexicon/main.mjs
release=$(mktemp -d /srv/mylexicon/release.XXXXXXXX)
cp -R dist/web/. "$release/"
chmod -R u=rwX,go=rX "$release"
# Atomic web release. Previous versions remain outside the served directory.
ln -s "$release" "$release.link"
mv -Tf "$release.link" /srv/mylexicon/web
install -m 0644 mylexicon.service /etc/systemd/system/
if [[ -f /etc/caddy/Caddyfile && ! -e /etc/mylexicon/Caddyfile.original ]]; then
  cp /etc/caddy/Caddyfile /etc/mylexicon/Caddyfile.original
fi
install -m 0644 /etc/mylexicon/Caddyfile /etc/caddy/Caddyfile
systemctl daemon-reload
systemctl enable mylexicon caddy
systemctl restart mylexicon
systemctl reload-or-restart caddy
sleep 2
systemctl is-active --quiet mylexicon
echo "Open https://$domain and test sign-in and sync before moving any data."
