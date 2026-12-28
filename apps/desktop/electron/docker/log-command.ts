import { shellQuote } from '../utils/shell-quote';

// Docker's own --tail scanner can spin indefinitely on json-file logs.
// Bound the history on the host and use one cutoff for both reads.
export function dockerLogCommand(containerId: string, lines: number, follow: boolean): string {
  // fd 3 carries the actual log output, fd 4 the Docker exit status.
  // A plain pipeline would hide errors on hosts without pipefail.
  const history = `
cutoff=$(date +%s) || exit 1
history_logs() {
  if command -v timeout >/dev/null 2>&1; then
    timeout 20 docker logs --since 24h --until "$cutoff" -- "$1"
  else
    docker logs --since 24h --until "$cutoff" -- "$1"
  fi
}
exec 3>&1
status=$({ { history_logs "$1" 2>&1; echo $? >&4; } | tail -n "$2" >&3; } 4>&1) || exit 1
[ "$status" = 0 ] || exit 1
`;
  // Keep stdin attached to SSH. EOF must stop even a completely silent container.
  const live = `
exec 3<&0
docker logs -f --since "$cutoff" -- "$1" </dev/null 2>&1 &
logs=$!
trap 'kill "$logs" 2>/dev/null; exit 1' HUP INT TERM
(read -r _ <&3; kill "$logs" 2>/dev/null) &
watcher=$!
wait "$logs"
status=$?
kill "$watcher" 2>/dev/null
exit "$status"
`;
  return `exec sh -c ${shellQuote(follow ? history + live : history)} sh ${shellQuote(containerId)} ${shellQuote(lines)}`;
}
