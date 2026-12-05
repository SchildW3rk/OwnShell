import * as fs from 'fs';
import { createGunzip } from 'zlib';

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}


/**
 * Whether a gzip file holds a second gzip stream: a compressed MongoDB archive from an OwnShell
 * version that gzipped the output of `mongodump --gzip` again. False for anything unreadable.
 */
export function hasInnerGzip(file: string): Promise<boolean> {
  return new Promise((resolve) => {
    const input = fs.createReadStream(file);
    const gunzip = createGunzip();
    let head = Buffer.alloc(0);
    const done = (inner: boolean) => {
      input.destroy();
      gunzip.destroy();
      resolve(inner);
    };
    gunzip.on('data', (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      if (head.length >= 2) done(head[0] === 0x1f && head[1] === 0x8b);
    });
    gunzip.on('end', () => done(false));
    gunzip.on('error', () => done(false));
    input.on('error', () => done(false));
    input.pipe(gunzip);
  });
}
