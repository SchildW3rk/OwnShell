# OwnShell server alerts

One optional process watches one HTTP health endpoint for one paired iPhone. Run it on a
machine that stays up if the monitored server fails. Only run it under an operator you
trust with the Apple push key for your build. Never distribute that key with the app.

## Run locally

1. Use Node.js 22. Run `node --test server.test.mjs` in this directory to test pairing and
   alert transitions without Apple credentials or network access beyond loopback.
2. Supply the following environment variables from your private service configuration.
   Keep the key and state outside the repository in a directory accessible only to the service.
3. Start `node server.mjs`. It listens on `127.0.0.1` and defaults to port 8789.
   Expose only `PUT` and `DELETE` on `/v1/device` through your HTTPS reverse proxy.
   Keep authorization headers, tokens and request bodies out of logs.
4. In **Tools → Server alerts**, enter the HTTPS base URL and registration secret.
   Choose an optional host and container for a local shortcut. Enable push and approve
   notifications. Check for **Registered**. The host and container stay on the phone.

| Variable | Value |
| --- | --- |
| `HEALTH_URL` | Operator-defined health endpoint. Use HTTPS for remote targets. A 2xx response counts as healthy. |
| `DEVICE_FILE` | Absolute writable path for the pairing file. The parent directory must exist. Use one process per file. |
| `REGISTRATION_SECRET` | Private random value shared with this phone, for example generated with `openssl rand -hex 32`. |
| `APNS_TEAM_ID`, `APNS_KEY_ID` | Apple developer team and key identifiers for the app. |
| `APNS_KEY_FILE` | Path to the private APNs signing key for the app operator. Restrict its file permissions. |
| `APNS_ENV` | `sandbox` for development or `production` for TestFlight and App Store builds. |
| `PORT` | Optional local port. |

## Behavior and recovery

The app sends a random installation ID and the device token over HTTPS. The monitor stores
the pair in a file with mode 0600. It checks the configured URL every minute while paired.
After three consecutive failures, it sends a generic outage alert via APNs for
`com.ownshell.ios`. The next healthy response triggers one recovery alert. The notification
contains no endpoint, SSH credentials, log content or container name. Opening it does not
run a command. Restarting the process resets the in-memory incident state.

Use **Disable push** while the monitor is reachable to remove the pairing. Removing only
the local credentials can leave the phone registered on the monitor. To recover a lost
pairing, stop the process, secure the old device file, rotate the registration secret
and restart using a fresh device file before pairing again.
