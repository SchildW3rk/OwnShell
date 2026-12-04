#!/bin/sh
# Test sshd for OwnShellSSHTests on 127.0.0.1:2222 (user tester, password test-password,
# plus an Ed25519 key with passphrase "key-pass" in Tests/.ssh-test). Remove: docker rm -f ownshell-sshd-test
set -e
dir="$(dirname "$0")/.ssh-test"
mkdir -p "$dir"
[ -f "$dir/id_ed25519" ] || ssh-keygen -q -t ed25519 -N key-pass -C ownshell-test -f "$dir/id_ed25519"
docker rm -f ownshell-sshd-test >/dev/null 2>&1 || true
docker run -d --name ownshell-sshd-test -p 127.0.0.1:2222:2222 \
  -e USER_NAME=tester -e USER_PASSWORD=test-password -e PASSWORD_ACCESS=true \
  -e PUBLIC_KEY="$(cat "$dir/id_ed25519.pub")" \
  lscr.io/linuxserver/openssh-server:latest >/dev/null
echo "sshd on 127.0.0.1:2222"
