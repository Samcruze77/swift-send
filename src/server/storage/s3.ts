// S3-compatible object storage (AWS S3, Cloudflare R2, MinIO, Backblaze B2...) over plain HTTPS with AWS Signature V4.
// No SDK: one signer (checked against AWS's published SigV4 test vector in tests) plus PUT/GET/DELETE of one object.
// Implemented from the S3 REST API documentation; NOT externally verified until run against a real bucket
// (`npm run check:storage`, see docs/PHASE3.md).
//
// Config: S3_BUCKET, S3_REGION (use "auto" for R2), S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY,
//         S3_ENDPOINT (optional; set for R2/MinIO, e.g. https://<account>.r2.cloudflarestorage.com),
//         S3_FORCE_PATH_STYLE=true (implied when S3_ENDPOINT is set), S3_KEY_PREFIX (optional)
import crypto from 'crypto';
import { ObjectStorage, PutOptions, StorageError, assertSafeKey } from './types';

const sha256 = (d: string | Buffer) => crypto.createHash('sha256').update(d).digest('hex');
const hmac = (k: Buffer | string, d: string) => crypto.createHmac('sha256', k).update(d).digest();
/** RFC 3986 encoding as SigV4 requires (keeps '/' only when asked). */
const enc = (s: string, keepSlash = false) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()).replace(/%2F/g, keepSlash ? '/' : '%2F');

export interface SignInput {
  method: string; host: string; path: string; query?: Record<string, string>;
  headers: Record<string, string>; payloadHash: string;
  region: string; service?: string; accessKeyId: string; secretAccessKey: string; amzDate: string; // 20130524T000000Z
}

/** Returns the Authorization header value. `headers` must include every header to sign (host is added if missing). */
export function signV4(i: SignInput): { authorization: string; signature: string; canonicalRequest: string } {
  const service = i.service ?? 's3';
  const date = i.amzDate.slice(0, 8);
  const headers: Record<string, string> = { host: i.host, ...Object.fromEntries(Object.entries(i.headers).map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, ' ')])) };
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map((n) => `${n}:${headers[n]}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalQuery = Object.entries(i.query ?? {}).map(([k, v]) => [enc(k), enc(v)] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('&');
  const canonicalRequest = [i.method, i.path, canonicalQuery, canonicalHeaders, signedHeaders, i.payloadHash].join('\n');
  const scope = `${date}/${i.region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', i.amzDate, scope, sha256(canonicalRequest)].join('\n');
  const kDate = hmac('AWS4' + i.secretAccessKey, date);
  const key = hmac(hmac(hmac(kDate, i.region), service), 'aws4_request');
  const signature = crypto.createHmac('sha256', key).update(toSign).digest('hex');
  return { authorization: `AWS4-HMAC-SHA256 Credential=${i.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`, signature, canonicalRequest };
}

export interface S3Config { bucket: string; region: string; accessKeyId: string; secretAccessKey: string; endpoint?: string; pathStyle?: boolean; prefix?: string }

export const s3ConfigFromEnv = (): S3Config => {
  const need = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`${k} is required for STORAGE_DRIVER=s3`); return v; };
  return {
    bucket: need('S3_BUCKET'), region: need('S3_REGION'), accessKeyId: need('S3_ACCESS_KEY_ID'), secretAccessKey: need('S3_SECRET_ACCESS_KEY'),
    endpoint: process.env.S3_ENDPOINT, pathStyle: process.env.S3_FORCE_PATH_STYLE === 'true' || !!process.env.S3_ENDPOINT, prefix: process.env.S3_KEY_PREFIX,
  };
};

export class S3Storage implements ObjectStorage {
  readonly name = 's3';
  constructor(private c: S3Config) {}

  private target(key: string) {
    assertSafeKey(key);
    const full = (this.c.prefix ? this.c.prefix.replace(/\/+$/, '') + '/' : '') + key;
    const ep = new URL(this.c.endpoint ?? `https://s3.${this.c.region}.amazonaws.com`);
    if (this.c.pathStyle || this.c.endpoint) return { url: `${ep.protocol}//${ep.host}/${enc(this.c.bucket)}/${enc(full, true)}`, host: ep.host, path: `/${enc(this.c.bucket)}/${enc(full, true)}` };
    const host = `${this.c.bucket}.${ep.host}`;
    return { url: `${ep.protocol}//${host}/${enc(full, true)}`, host, path: `/${enc(full, true)}` };
  }

  private async call(method: 'PUT' | 'GET' | 'DELETE', key: string, body?: Buffer, extra: Record<string, string> = {}): Promise<Response> {
    const t = this.target(key);
    const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
    const payloadHash = sha256(body ?? '');
    const headers = { 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate, ...extra };
    const { authorization } = signV4({ method, host: t.host, path: t.path, headers, payloadHash, region: this.c.region, accessKeyId: this.c.accessKeyId, secretAccessKey: this.c.secretAccessKey, amzDate });
    try {
      return await fetch(t.url, { method, headers: { ...headers, authorization }, body: body ? new Uint8Array(body) : undefined, signal: AbortSignal.timeout(20_000) });
    } catch (e: any) { throw new StorageError(`S3 unreachable: ${e?.message ?? e}`); }
  }

  async put(key: string, data: Buffer, opts: PutOptions = {}) {
    // If-None-Match makes S3/R2 refuse to overwrite (keys are unique; an overwrite means a bug or an attack)
    const r = await this.call('PUT', key, data, { 'content-type': opts.contentType ?? 'application/octet-stream', 'if-none-match': '*' });
    if (!r.ok) throw new StorageError(`S3 put failed (${r.status})`, r.status);
  }
  async get(key: string) {
    const r = await this.call('GET', key);
    if (r.status === 404) throw new StorageError('Object not found', 404, true);
    if (!r.ok) throw new StorageError(`S3 get failed (${r.status})`, r.status);
    return Buffer.from(await r.arrayBuffer());
  }
  async delete(key: string) {
    const r = await this.call('DELETE', key);
    if (!r.ok && r.status !== 404) throw new StorageError(`S3 delete failed (${r.status})`, r.status);
  }
}
