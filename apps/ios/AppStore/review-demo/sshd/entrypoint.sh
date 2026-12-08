#!/bin/sh
set -eu
[ -n "${DEMO_PASSWORD:-}" ] || { echo "DEMO_PASSWORD is not set" >&2; exit 1; }
echo "demo:$DEMO_PASSWORD" | chpasswd
unset DEMO_PASSWORD
exec /usr/sbin/sshd -D -e
