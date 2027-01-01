#!/bin/bash
# Puts the landing page of the installed version on leerio.app. Run as root after install.sh.
#   landing.sh             the landing of /opt/leerio/current
#   landing.sh rollback    the one before it
# What is too big for git, such as the video for Google Play, stays in $WWW/leerio-files and is linked into every version.
set -euo pipefail
CADDY=${CADDY:-/etc/caddy/Caddyfile}
WWW=${WWW:-/var/www}
CURRENT=${CURRENT:-/opt/leerio/current}
say() { echo "[landing] $*"; }

if [ "${1:-}" = rollback ]; then
  new=$(cat "$WWW/leerio-landing.before")
else
  rev=$(cut -c1-7 "$CURRENT/REVISION")
  new="$WWW/leerio-landing-$rev"
  [ -f "$CURRENT/landing/index.html" ] || { say "no landing in $CURRENT"; exit 1; }
  rm -rf -- "$new.new"
  cp -r "$CURRENT/landing" "$new.new"
  [ ! -d "$WWW/leerio-files" ] || cp -l "$WWW/leerio-files/." "$new.new/" -r
  chmod -R a+rX "$new.new"
  rm -rf -- "$new"
  mv "$new.new" "$new"
fi
[ -f "$new/index.html" ] || { say "$new is empty"; exit 1; }

tmp=$(mktemp)
trap 'rm -f -- "$tmp"' EXIT
# Only the root of the block leerio.app is replaced, the rest stays byte for byte
old=$(python3 -I - "$CADDY" "$new" "$tmp" <<'PY'
import re, sys
caddy, new, out = sys.argv[1:]
text = open(caddy, encoding="utf-8").read()
site = re.findall(r"(?m)^leerio\.app \{\n(?:.*\n)*?\}$", text)
assert len(site) == 1, "leerio.app must be there once"
roots = re.findall(r"(?m)^\s+root \* (\S+)$", site[0])
assert len(roots) == 1, "one root expected"
open(out, "w", encoding="utf-8").write(text.replace(site[0], site[0].replace(f"root * {roots[0]}", f"root * {new}")))
print(roots[0])
PY
)
[ "$old" = "$new" ] && { say "already on $new"; exit; }
caddy validate --config "$tmp" --adapter caddyfile >/dev/null 2>&1 || { say "Caddy rejected the config, sites unchanged"; exit 1; }
cp "$CADDY" "$CADDY.before-landing"
cat "$tmp" > "$CADDY"
systemctl reload caddy
echo "$old" > "$WWW/leerio-landing.before"
say "leerio.app is $new, before it $old"
