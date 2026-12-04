'use strict';
// Manual two-machine check for team vaults: drives the real app. Fresh clone: npm ci, then
// npm run build --workspace=@ownshell/ui and npm run build:vite --workspace=ownshell-desktop.
//   node scripts/team-vault-e2e.cjs create <teamFolder> <profileName>  new profile, create vault, share items
//   node scripts/team-vault-e2e.cjs join   <teamFolder> <profileDir>   new profile, join, edit a host
//   node scripts/team-vault-e2e.cjs check  <teamFolder> <profileDir>   reopen profile, sync, print state
// The team folder is moved between machines by any sync tool (git pull/push in between).
const fs = require('node:fs');
const path = require('node:path');
const cap = require('./screenshots/capture.cjs');

const TEAM_PASSWORD = 'team-e2e-password-2026';
const [mode, teamFolder, profileDir] = process.argv.slice(2);
if (!['create', 'join', 'check'].includes(mode) || !teamFolder || !profileDir) {
  console.error('usage: team-vault-e2e.cjs create|join|check <teamFolder> <profileDir>');
  process.exit(2);
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function openTeamTab(page) {
  await page.getByRole('button', { name: 'Security', exact: true }).click();
  await page.getByText('Vault', { exact: true }).first().click();
  await page.getByRole('button', { name: 'Team vaults' }).click();
}

async function state(page) {
  return page.evaluate(async () => {
    const api = window.electronAPI;
    const teams = await api.teamVaults.list();
    const items = await api.teamVaults.items();
    const hosts = await api.hosts.getAll();
    return {
      teams: teams.map((t) => ({ name: t.name, lastError: t.last_error, synced: !!t.last_synced_at })),
      shared: Object.fromEntries(Object.entries(items).map(([k, list]) => [k, list.filter((i) => i.team_vault_id).map((i) => i.label).sort()])),
      hosts: hosts.map((h) => `${h.label} ${h.username}@${h.hostname}:${h.port}${h.team_vault_id ? ' [team]' : ''}`).sort(),
    };
  });
}

(async () => {
  // The bootstrap only runs from <tmpdir>/ownshell-benchmark-*; the name keeps profiles apart.
  const root = path.join(fs.realpathSync(require('node:os').tmpdir()), `ownshell-benchmark-e2e-${path.basename(profileDir)}`);
  const fresh = !fs.existsSync(path.join(root, 'profile'));
  if (fresh) {
    const tmp = cap.makeRoot();
    fs.mkdirSync(path.dirname(root), { recursive: true });
    fs.cpSync(tmp, root, { recursive: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });
  const { app, page } = await cap.launch(root, home);
  try {
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    }, path.resolve(teamFolder));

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

    if (mode === 'create') {
      // Items to share, plus a personal host that must stay on this machine.
      await page.evaluate(async () => {
        const api = window.electronAPI;
        const host = (label, hostname) => api.hosts.create({ label, hostname, port: 22, username: 'deploy', auth_type: 'password', password: 'example-host-password', key_id: null, jump_host_id: null });
        await host('team-web-1', 'web-1.team.example');
        await host('team-db-1', 'db-1.team.example');
        await host('my-private-box', 'private.example');
        await api.snippets.create({ label: 'Restart app', command: 'sudo systemctl restart app' });
        await api.vault.credentials.create({ title: 'Grafana (team)', username: 'admin', password: 'example-grafana', url: 'https://grafana.example', notes: null, tags: [] });
      });
      await openTeamTab(page);
      await page.getByRole('button', { name: 'Create team vault' }).first().click();
      await page.getByLabel('Name', { exact: true }).fill('E2E Team');
      await page.getByRole('button', { name: 'Choose folder' }).click();
      await page.getByLabel('Team password', { exact: true }).fill(TEAM_PASSWORD);
      await page.getByLabel('Repeat team password', { exact: true }).fill(TEAM_PASSWORD);
      await page.locator('form').getByRole('button', { name: 'Create team vault' }).click();
      await page.getByText('E2E Team').waitFor();
      await page.getByRole('button', { name: 'Choose shared items' }).click();
      for (const label of ['team-web-1', 'team-db-1', 'Restart app', 'Grafana (team)']) {
        await page.getByRole('checkbox', { name: label }).check();
        await wait(300);
      }
      if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
      await page.getByRole('button', { name: 'Done' }).click();
      await page.getByRole('button', { name: 'Sync now' }).click();
      await page.getByText(/Team vault synced/).waitFor();
    } else if (mode === 'join') {
      await openTeamTab(page);
      await page.getByRole('button', { name: 'Join team vault' }).first().click();
      await page.getByRole('button', { name: 'Choose folder' }).click();
      await page.getByLabel('Team password', { exact: true }).fill(TEAM_PASSWORD);
      await page.locator('form').getByRole('button', { name: 'Join team vault' }).click();
      await page.getByText(/Team vault synced/).waitFor();
      // Edit a shared host here; the creator must receive it.
      await page.evaluate(async () => {
        const api = window.electronAPI;
        const web = (await api.hosts.getAll()).find((h) => h.label === 'team-web-1');
        await api.hosts.update(web.id, { port: 2222 });
      });
      await page.getByRole('button', { name: 'Sync now' }).click();
      await page.getByText(/Team vault synced/).last().waitFor();
    } else {
      await openTeamTab(page);
      await page.getByRole('button', { name: 'Sync now' }).click();
      await page.getByText(/Team vault synced/).waitFor();
    }
    await wait(500);
    if (process.env.SHOT_END) await page.screenshot({ path: process.env.SHOT_END });
    console.log(`STATE ${JSON.stringify(await state(page))}`);
  } catch (error) {
    await page.screenshot({ path: path.join(root, 'failed.png') }).catch(() => {});
    console.error(`FAILED ${mode}: ${error.message.split('\n')[0]} (screenshot ${path.join(root, 'failed.png')})`);
    process.exitCode = 1;
  } finally {
    await app.close().catch(() => {});
  }
})();
