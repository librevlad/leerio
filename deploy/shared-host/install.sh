#!/bin/bash
# Installs or updates Leerio online on the shared 1 GB host. Run as root on that host.
#   install.sh             install the current web-build branch and switch to it
#   install.sh rollback    back to the previous version; the first install rolls back to the 503 stub
# Data (/var/lib/leerio) and settings (/etc/leerio/env) are never overwritten.
set -euo pipefail
REPO=${REPO:-https://github.com/librevlad/leerio.git}
BASE=/opt/leerio
CADDY=/etc/caddy/Caddyfile
say() { echo "[leerio] $*"; }

healthy() {
  for _ in $(seq 1 30); do
    curl -fs -o /dev/null http://127.0.0.1:18610/api/config/constants && return 0
    sleep 1
  done
  return 1
}

# Prints the Caddyfile with only the app.leerio.app block replaced; other sites stay byte for byte
splice() {
  python3 -I - "$CADDY" "$1" <<'PY'
import sys
text, block = (open(p, encoding="utf-8").read() for p in sys.argv[1:3])
text = "\n" + text  # the site may be the first line
assert text.count("\napp.leerio.app {") == 1
start = text.index("\napp.leerio.app {") + 1
end = text.index("\n}\n", start) + 3
sys.stdout.write(text[1:start] + block.rstrip("\n") + "\n" + text[end:])
PY
}

switch_caddy() {
  local new
  new=$(mktemp)
  splice "$1" > "$new"
  if ! caddy validate --config "$new" --adapter caddyfile >/dev/null 2>&1; then
    rm -f -- "$new"; say "Caddy rejected the config, sites unchanged"; return 1
  fi
  cp "$CADDY" "$BASE/Caddyfile.before-$(date -u +%Y%m%dT%H%M%SZ)"
  cat "$new" > "$CADDY"
  rm -f -- "$new"
  systemctl reload caddy
}

rollback() {
  if [ -L "$BASE/previous" ]; then
    ln -sfn "$(readlink "$BASE/previous")" "$BASE/current"
    systemctl restart leerio-api
    healthy && say "rolled back to $(cat "$BASE/current/REVISION")"
  else
    printf '%s\n' 'app.leerio.app {' '	header Cache-Control "no-store"' \
      '	respond "Leerio online is unavailable. Offline playback is not affected." 503' '}' > "$BASE/stub.caddy"
    switch_caddy "$BASE/stub.caddy"
    systemctl disable --now leerio-api
    say "rolled back to the 503 page, data kept in /var/lib/leerio"
  fi
}
[ "${1:-}" = rollback ] && { rollback; exit; }

# Whatever would stop it halfway is asked before anything is changed
allowed=${ALLOWED_EMAILS:-}
if [ ! -f /etc/leerio/env ] && [ -z "${allowed//[ ,]/}" ]; then
  say "set ALLOWED_EMAILS for the first install: who may have an account, the owner first"; exit 1
fi
if ! grep -q '127.0.0.1:18610' "$CADDY" && [ "$(grep -c '^app.leerio.app {' "$CADDY")" != 1 ]; then
  say "$CADDY has no site app.leerio.app to replace, or more than one"; exit 1
fi
free_mb=$(df --output=avail -m / | tail -1)
[ "$free_mb" -gt 900 ] || { say "only $free_mb MB free, stopping"; exit 1; }
id leerio >/dev/null 2>&1 || useradd -r -s /usr/sbin/nologin -d /var/lib/leerio leerio
mkdir -p "$BASE/releases" /etc/leerio

tmp=$(mktemp -d "$BASE/releases/.new.XXXX")
trap 'rm -rf -- "$tmp"' EXIT
git clone -q --depth 1 -b web-build "$REPO" "$tmp/r"
rm -rf -- "$tmp/r/.git"
rev=$(cut -c1-12 "$tmp/r/REVISION")
rel="$BASE/releases/$rev"
if [ ! -d "$rel" ]; then
  # Same requirements as the running version: hard-link its libraries, no download
  if [ -d "$BASE/current/libs" ] && cmp -s "$BASE/current/server/requirements.txt" "$tmp/r/server/requirements.txt"; then
    cp -al "$BASE/current/libs" "$tmp/r/libs"
  else
    python3 -m venv "$tmp/venv"
    # yt-dlp (YouTube import) is left out: it needs ffmpeg and deno, too heavy for this host
    grep -v '^yt-dlp' "$tmp/r/server/requirements.txt" > "$tmp/req.txt"
    nice -n 19 ionice -c3 "$tmp/venv/bin/pip" -q install --no-cache-dir --no-compile --only-binary=:all: --target "$tmp/r/libs" -r "$tmp/req.txt"
  fi
  chmod -R a+rX "$tmp/r"
  mv "$tmp/r" "$rel"
fi

if [ ! -f /etc/leerio/env ]; then
  client=$(grep -rhoE '[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com' "$rel/web/assets" | sort -u | head -1 || true)
  ( umask 077
    { echo "JWT_SECRET=$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
      echo "GOOGLE_CLIENT_ID=$client"
      echo "CORS_ORIGINS=https://app.leerio.app"
      echo "ALLOWED_EMAILS=$ALLOWED_EMAILS"
      echo "LEERIO_ADMIN_EMAIL=${ALLOWED_EMAILS%%,*}"; } > /etc/leerio/env.new )
  mv /etc/leerio/env.new /etc/leerio/env
  say "new settings written, Google sign-in: $([ -n "$client" ] && echo yes || echo no)"
fi

grep -q '^ALLOWED_EMAILS=.*[^ ,]' /etc/leerio/env || say "ATTENTION: no ALLOWED_EMAILS in /etc/leerio/env, anyone may register"

old=$(readlink "$BASE/current" 2>/dev/null || true)
before=$(readlink "$BASE/previous" 2>/dev/null || true)
[ -n "$old" ] && [ "$old" != "$rel" ] && ln -sfn "$old" "$BASE/previous"
ln -sfn "$rel" "$BASE/current"
install -m 644 "$rel/deploy/shared-host/leerio-api.service" /etc/systemd/system/leerio-api.service
systemctl daemon-reload
systemctl enable -q leerio-api
systemctl restart leerio-api
if ! healthy; then
  say "the API did not answer"; journalctl -u leerio-api -n 20 --no-pager
  if [ -L "$BASE/previous" ]; then
    rollback || say "the previous version does not answer either"
    # One step back is again the version before this one
    if [ -n "$before" ]; then ln -sfn "$before" "$BASE/previous"; fi
  else
    # Nothing to roll back to: the next install is the first one again
    systemctl disable --now leerio-api; rm -f -- "$BASE/current"
  fi
  exit 1
fi

grep -q '127.0.0.1:18610' "$CADDY" || switch_caddy "$rel/deploy/shared-host/app.leerio.app.caddy"
say "running $rev"
