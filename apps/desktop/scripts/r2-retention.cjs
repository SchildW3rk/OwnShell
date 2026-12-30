const { readFileSync } = require('node:fs');

const KEEP = 3;
// Match only the DMG, ZIP and their blockmaps, with the same version in both places.
const MAC_PATH =
  /^v(\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?)\/OwnShell-\1-arm64(?:\.dmg|-mac\.zip)(?:\.blockmap)?$/;

function obsoleteMacFiles(objects, currentVersion) {
  const releases = new Map();
  for (const { Path, Size, ModTime } of objects) {
    const match = MAC_PATH.exec(Path);
    if (!match) continue;

    const version = match[1];
    const release = releases.get(version) ?? { version, files: new Set(), uploaded: 0 };
    const uploaded = Date.parse(ModTime);
    if (
      !Number.isFinite(uploaded) ||
      !Number.isSafeInteger(Size) ||
      Size <= 0 ||
      release.files.has(Path)
    ) {
      throw new Error(`Invalid or duplicate R2 artifact: ${Path}`);
    }
    release.files.add(Path);
    release.uploaded = Math.max(release.uploaded, uploaded);
    releases.set(version, release);
  }

  // An interrupted upload must never displace a usable release.
  const complete = [...releases.values()]
    .filter((release) => release.files.size === 4)
    .sort((a, b) => b.uploaded - a.uploaded);
  const recent = complete.slice(0, KEEP);
  if (!recent.some((release) => release.version === currentVersion)) {
    throw new Error(
      'Current macOS release is incomplete or outside the retention window. Cleanup stopped.'
    );
  }
  if (complete.length <= KEEP) return [];
  if (complete[KEEP].uploaded === recent[KEEP - 1].uploaded) {
    throw new Error('Ambiguous R2 upload order. Cleanup stopped.');
  }
  return complete.slice(KEEP).flatMap((release) => [...release.files]);
}

if (require.main === module) {
  const files = obsoleteMacFiles(JSON.parse(readFileSync(0, 'utf8')), process.argv[2]);
  process.stdout.write(files.join('\n'));
}

module.exports = { obsoleteMacFiles };
