'use strict';
// Manual two-machine check for the team server: drives the real app against a running hub
// (apps/sync-hub, e.g. docker compose up). Fresh clone: npm ci, npm run build --workspace=@ownshell/ui,
// npm run build:vite --workspace=ownshell-desktop.
//   node scripts/team-server-e2e.cjs owner   <profile> <setupCode>          find the server, set it up, share items
//   node scripts/team-server-e2e.cjs join    <profile>                      find the team, ask to join, print CODE,
//                                                                            wait for approval, then try a read-only edit
//   node scripts/team-server-e2e.cjs approve <profile> <code> <permission>  approve the request showing <code>
//   node scripts/team-server-e2e.cjs remove  <profile> <memberName>         remove a member (new team key)
//   node scripts/team-server-e2e.cjs check   <profile>                      sync and print state
//   node scripts/team-server-e2e.cjs recovery <profile>                     create a recovery code, print RECOVERY
//   node scripts/team-server-e2e.cjs restore <profile> <recoveryCode>       new Mac takes over the team with the code
//   node scripts/team-server-e2e.cjs sshd    <profile> <keyDir>             share the test sshd of the iOS tests
//                                                                            (apps/ios/OwnShellKit/Tests/ssh-server.sh)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cap = require('./screenshots/capture.cjs');

