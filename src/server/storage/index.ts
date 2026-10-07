// Storage selection: STORAGE_DRIVER=local (default in development) | s3. Production requires s3 unless STORAGE_ALLOW_LOCAL=true.
import path from 'path';
import { LocalDiskStorage } from './localDisk';
import { S3Storage, s3ConfigFromEnv } from './s3';
import type { ObjectStorage } from './types';

export * from './types';
export { LocalDiskStorage, MemoryStorage } from './localDisk';
export { S3Storage } from './s3';

let storage: ObjectStorage | null = null;

export function getStorage(): ObjectStorage {
  if (storage) return storage;
  const driver = (process.env.STORAGE_DRIVER || 'local').toLowerCase();
  if (driver === 's3') storage = new S3Storage(s3ConfigFromEnv());
  else if (driver === 'local') storage = new LocalDiskStorage(process.env.UPLOAD_DIR || path.resolve('.local', 'uploads'));
  else throw new Error(`STORAGE_DRIVER=${driver} is not supported (local, s3)`);
  return storage;
}
export const setStorage = (s: ObjectStorage | null) => { storage = s; };
