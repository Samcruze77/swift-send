// Object storage abstraction. The delivery domain depends on this interface only. Objects are private: they are never
// served by URL from the bucket; the API streams them after an authorization check (see delivery.service readProofFile).
export interface PutOptions { contentType?: string }

export interface ObjectStorage {
  readonly name: string;
  /** Writes a new object. Overwriting an existing key is an error (keys are server-generated and unique). */
  put(key: string, data: Buffer, opts?: PutOptions): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

export class StorageError extends Error {
  constructor(message: string, public status?: number, public notFound = false) { super(message); this.name = 'StorageError'; }
}

/** Keys are produced by the server, but providers still refuse anything that could escape their namespace. */
export function assertSafeKey(key: string) {
  if (!key || key.length > 512 || key.startsWith('/') || key.includes('\\') || key.split('/').some((p) => p === '..' || p === '.' || p === '')) throw new StorageError('Invalid storage key');
}
