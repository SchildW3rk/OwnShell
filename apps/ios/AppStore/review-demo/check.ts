/**
 * Joins the demo team like a reviewer's iPhone and checks that the bot approves it with read
 * access and the demo host arrives. Run from a Mac against the live demo:
 *   node apps/ios/AppStore/review-demo/build.cjs && node apps/ios/AppStore/review-demo/dist/check.cjs '<invite>'
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hubPermission, joinHub, probeHub, syncHub } from '../../../desktop/electron/team-hub/team';
import { crypto, openDb } from './demo-db';

async function check(invite: string) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ownshell-review-check-'));
  try {
    const db = openDb(path.join(dir, 'check.db'));
    const { url, fp } = await probeHub(invite);
    const { id } = await joinHub(db, crypto, { url, fp, deviceName: 'Review check' });
    let status = '';
    for (let i = 0; i < 6 && status !== 'member'; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      status = (await syncHub(db, crypto, id)).status;
    }
    assert.equal(status, 'member', 'the bot did not approve the device within 30 s');
    assert.equal(await hubPermission(db, crypto, id), 'read');
    const host = await db.selectFrom('hosts').selectAll().where('team_vault_id', '=', id).executeTakeFirst();
    assert.ok(host, 'the demo host did not arrive');
    console.log(`OK: approved with read access, shared host ${host.username}@${host.hostname}:${host.port}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const invite = process.argv[2];
if (!invite) throw new Error('usage: check.cjs <invite link>');
check(invite).catch((error) => {
  console.error(error);
  process.exit(1);
});
