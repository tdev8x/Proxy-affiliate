#!/bin/sh
set -eu
cd "$(dirname "$0")"
umask 077
mkdir -p runtime/web
if [ -e .env ]; then
  echo "Existing .env preserved"
  exit 0
fi
if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "Usage: sh init.sh https://aff.example.com [port]" >&2
  exit 1
fi
case "$1" in *[!a-zA-Z0-9.:/-]*) exit 1;; https://?*|http://localhost:*|http://127.0.0.1:*) :;; *) exit 1;; esac
port=${2:-3210}
case "$port" in ''|*[!0-9]*) exit 1;; esac
[ "$port" -ge 1 ] && [ "$port" -le 65535 ] || exit 1
uid=$(id -u)
gid=$(id -g)
if [ "$uid" = 0 ]; then
  uid=1000
  gid=1000
  chown "$uid:$gid" runtime/web
fi
db=$(openssl rand -hex 32)
link=$(openssl rand -hex 32)
visitor=$(openssl rand -hex 32)
admin=$(openssl rand -hex 32)
set -C
cat > .env <<EOF
HTTP_PORT=$port
APP_UID=$uid
APP_GID=$gid
APP_BASE_URL=$1
POSTGRES_PASSWORD=$db
LINK_TOKEN_SECRET=$link
VISITOR_COOKIE_SECRET=$visitor
ADMIN_SESSION_SECRET=$admin
INTERSTITIAL_RENDER_MODE=direct
CLICK_LOG_RETENTION_DAYS=30
LIC_INTERNAL_URL=
LIC_INTERNAL_SECRET=
EOF
echo "Created .env. After startup, run sudo cat runtime/web/setup-token"
