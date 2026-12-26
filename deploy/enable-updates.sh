#!/bin/bash
# Run from the trusted checkout on your development machine after publishing main.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# != 2 || ! -f $1 || ! $2 =~ ^ubuntu@[A-Za-z0-9.-]+$ ]]; then
  echo 'Usage: bash deploy/enable-updates.sh /path/to/key ubuntu@VM_HOST' >&2
  exit 1
fi
commit=$(git rev-parse --verify HEAD)
if [[ $(git ls-remote --exit-code https://github.com/eyixinwang/MyLexicon.git refs/heads/main | cut -f1) != "$commit" ]]; then
  echo 'Local HEAD must match the published MyLexicon main commit.' >&2
  exit 1
fi
git archive "$commit:deploy" update.py mylexicon-update.service mylexicon-update.timer |
  ssh -o IdentitiesOnly=yes -i "$1" "$2" "expected=$commit" '
    set -eu
    work=$(mktemp -d)
    trap '\''rm -rf -- "$work"'\'' EXIT
    cd "$work"
    tar -xf -
    command -v curl >/dev/null
    test -x /usr/bin/python3
    test -L /srv/mylexicon/web
    test -f /opt/mylexicon/main.mjs
    sudo -n grep -Fxq APP_ORIGIN=https://mylexicon.ethanyxw.dev /etc/mylexicon/origin.env
    systemd-analyze verify ./mylexicon-update.service ./mylexicon-update.timer
    sudo -n install -D -m 0644 update.py /usr/local/lib/mylexicon/update.py
    sudo -n install -m 0644 mylexicon-update.service mylexicon-update.timer /etc/systemd/system/
    sudo -n systemctl daemon-reload
    if ! sudo -n systemctl start mylexicon-update.service ||
       ! sudo -n grep -Fxq "{\"current\": \"$expected\"}" /var/lib/mylexicon-delivery/status.json; then
      sudo -n journalctl -u mylexicon-update.service -n 25 --no-pager
      echo "Could not confirm the local commit on the server. Check the workflow and updater logs." >&2
      exit 1
    fi
    sudo -n systemctl enable --now mylexicon-update.timer
    echo "Automatic updates enabled. Deployed $expected"
    systemctl list-timers mylexicon-update.timer --no-pager
  '
