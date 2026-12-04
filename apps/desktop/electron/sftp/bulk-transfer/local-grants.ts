import { randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, stat, unlink, type FileHandle } from 'node:fs/promises';
import path from 'node:path';

type Direction = 'upload' | 'download';

export interface LocalTransferGrant {
  selected: string;
  root: string;
  file?: string;
  rootIdentity: BigIntStats;
  uploadIdentity?: BigIntStats;
  direction: Direction;
}

type Identity = Pick<BigIntStats, 'dev' | 'ino'>;

function sameIdentity(first: Identity, second: Identity): boolean {
  return first.dev === second.dev && first.ino === second.ino;
}

const grantsBySender = new WeakMap<object, Map<string, LocalTransferGrant>>();

function denied(): Error {
  return new Error('Choose a local folder or file for this SFTP transfer');
}

function normalizeLocalPath(value: string): string {
  if (!path.isAbsolute(value) || value.includes('\0') || value.split(path.sep).includes('..')) throw denied();
  return path.normalize(value);
}

export async function createLocalTransferGrant(
  value: string,
  direction: Direction,
  directory?: boolean
): Promise<LocalTransferGrant> {
  const selected = normalizeLocalPath(value);
  const exactDownload = direction === 'download' && !directory;
  const canonical = exactDownload ? undefined : await realpath(selected);
  const selection = canonical ? await lstat(canonical, { bigint: true }) : undefined;
  const isDirectory = directory ?? selection?.isDirectory() ?? false;
  if (selection && (isDirectory ? !selection.isDirectory() : !selection.isFile())) throw denied();
  const file = isDirectory ? undefined : path.basename(canonical ?? selected);
  const root = isDirectory ? canonical! : canonical ? path.dirname(canonical) : await realpath(path.dirname(selected));
  const rootIdentity = await lstat(root, { bigint: true });
  const uploadIdentity = direction === 'upload' && !isDirectory ? selection : undefined;
  const grant = { selected, root, direction, rootIdentity, uploadIdentity, file };
  await resolveLocalTransferPath(grant, selected, isDirectory);
  return grant;
}

export async function grantLocalTransferPath(
  sender: object,
  value: string,
  direction: Direction,
  directory?: boolean
): Promise<{ path: string; isDirectory: boolean; size: number }> {
  const grant = await createLocalTransferGrant(value, direction, directory);
  const { selected, file, uploadIdentity, rootIdentity } = grant;
  const grants = grantsBySender.get(sender) ?? new Map<string, LocalTransferGrant>();
  grants.set(JSON.stringify([selected, direction]), grant);
  grantsBySender.set(sender, grants);
  const size = file === undefined ? rootIdentity.size : uploadIdentity?.size ?? 0n;
  return { path: selected, isDirectory: file === undefined, size: Number(size) };
}

function relativeTarget(grant: LocalTransferGrant, selected: string, directory: boolean): string | undefined {
  if (grant.file !== undefined) {
    return !directory && selected === grant.selected ? grant.file : undefined;
  }
  const relative = path.relative(grant.selected, selected);
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) return undefined;
  return relative || (directory ? '' : undefined);
}

export async function requireLocalTransferGrant(
  sender: object, value: string, direction: Direction, directory = false
): Promise<LocalTransferGrant> {
  const selected = normalizeLocalPath(value);
  const grants = grantsBySender.get(sender);
  if (!grants) throw denied();
  const exact = grants.get(JSON.stringify([selected, direction]));
  const grant = exact ?? [...grants.values()].find((candidate) =>
    candidate.direction === direction && relativeTarget(candidate, selected, directory) !== undefined
  );
  if (!grant) throw denied();
  await resolveLocalTransferPath(grant, selected, directory);
  return grant;
}

