#!/bin/sh
# Test sshd for OwnShellSSHTests on 127.0.0.1:2222 (user tester, password test-password,
# plus an Ed25519 key with passphrase "key-pass" in Tests/.ssh-test). Remove: docker rm -f ownshell-sshd-test
# --docker: also lets tester run docker against this machine's Docker (for the Docker screen).
set -e
dir="$(dirname "$0")/.ssh-test"
mkdir -p "$dir"
[ -f "$dir/id_ed25519" ] || ssh-keygen -q -t ed25519 -N key-pass -C ownshell-test -f "$dir/id_ed25519"
docker rm -f ownshell-sshd-test >/dev/null 2>&1 || true
socket=""
[ "$1" = "--docker" ] && socket="-v /var/run/docker.sock:/var/run/docker.sock"
docker run -d --name ownshell-sshd-test -p 127.0.0.1:2222:2222 $socket \
  -e USER_NAME=tester -e USER_PASSWORD=test-password -e PASSWORD_ACCESS=true \
  -e PUBLIC_KEY="$(cat "$dir/id_ed25519.pub")" \
  lscr.io/linuxserver/openssh-server:latest >/dev/null
if [ -n "$socket" ]; then
  sleep 5
  docker exec ownshell-sshd-test sh -c 'apk add -q docker-cli && gid=$(stat -c %g /var/run/docker.sock) && (getent group $gid >/dev/null || addgroup -g $gid dockerhost) && addgroup tester $(getent group $gid | cut -d: -f1)'
  docker restart ownshell-sshd-test >/dev/null # sshd runs as tester and only picks up the group on start
fi
echo "sshd on 127.0.0.1:2222"
