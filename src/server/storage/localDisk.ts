// Local disk storage: development, tests and single-host installs with a persistent volume. Production refuses this
// driver unless STORAGE_ALLOW_LOCAL=true (a container's filesystem is discarded on redeploy, losing proof photos).
import fs from 'fs/promises';
import path from 'path';
import { ObjectStorage, StorageError, assertSafeKey } from './types';

export class LocalDiskStorage implements ObjectStorage {
  readonly name = 'local';
  constructor(private root: string) {}
  private resolve(key: string) {
    assertSafeKey(key);
    const full = path.resolve(this.root, key);
    if (!full.startsWith(path.resolve(this.root) + path.sep)) throw new StorageError('Invalid storage key'); // no path traversal
    return full;
  }
  async put(key: string, data: Buffer) {
    const full = this.resolve(key);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, data, { flag: 'wx' });
  }
  async get(key: string) {
    try { return await fs.readFile(this.resolve(key)); }
    catch (e: any) { if (e?.code === 'ENOENT') throw new StorageError('Object not found', 404, true); throw e; }
  }
  async delete(key: string) { await fs.rm(this.resolve(key), { force: true }); }
}

/** In-memory storage for tests. */
export class MemoryStorage implements ObjectStorage {
  readonly name = 'memory';
  objects = new Map<string, { data: Buffer; contentType?: string }>();
  async put(key: string, data: Buffer, opts?: { contentType?: string }) {
    assertSafeKey(key);
    if (this.objects.has(key)) throw new StorageError('Object exists', 409);
    this.objects.set(key, { data, contentType: opts?.contentType });
  }
  async get(key: string) { const o = this.objects.get(key); if (!o) throw new StorageError('Object not found', 404, true); return o.data; }
  async delete(key: string) { this.objects.delete(key); }
}
