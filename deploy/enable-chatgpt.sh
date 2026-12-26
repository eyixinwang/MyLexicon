#!/bin/bash
# Run as root on the Ubuntu VM, after the backend with persistent storage is live.
set -euo pipefail
[[ $EUID == 0 ]] || { echo 'Run with sudo bash.'; exit 1; }
grep -Fq CHATGPT_PERSIST /opt/mylexicon/main.mjs || { echo 'Deploy the updated backend first.'; exit 1; }
grep -Fxq ENABLE_CHATGPT=true /etc/mylexicon/server.env || { echo 'Set ENABLE_CHATGPT=true in server.env first.'; exit 1; }
key=/etc/mylexicon/chatgpt.key
dropin=/etc/systemd/system/mylexicon.service.d
umask 077
if [[ ! -e $key ]]; then
  [[ ! -e /var/lib/mylexicon/chatgpt.enc ]] || { echo 'Restore the original key before proceeding.'; exit 1; }
  (set -C; head -c 32 /dev/urandom > "$key")
fi
[[ -f $key && ! -L $key && $(stat -c %s "$key") == 32 ]] || { echo 'Invalid key file. Check the existing key.'; exit 1; }
chown root:root "$key"
chmod 0600 "$key"
install -d -m 0755 "$dropin"
cat > "$dropin/chatgpt.conf" <<'UNIT'
[Service]
LoadCredential=chatgpt.key:/etc/mylexicon/chatgpt.key
Environment=CHATGPT_PERSIST=true
UNIT
systemctl daemon-reload
systemctl restart mylexicon
sleep 2
systemctl is-active --quiet mylexicon
curl -q --noproxy '*' --max-time 5 -fsS http://127.0.0.1:1455/helper/status | grep -q '"mylexicon":true'
echo 'ChatGPT callback ready. Verify Persistent in MyLexicon Settings before connecting.'
