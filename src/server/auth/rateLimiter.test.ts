// authRateLimiter: credential checks count only failures; other routes count every request.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { authRateLimiter, resetRateLimits } from './auth.middleware';

let server: Server;
let base: string;

before(async () => {
  const app = express();
  app.use(express.json());
  // A stand-in login: the password "right" succeeds, anything else is a 401.
  const check = (req: express.Request, res: express.Response) => {
    if (req.body?.password === 'right') res.json({ ok: true });
    else res.status(401).json({ ok: false });
  };
  app.post('/login', authRateLimiter(15, 3, { failuresOnly: true }), check);
  app.post('/send', authRateLimiter(15, 3), (_req, res) => { res.json({ ok: true }); });
  server = app.listen(0);
  await new Promise<void>((r) => server.once('listening', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => resetRateLimits());

const post = async (path: string, body: unknown = {}) => {
  const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() as any };
};
const login = (password: string) => post('/login', { password });

describe('authRateLimiter', () => {
  it('never locks out repeated successful logins', async () => {
    for (let i = 0; i < 10; i++) assert.equal((await login('right')).status, 200, `success #${i + 1}`);
  });

  it('locks out after too many failed logins, with the "failed attempts" wording', async () => {
    for (let i = 0; i < 3; i++) assert.equal((await login('wrong')).status, 401);
    const locked = await login('wrong');
    assert.equal(locked.status, 429);
    assert.match(locked.body.message, /Too many failed attempts/);
    // The lockout also blocks a correct password until it expires.
    assert.equal((await login('right')).status, 429);
  });

  it('successes in between do not add to the failure count', async () => {
    for (const p of ['wrong', 'right', 'right', 'wrong', 'right', 'right']) await login(p);
    assert.equal((await login('wrong')).status, 401, 'third failure is still checked: successes were not counted');
    assert.equal((await login('right')).status, 429, 'with three failures used, the next attempt is refused');
  });

  it('routes without failuresOnly count every request and say "requests"', async () => {
    for (let i = 0; i < 3; i++) assert.equal((await post('/send')).status, 200);
    const limited = await post('/send');
    assert.equal(limited.status, 429);
    assert.match(limited.body.message, /Too many requests/);
    assert.doesNotMatch(limited.body.message, /failed/);
  });
});
