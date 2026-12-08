/**
 * Demo team admin for App Review: owns the demo team on the review team server, shares one demo
 * host and approves every join request with read access, so a reviewer can join without us.
 * Runs the desktop app's own team code in Node (like the team tests). Demo data only.
 *
 *   first start: SETUP_CODE=<code from `docker compose logs hub`> claims the team
 *   then:        approves requests every 10 s and prints the invite link
 */
import type { Kysely } from 'kysely';
import type { Database } from '@ownshell/core';
import { claimHub, hubAdmin, hubMembers, listHubTeams, probeHub, syncHub } from '../../../desktop/electron/team-hub/team';
import { crypto, openDb } from './demo-db';

const env = (name: string, fallback?: string) => {
  const value = process.env[name] ?? fallback;
  if (!value) throw new Error(`${name} is not set`);
  return value;
};


const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function setUp(db: Kysely<Database>): Promise<string> {
  const existing = (await listHubTeams(db, crypto))[0];
  if (existing) return existing.id;
  const { url, fp } = await probeHub(env('HUB_ADDRESS', 'hub'));
  const { id } = await claimHub(db, crypto, { url, fp, setupCode: env('SETUP_CODE'), teamName: env('TEAM_NAME', 'OwnShell Demo'), deviceName: 'Demo admin' });
  const now = Date.now();
  await db.insertInto('hosts').values({
    id: '6f1c2a52-3d0e-4a5b-9c47-2f1e8d0b7a11', label: 'demo-server', hostname: env('DEMO_SSH_HOST'), port: Number(env('DEMO_SSH_PORT', '2222')),
    username: env('DEMO_SSH_USER', 'demo'), auth_type: 'password', password_encrypted: crypto.encrypt(env('DEMO_SSH_PASSWORD')),
    key_id: null, jump_host_id: null, connection_type: 'ssh', favorite: 0, folder_id: null, sort_order: 0,
    team_vault_id: id, created_at: now, updated_at: now,
  } as never).execute();
  await syncHub(db, crypto, id);
  return id;
}

async function main() {
  const db = openDb(env('DB_PATH', '/data/bot.db'));
  const teamId = await setUp(db);
  // The bot reaches the server inside Docker; reviewers need its public address in the invite.
  const invite = new URL((await hubMembers(db, crypto, teamId)).invite);
  invite.hostname = env('PUBLIC_ADDRESS');
  invite.searchParams.delete('alt');
  console.log(`Invite: ${invite}`);
  for (;;) {
    try {
      for (const request of (await hubMembers(db, crypto, teamId)).requests) {
        await hubAdmin(db, crypto, teamId, { type: 'approve', device: request.device, permission: 'read', code: request.code });
        console.log(`Approved "${request.name}" with read access`);
      }
      await syncHub(db, crypto, teamId);
    } catch (error) {
      console.error(`Sync failed: ${(error as Error).message}`);
    }
    await sleep(10_000);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
