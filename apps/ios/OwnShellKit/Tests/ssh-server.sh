#!/bin/sh
# Test sshd for OwnShellSSHTests on 127.0.0.1:2222 (user tester, password test-password,
# plus an Ed25519 key with passphrase "key-pass" and PEM keys in Tests/.ssh-test, TCP forwarding on
# for jump host tests). Remove: docker rm -f ownshell-sshd-test
# --docker: also lets tester run docker against this machine's Docker (for the Docker screen).
set -e
dir="$(dirname "$0")/.ssh-test"
mkdir -p "$dir/pub"
[ -f "$dir/id_ed25519" ] || ssh-keygen -q -t ed25519 -N key-pass -C ownshell-test -f "$dir/id_ed25519"
[ -f "$dir/rsa_openssh" ] || ssh-keygen -q -t rsa -b 2048 -N "" -C rsa -f "$dir/rsa_openssh"
# PEM formats: PKCS#1 RSA with passphrase, PKCS#8 RSA (plain and encrypted), SEC1 EC, PKCS#8 Ed25519
[ -f "$dir/rsa_pem" ] || ssh-keygen -q -t rsa -b 2048 -m PEM -N key-pass -C pem -f "$dir/rsa_pem"
[ -f "$dir/rsa_pkcs8" ] || ssh-keygen -q -t rsa -b 2048 -m PKCS8 -N "" -C pkcs8 -f "$dir/rsa_pkcs8"
[ -f "$dir/rsa_pkcs8_enc" ] || ssh-keygen -q -t rsa -b 2048 -m PKCS8 -N key-pass -C pkcs8-enc -f "$dir/rsa_pkcs8_enc"
[ -f "$dir/ec_pem" ] || ssh-keygen -q -t ecdsa -b 256 -m PEM -N "" -C ec -f "$dir/ec_pem"
if [ ! -f "$dir/ed25519_pkcs8" ]; then
  openssl genpkey -algorithm ed25519 -out "$dir/ed25519_pkcs8"
  chmod 600 "$dir/ed25519_pkcs8"
  # ssh-keygen cannot read this format: build the public key line from the raw 32 bytes
  blob=$(openssl pkey -in "$dir/ed25519_pkcs8" -pubout -outform DER | tail -c 32 | { printf '\000\000\000\013ssh-ed25519\000\000\000\040'; cat; } | base64)
  echo "ssh-ed25519 $blob pkcs8" > "$dir/ed25519_pkcs8.pub"
fi
cp "$dir"/*.pub "$dir/pub/"
docker rm -f ownshell-sshd-test >/dev/null 2>&1 || true
socket=""
[ "$1" = "--docker" ] && socket="-v /var/run/docker.sock:/var/run/docker.sock"
docker run -d --name ownshell-sshd-test -p 127.0.0.1:2222:2222 $socket \
  -e USER_NAME=tester -e USER_PASSWORD=test-password -e PASSWORD_ACCESS=true \
  -v "$(cd "$dir/pub" && pwd)":/pubkeys:ro -e PUBLIC_KEY_DIR=/pubkeys \
  lscr.io/linuxserver/openssh-server:latest >/dev/null
sleep 5
docker exec ownshell-sshd-test sed -i 's/^AllowTcpForwarding no/AllowTcpForwarding yes/' /config/sshd/sshd_config
if [ -n "$socket" ]; then
  docker exec ownshell-sshd-test sh -c 'apk add -q docker-cli && gid=$(stat -c %g /var/run/docker.sock) && (getent group $gid >/dev/null || addgroup -g $gid dockerhost) && addgroup tester $(getent group $gid | cut -d: -f1)'
fi
docker restart ownshell-sshd-test >/dev/null # sshd runs as tester: config and group are read on start
sleep 3
echo "sshd on 127.0.0.1:2222"
