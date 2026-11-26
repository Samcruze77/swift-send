// Integration-test harness: a throwaway real PostgreSQL (embedded), the real migrations, the real Express
// app and Socket.io server on an ephemeral port. Nothing is mocked.
import net from 'net';
import os from 'os';
import fs from 'fs';
import path from 'path';
import http from 'http';
import { execFileSync } from 'child_process';

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

export interface Harness {
  baseUrl: string;
  prisma: typeof import('../db/prisma').prisma;
  stop: () => Promise<void>;
  call: (method: string, url: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string>; raw?: string }) => Promise<{ status: number; body: any; headers: Headers }>;
  login: (email: string, password?: string) => Promise<{ token: string; refreshToken: string; user: any }>;
  /** Local Paystack stand-in the app talks to (initialize / verify / refund / signed webhooks). */
  sandbox: any;
  /** Real funding path: top-up -> provider checkout -> provider confirms -> signed webhook credits the wallet. */
  fund: (token: string, amountNgn: number) => Promise<string>;
}

export async function startHarness(): Promise<Harness> {
  const { startEmbeddedPostgres } = await import('../../../scripts/embeddedPg.mjs');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swiftsend-pg-'));
  const pgPort = await freePort();
  const db = await startEmbeddedPostgres({ dataDir, port: pgPort, database: 'swiftsend_test' });

  process.env.DATABASE_URL = db.url;
  process.env.NODE_ENV = 'test';
  process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? 'error';
  delete process.env.ALLOW_SIMULATED_PAYMENTS;
  process.env.DISPATCH_OFFER_TTL_SECONDS = process.env.DISPATCH_OFFER_TTL_SECONDS ?? '90';
  process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = 'true'; // tests deliver webhooks to localhost receivers
  process.env.PUBLIC_APP_URL = 'http://localhost:3000';
  process.env.PAYSTACK_SECRET_KEY = 'sk_test_harness_secret';
  delete process.env.REDIS_URL;
  delete process.env.JWT_SECRET;
  delete process.env.JWT_REFRESH_SECRET;

  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { env: process.env, stdio: 'pipe', shell: true });

  const { prisma } = await import('../db/prisma');
  const { createApp } = await import('../app');
  const { TrackingSocketServer } = await import('../realtime/trackingSocketServer');
  const { seedDevData, DEV_PASSWORD } = await import('../db/seedDev');
  const { resetRateLimits } = await import('../auth/auth.middleware');

  await seedDevData();

  const app = createApp();
  const server = http.createServer(app);
  const sockets = new TrackingSocketServer(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;

  const { createPaystackSandbox } = await import('../../../scripts/paystack-sandbox.mjs');
  const sandbox = createPaystackSandbox({ port: 0, secret: process.env.PAYSTACK_SECRET_KEY!, webhookUrl: `${baseUrl}/api/webhooks/paystack` });
  const sb = await sandbox.start();
  process.env.PAYSTACK_BASE_URL = sb.url;

  const call: Harness['call'] = async (method, url, opts = {}) => {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
    let body: string | undefined;
    if (opts.raw !== undefined) body = opts.raw;
    else if (opts.body !== undefined) body = JSON.stringify(opts.body);
    if (body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const res = await fetch(baseUrl + url, { method, headers, body });
    const text = await res.text();
    let parsed: any = text;
    try { parsed = JSON.parse(text); } catch { /* non-JSON */ }
    return { status: res.status, body: parsed, headers: res.headers };
  };

  const login: Harness['login'] = async (email, password) => {
    resetRateLimits();
    const r = await call('POST', '/api/auth/login', { body: { email, password: password ?? (email.startsWith('ops@') || /^(operations|dispatch|finance|support|analytics)@/.test(email) ? 'SwiftSendAdmin2026!' : DEV_PASSWORD) } });
    if (r.status !== 200) throw new Error(`login failed for ${email}: ${r.status} ${JSON.stringify(r.body)}`);
    return { token: r.body.tokens.accessToken, refreshToken: r.body.tokens.refreshToken, user: r.body.user };
  };

  const fund: Harness['fund'] = async (token, amountNgn) => {
    const r = await call('POST', '/api/wallet/topup', { token, body: { amountNgn, gateway: 'PAYSTACK' } });
    if (r.status !== 200) throw new Error(`topup failed: ${r.status} ${JSON.stringify(r.body)}`);
    const ref = r.body.payment.reference as string;
    await sandbox.complete(ref, true); // the provider confirms and sends its signed webhook
    return ref;
  };

  return {
    baseUrl, prisma, call, login, sandbox, fund,
    stop: async () => {
      await sandbox.stop();
      await sockets.close();
      server.closeAllConnections(); // keep-alive sockets from fetch() must not hold the server (and the test process) open
      await new Promise<void>((r) => server.close(() => r()));
      await prisma.$disconnect();
      await db.stop();
      for (let i = 0; i < 5; i++) {
        try { fs.rmSync(dataDir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 300)); }
      }
    },
  };
}
