# App Review demo

A demo environment so Apple's reviewers can try OwnShell for iPhone without their own server.
Run it only while a version is in review.

| Service | What it does | Port |
| --- | --- | --- |
| `hub` | OwnShell team server (`apps/sync-hub`) with the demo team | 7464/tcp |
| `bot` | Owns the demo team, shares the demo host, approves every join request with **read** access | none |
| `ssh` | Sandboxed SSH/SFTP server, user `demo`, sample files, simulated `docker` (ps, start, stop, restart, logs) | none |
| `ssh-proxy` | The only way into the sandbox; the sandbox network has no internet access | 2222/tcp |

The bot runs the desktop app's own team code in Node. Its "encryption" of the demo password is
only an encoding (`demo-db.ts`): never use it for a real team.

## Build (on a Mac, from the repository root)

```sh
npm ci
node apps/ios/AppStore/review-demo/build.cjs
docker build --platform linux/amd64 -t ownshell-review-hub -f apps/sync-hub/Dockerfile .
docker build --platform linux/amd64 -t ownshell-review-ssh apps/ios/AppStore/review-demo/sshd
docker build --platform linux/amd64 -t ownshell-review-bot -f apps/ios/AppStore/review-demo/Dockerfile.bot apps/ios/AppStore/review-demo
```

## Deploy

```sh
ssh <server> 'mkdir -p ~/apps/ownshell-review'
scp apps/ios/AppStore/review-demo/docker-compose.yml <server>:apps/ownshell-review/
docker save ownshell-review-hub ownshell-review-bot ownshell-review-ssh | gzip | ssh <server> docker load
```

On the server, create `~/apps/ownshell-review/.env` (mode 600, never commit it):

```sh
PUBLIC_ADDRESS=<public IP of the server>
DEMO_PASSWORD=<password for the demo user>
```

Open TCP 7464 and 2222 in the server's firewall (Docker ports bypass ufw, but not a cloud firewall).

First start, in `~/apps/ownshell-review`:

```sh
docker compose up -d hub ssh ssh-proxy
docker compose logs hub          # shows the setup code
SETUP_CODE=<code> docker compose up -d bot
docker compose logs bot          # shows the invite link for the review notes
```

The bot prints the invite only when it starts: `docker compose restart bot` shows it again.

Later starts and stops: `docker compose up -d` / `docker compose stop`. `docker compose down -v`
deletes the demo team; the next start needs a new setup code and a new invite.

## Check from outside

```sh
volta run --node 22.22.0 node apps/ios/AppStore/review-demo/dist/check.cjs '<invite link>'
```

It joins like a reviewer's iPhone, waits for the bot's approval and checks that the demo host
arrives. Each run adds a "Review check" member to the demo team.