export async function resolveLocalTransferPath(
  grant: LocalTransferGrant | undefined, value: string, directory = false
): Promise<string> {
  if (!grant) throw denied();
  const relative = relativeTarget(grant, normalizeLocalPath(value), directory);
  if (relative === undefined) throw denied();

  const root = await lstat(grant.root, { bigint: true });
  if (!root.isDirectory() || !sameIdentity(root, grant.rootIdentity) ||
      await realpath(grant.root) !== grant.root) throw denied();

  const parts = relative ? relative.split(path.sep) : [];
  let target = grant.root;
  for (const [index, part] of parts.entries()) {
    target = path.join(target, part);
    const stats = await lstat(target, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (grant.direction === 'download' && error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!stats) continue;
    const expectDirectory = directory || index < parts.length - 1;
    if (expectDirectory ? !stats.isDirectory() :
      !stats.isFile() || (grant.direction === 'download' && stats.nlink !== 1n) ||
      (grant.uploadIdentity && !sameIdentity(stats, grant.uploadIdentity))) throw denied();
  }
  return target;
}

function lstatIfPresent(target: string): Promise<BigIntStats | undefined> {
  return lstat(target, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
}

/** Open each child relative to the already-open parent, including directories we create. */
async function openTransferParent(grant: LocalTransferGrant, value: string) {
  const relative = relativeTarget(grant, normalizeLocalPath(value), false);
  if (!relative) throw denied();
  const parts = relative.split(path.sep);
  const name = parts.pop()!;
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  let handle = await open(grant.root, flags);
  let named = grant.root;
  let expected = grant.rootIdentity;

  try {
    for (const part of [...parts, undefined]) {
      const identity = await handle.stat({ bigint: true });
      if (!identity.isDirectory() || !sameIdentity(identity, expected)) throw denied();
      // Keep the handle open so the directory ID cannot be recycled during transfer.
      const anchor = process.platform === 'darwin'
        ? `/.vol/${identity.dev}/${identity.ino}`
        : `/proc/self/fd/${handle.fd}`;
      if (!sameIdentity(await stat(anchor, { bigint: true }), identity)) throw denied();
      if (part === undefined) return { handle, anchor, named, identity, name };

      const childPath = path.join(anchor, part);
      let child = await lstatIfPresent(childPath);
      if (!child && grant.direction === 'download') {
        await mkdir(childPath).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'EEXIST') throw error;
        });
        child = await lstat(childPath, { bigint: true });
      }
      if (!child?.isDirectory()) throw denied();

      const parent = handle;
      handle = await open(childPath, flags);
      await parent.close();
      named = path.join(named, part);
      expected = child;
    }
    throw denied();
  } catch (error) {
    await handle.close();
    throw error;
  }
}

function checkDownloadTarget(stats?: BigIntStats): void {
  if (stats && (!stats.isFile() || stats.nlink !== 1n)) throw denied();
}

export async function withLocalUpload(
  grant: LocalTransferGrant, value: string, transfer: (file: FileHandle) => Promise<void>
): Promise<void> {
  if (grant.direction !== 'upload') throw denied();
  const parent = await openTransferParent(grant, value);
  let file: FileHandle | undefined;
  try {
    const target = path.join(parent.anchor, parent.name);
    const expected = await lstat(target, { bigint: true });
    if (!expected.isFile() || (grant.uploadIdentity && !sameIdentity(expected, grant.uploadIdentity))) throw denied();
    file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const actual = await file.stat({ bigint: true });
    if (!actual.isFile() || !sameIdentity(expected, actual)) throw denied();
    await transfer(file);
  } finally {
    try {
      await file?.close();
    } finally {
      await parent.handle.close();
    }
  }
}

export async function withLocalDownload(
  grant: LocalTransferGrant, value: string, transfer: (file: FileHandle) => Promise<void>, signal?: AbortSignal
): Promise<void> {
  if (grant.direction !== 'download') throw denied();
  const parent = await openTransferParent(grant, value);
  const target = path.join(parent.anchor, parent.name);
  const temp = path.join(parent.anchor, `.ownshell-${randomUUID()}.part`);
  let file: FileHandle | undefined;
  let tempIdentity: BigIntStats | undefined;
  try {
    checkDownloadTarget(await lstatIfPresent(target));
    file = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    tempIdentity = await file.stat({ bigint: true });
    await transfer(file);

    checkDownloadTarget(await lstatIfPresent(target));
    const staged = await lstat(temp, { bigint: true });
    if (!staged.isFile() || staged.nlink !== 1n || !sameIdentity(staged, tempIdentity)) throw denied();
    if (await realpath(parent.named) !== parent.named) throw denied();
    const named = await lstat(parent.named, { bigint: true });
    if (!named.isDirectory() || !sameIdentity(named, parent.identity)) throw denied();
    signal?.throwIfAborted();
    await rename(temp, target);
    tempIdentity = undefined;
  } finally {
    try {
      if (tempIdentity) {
        const staged = await lstatIfPresent(temp);
        if (staged && sameIdentity(staged, tempIdentity)) await unlink(temp);
      }
    } finally {
      try {
        await file?.close();
      } finally {
        await parent.handle.close();
      }
    }
  }
}
