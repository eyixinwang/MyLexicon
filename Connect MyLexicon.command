#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
origin=https://mylexicon.ethanyxw.dev
target=${MYLEXICON_SSH_TARGET:-ubuntu@mylexicon.ethanyxw.dev}
[[ $target =~ ^ubuntu@[A-Za-z0-9.-]+$ ]] || { echo 'Expected ubuntu@VM_HOST'; exit 1; }
key=${MYLEXICON_SSH_KEY:-}
if [[ -z $key ]]; then
  keys=(backups/oracle-ssh-key-*.key)
  if [[ ${#keys[@]} == 1 && -f ${keys[0]} ]]; then key=${keys[0]}; fi
fi
if [[ ! -f $key ]]; then
  echo 'Set MYLEXICON_SSH_KEY to your private key path or keep one Oracle key in backups/.'
  exit 1
fi
work=$(mktemp -d /tmp/mylexicon.XXXXXXXX)
socket=$work/control
cleanup() {
  ssh -S "$socket" -O exit "$target" >/dev/null 2>&1 || true
  rmdir "$work" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP
echo 'Connecting to Oracle. Stop npm run dev:ai first if it is using port 1455.'
ssh -M -S "$socket" -fNT -i "$key" -o IdentitiesOnly=yes -o ExitOnForwardFailure=yes \
  -o ControlPersist=no -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
  -L 127.0.0.1:1455:127.0.0.1:1455 "$target"
status() {
  local body
  body=$(curl -q --noproxy '*' --max-time 5 -fsS http://127.0.0.1:1455/helper/status) || return 1
  [[ $body =~ ^\{\"mylexicon\":true,\"completed\":([0-9]+)\}$ ]] || return 1
  echo "${BASH_REMATCH[1]}"
}
initial=$(status) || { echo 'Callback unavailable. Check the deployed version and ENABLE_CHATGPT on Oracle.'; exit 1; }
echo 'Tunnel ready. In Settings → AI provider choose ChatGPT subscription and continue sign-in.'
echo 'This window will close the tunnel after sign-in. Press Ctrl+C to stop early.'
open "$origin/?view=settings"
deadline=$((SECONDS + 600))
while (( SECONDS < deadline )); do
  sleep 2
  current=$(status) || { echo 'Connection interrupted. Run this helper again.'; exit 1; }
  if (( current > initial )); then
    echo 'ChatGPT connected. Closing the tunnel.'
    exit 0
  fi
done
echo 'Timed out after 10 minutes. Run the helper again to retry.'
exit 1