const [mode, profile, arg1, arg2] = process.argv.slice(2);
if (!['owner', 'join', 'approve', 'remove', 'check', 'recovery', 'restore', 'sshd'].includes(mode) || !profile) {
  console.error('usage: team-server-e2e.cjs owner|join|approve|remove|check|recovery|restore|sshd <profile> [...]');
  process.exit(2);
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
process.env.OWNSHELL_BENCHMARK_ALLOW_LAN = '1'; // the hub runs on another machine in the LAN

async function openTab(page) {
  await page.getByRole('button', { name: 'Security', exact: true }).click();
  await page.getByText('Vault', { exact: true }).first().click();
  await page.getByRole('button', { name: 'Team server' }).click();
}

async function state(page) {
  return page.evaluate(async () => {
    const api = window.electronAPI;
    const teams = await api.teamHub.list();
    const hosts = await api.hosts.getAll();
    return {
      teams: teams.map((t) => ({ name: t.name, status: t.status, permission: t.permission, admin: t.isAdmin, error: t.last_error })),
      hosts: hosts.map((h) => `${h.label} ${h.hostname}:${h.port}${h.team_vault_id ? ' [team]' : ''}`).sort(),
    };
  });
}

(async () => {
  // The bootstrap only runs from <tmpdir>/ownshell-benchmark-*; the name keeps profiles apart.
  const root = path.join(fs.realpathSync(os.tmpdir()), `ownshell-benchmark-hub-${profile}`);
  const fresh = !fs.existsSync(path.join(root, 'profile'));
  if (fresh) {
    const tmp = cap.makeRoot();
    fs.cpSync(tmp, root, { recursive: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });
  const { app, page } = await cap.launch(root, home);
  try {
    if (fresh) {
      await cap.fill(page, 'Master Password', cap.PASSWORD);
      await cap.fill(page, 'Confirm Password', cap.PASSWORD);
      await page.getByRole('button', { name: 'Create Master Password', exact: true }).click();
      await page.getByRole('checkbox').check();
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      await page.getByRole('button', { name: 'Got it!', exact: true }).click();
    } else {
      await page.locator('input[type="password"]').first().fill(cap.PASSWORD);
      await page.keyboard.press('Enter');
    }
    await page.getByRole('button', { name: 'Servers', exact: true }).waitFor();
    await openTab(page);

    if (mode === 'owner') {
      await page.evaluate(async () => {
        const api = window.electronAPI;
        const host = (label, hostname) => api.hosts.create({ label, hostname, port: 22, username: 'deploy', auth_type: 'password', password: 'example-host-password', key_id: null, jump_host_id: null });
        await host('team-web-1', 'web-1.team.example');
        await host('team-db-1', 'db-1.team.example');
        await host('my-private-box', 'private.example');
        await api.snippets.create({ label: 'Restart app', command: 'sudo systemctl restart app' });
      });
      await page.getByRole('button', { name: 'Set up', exact: true }).first().click({ timeout: 15_000 });
      await page.getByLabel('Team name', { exact: true }).fill('E2E Team');
      await page.getByLabel('Setup code', { exact: true }).fill(arg1);
      await page.locator('form').getByRole('button', { name: 'Set up', exact: true }).click();
      await page.getByText('Team server set up').waitFor();
      await page.getByRole('button', { name: 'Choose shared items' }).click();
      for (const label of ['team-web-1', 'team-db-1', 'Restart app']) {
        await page.getByRole('checkbox', { name: label }).check();
        await wait(400);
      }
      if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
      await page.getByRole('button', { name: 'Done' }).click();
      await page.getByRole('button', { name: 'Sync now' }).click();
      await page.getByText(/Team synced/).first().waitFor();
    } else if (mode === 'join') {
      await page.getByRole('button', { name: 'Join', exact: true }).first().click({ timeout: 15_000 });
      await page.locator('form').getByRole('button', { name: 'Join', exact: true }).click();
      const code = await page.getByLabel('Approval code').textContent({ timeout: 15_000 });
      console.log(`CODE ${code}`);
      if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
      // Wait for the admin (polls every 5 s on this screen).
      await page.getByRole('button', { name: 'Sync now' }).waitFor({ timeout: 10 * 60_000 });
      await page.getByRole('button', { name: 'Sync now' }).click();
      await page.getByText(/Team synced/).first().waitFor();
      console.log(`AFTER_APPROVAL ${JSON.stringify(await state(page))}`);
      // A read-only member's edit is undone on the next sync.
      await page.evaluate(async () => {
        const api = window.electronAPI;
        const web = (await api.hosts.getAll()).find((h) => h.label === 'team-web-1');
        await api.hosts.update(web.id, { port: 2222 });
      });
      await page.getByRole('button', { name: 'Sync now' }).click();
      await page.getByText(/you may not make this change/).first().waitFor();
    } else if (mode === 'sshd') {
      const privateKey = fs.readFileSync(path.join(arg1, 'id_ed25519'), 'utf8');
      const publicKey = fs.readFileSync(path.join(arg1, 'id_ed25519.pub'), 'utf8').trim();
      await page.evaluate(async ({ privateKey, publicKey }) => {
        const api = window.electronAPI;
        const key = (await api.keys.getAll()).find((k) => k.label === 'sshd-test-key') ??
          (await api.keys.create({ label: 'sshd-test-key', type: 'ed25519', private_key: privateKey, public_key: publicKey, passphrase: 'key-pass' }));
        const hosts = (await api.hosts.getAll()).map((h) => h.label);
        const base = { hostname: '127.0.0.1', port: 2222, username: 'tester', jump_host_id: null };
        if (!hosts.includes('sshd-password')) await api.hosts.create({ ...base, label: 'sshd-password', auth_type: 'password', password: 'test-password', key_id: null });
        if (!hosts.includes('sshd-key')) await api.hosts.create({ ...base, label: 'sshd-key', auth_type: 'key', key_id: key.id });
      }, { privateKey, publicKey });
      await page.getByRole('button', { name: 'Choose shared items' }).click();
      for (const label of ['sshd-test-key', 'sshd-password', 'sshd-key']) {
        await page.getByRole('checkbox', { name: label }).check();
        await wait(400);
      }
      await page.getByRole('button', { name: 'Done' }).click();
      await page.getByRole('button', { name: 'Sync now' }).click();
      await page.getByText(/Team synced/).first().waitFor();
    } else if (mode === 'recovery') {
      if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
      await page.getByRole('button', { name: 'Members' }).click();
      await page.locator('section', { hasText: 'Recovery code' }).getByRole('button', { name: /Create (recovery|new) code/ }).click();
      const code = await page.getByLabel('Recovery code', { exact: true }).textContent({ timeout: 30_000 });
      console.log(`RECOVERY ${code}`); // test hubs only: this code can manage the team
      if (process.env.SHOT_END) await page.screenshot({ path: process.env.SHOT_END });
      await page.getByRole('button', { name: 'Stored it, activate' }).click();
      await page.getByText('Recovery code activated').first().waitFor({ timeout: 30_000 });
      await page.getByRole('button', { name: 'Done' }).click();
    } else if (mode === 'restore') {
      await page.getByRole('button', { name: 'Join', exact: true }).first().click({ timeout: 15_000 });
      await page.getByRole('button', { name: 'I have a recovery code' }).click();
      await page.getByLabel('Recovery code', { exact: true }).fill(arg1);
      if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
      await page.locator('form').getByRole('button', { name: 'Restore', exact: true }).click();
      await page.getByText(/Team restored/).first().waitFor({ timeout: 30_000 });
      await page.getByRole('button', { name: 'Sync now' }).click();
      await page.getByText(/Team synced/).first().waitFor();
    } else if (mode === 'approve' || mode === 'remove') {
      await page.getByRole('button', { name: 'Members' }).click();
      if (mode === 'approve') {
        await page.getByText(arg1, { exact: true }).waitFor({ timeout: 60_000 });
        const row = page.locator('li', { hasText: arg1 });
        await row.getByLabel('Permission', { exact: true }).selectOption(arg2 ?? 'read');
        if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
        await row.getByRole('button', { name: 'Approve' }).click();
      } else {
        // "this Mac" has no Remove button, so this also works when both Macs have the same name.
        await page.locator('li', { hasText: arg1 }).filter({ has: page.getByRole('button', { name: 'Remove' }) }).getByRole('button', { name: 'Remove' }).click();
        await page.getByRole('button', { name: 'Remove', exact: true }).last().click();
      }
      await page.getByText('Saved').first().waitFor({ timeout: 30_000 });
      if (process.env.SHOT_END) await page.screenshot({ path: process.env.SHOT_END });
      await page.getByRole('button', { name: 'Done' }).click();
    } else {
      await wait(2000);
      const sync = page.getByRole('button', { name: 'Sync now' });
      if (await sync.count()) {
        await sync.click();
        await page.getByText(/Team synced/).first().waitFor();
      }
    }
    await wait(500);
    if (process.env.SHOT_END && !['approve', 'remove', 'recovery'].includes(mode)) await page.screenshot({ path: process.env.SHOT_END });
    console.log(`STATE ${JSON.stringify(await state(page))}`);
  } catch (error) {
    await page.screenshot({ path: path.join(root, 'failed.png') }).catch(() => {});
    console.error(`FAILED ${mode}: ${error.message.split('\n')[0]} (screenshot ${path.join(root, 'failed.png')})`);
    process.exitCode = 1;
  } finally {
    await app.close().catch(() => {});
  }
})();
