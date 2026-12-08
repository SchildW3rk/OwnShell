const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const workspacePaths = [
  'apps/desktop',
  'packages/core',
  'packages/ui',
  'packages/theme',
  'packages/sync-protocol',
];

function readManifest(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function projectUrl(manifest) {
  const repository =
    typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url;

  for (const candidate of [manifest.homepage, repository]) {
    if (!candidate) continue;
    const url = /^(?:[\w.-]+\/[\w.-]+|github:[\w.-]+\/[\w.-]+)$/.test(candidate)
      ? `https://github.com/${candidate.replace(/^github:/, '')}`
      : candidate.replace(/^git\+/, '').replace(/^git:\/\//, 'https://');
    if (/^https?:\/\//i.test(url)) return new URL(url.replace(/\.git$/, '')).href;
  }

  throw new Error(`Missing project link for ${manifest.name}`);
}

function licenseEntry(manifest) {
  // ssh2 still publishes its SPDX identifier in the legacy licenses array.
  const license =
    manifest.license ?? (manifest.licenses?.length === 1 ? manifest.licenses[0].type : null);
  if (!manifest.name || !manifest.version || typeof license !== 'string' || !license) {
    throw new Error(`Incomplete license metadata for ${manifest.name}`);
  }
  return { name: manifest.name, version: manifest.version, license, url: projectUrl(manifest) };
}

function collectLicenses(rootDir) {
  const libraries = new Map();
  let application;
  for (const workspace of workspacePaths) {
    const manifestFile = path.join(rootDir, workspace, 'package.json');
    const manifest = readManifest(manifestFile);
    const resolveFromWorkspace = createRequire(manifestFile);
    const names = Object.keys(manifest.dependencies ?? {});
    if (workspace === 'apps/desktop') {
      application = { ...licenseEntry(manifest), name: 'OwnShell' };
      names.push('electron');
    }

    for (const name of names) {
      if (name.startsWith('@ownshell/')) continue;
      // Package exports can hide package.json from require.resolve.
      const installedFile = resolveFromWorkspace.resolve
        .paths(name)
        ?.map((directory) => path.join(directory, name, 'package.json'))
        .find(fs.existsSync);
      if (!installedFile) throw new Error(`Missing installed package: ${name} (from ${workspace})`);
      const entry = licenseEntry(readManifest(installedFile));
      libraries.set(`${entry.name}@${entry.version}`, entry);
    }
  }

  return {
    application,
    libraries: [...libraries.values()].sort(
      (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version)
    ),
  };
}

function generateLicenses(rootDir = path.resolve(__dirname, '../../..')) {
  const output = path.join(rootDir, 'apps/desktop/src/generated/licenses.json');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const json = JSON.stringify(collectLicenses(rootDir), null, 2) + '\n';
  if (!fs.existsSync(output) || fs.readFileSync(output, 'utf8') !== json) {
    fs.writeFileSync(output, json);
  }
}

if (require.main === module) generateLicenses();
module.exports = { collectLicenses, generateLicenses };
