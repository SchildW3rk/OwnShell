import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

type Direction = 'upload' | 'download';

export interface LocalTransferGrant {
  selected: string;
  root: string;
  file?: string;
  device: number;
  inode: number;
  direction: Direction;
}

const grantsBySender = new WeakMap<object, Map<string, LocalTransferGrant>>();

function denied(): Error {
  return new Error('Choose a local folder or file for this SFTP transfer');
}

function normalizeLocalPath(value: string): string {
  if (!path.isAbsolute(value) || value.includes('\0') || value.split(path.sep).includes('..')) throw denied();
  return path.normalize(value);
}

export async function grantLocalTransferPath(
  sender: object,
  value: string,
  direction: Direction,
  directory?: boolean
): Promise<{ path: string; isDirectory: boolean; size: number }> {
  const selected = normalizeLocalPath(value);
  const exactDownload = direction === 'download' && !directory;
  const canonical = exactDownload ? undefined : await realpath(selected);
  const selection = canonical ? await lstat(canonical) : undefined;
  const isDirectory = directory ?? selection?.isDirectory() ?? false;
  if (selection && (isDirectory ? !selection.isDirectory() : !selection.isFile())) throw denied();
  const file = isDirectory ? undefined : path.basename(canonical ?? selected);
  const root = isDirectory ? canonical! : canonical ? path.dirname(canonical) : await realpath(path.dirname(selected));
  const stats = await lstat(root);
  const grant: LocalTransferGrant = {
    selected, root, direction, device: stats.dev, inode: stats.ino, file,
  };
  await resolveLocalTransferPath(grant, selected, isDirectory);
  const grants = grantsBySender.get(sender) ?? new Map<string, LocalTransferGrant>();
  grants.set(JSON.stringify([selected, direction]), grant);
  grantsBySender.set(sender, grants);
  return { path: selected, isDirectory, size: selection?.size ?? 0 };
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

  const root = await lstat(grant.root);
  if (!root.isDirectory() || root.dev !== grant.device || root.ino !== grant.inode ||
      await realpath(grant.root) !== grant.root) throw denied();

  const parts = relative ? relative.split(path.sep) : [];
  let target = grant.root;
  for (const [index, part] of parts.entries()) {
    target = path.join(target, part);
    const stats = await lstat(target).catch((error: NodeJS.ErrnoException) => {
      if (grant.direction === 'download' && error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (!stats) continue;
    const expectDirectory = directory || index < parts.length - 1;
    if (expectDirectory ? !stats.isDirectory() :
      !stats.isFile() || (grant.direction === 'download' && stats.nlink !== 1)) throw denied();
  }
  return target;
}
