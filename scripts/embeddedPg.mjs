// Real PostgreSQL (via the `embedded-postgres` dev dependency) for local development and tests,
// so contributors without Docker or a system Postgres can still run the full stack.
// Never used in production: production supplies DATABASE_URL explicitly.
import EmbeddedPostgres from 'embedded-postgres';
import { spawn } from 'child_process';
import fs from 'fs';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const hasExited = (child) => !child || child.exitCode !== null || child.signalCode !== null;
/** Resolves when the child exits or after `ms`, whichever comes first (never hangs). */
const waitForExit = (child, ms) => (hasExited(child) ? Promise.resolve() : Promise.race([new Promise((r) => child.once('exit', r)), delay(ms)]));

export async function startEmbeddedPostgres({ dataDir, port, database, persistent = true }) {
  const fresh = !fs.existsSync(`${dataDir}/PG_VERSION`);
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: 'postgres',
    password: 'postgres',
    port,
    persistent, // keeps the data dir on stop; callers delete it themselves for throwaway DBs
    // Windows defaults to a legacy code page (WIN1252) which cannot store the naira sign; production Postgres is UTF8.
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    onLog: () => {},
    onError: () => {},
  });
  if (fresh) await pg.initialise();
  await pg.start();
  try {
    await pg.createDatabase(database);
  } catch (e) {
    if (!/already exists/i.test(String(e?.message ?? e))) throw e;
  }
  return {
    url: `postgresql://postgres:postgres@127.0.0.1:${port}/${database}?schema=public`,
    stop: () => stopEmbeddedPostgres(pg, dataDir),
  };
}

/**
 * Stops the server without ever hanging the caller.
 *
 * Why not just `pg.stop()`: on Windows the library force-kills the server with `taskkill /f /t` and then waits, with no
 * timeout, for the process 'exit' event. A force-kill can leave PostgreSQL worker processes (e.g. io_worker) orphaned,
 * and those orphans keep the server's stdout/stderr pipes open, which keeps the Node event loop alive: test files
 * finished every test but their process never exited. The library also registers its 'exit' listener after the fact,
 * so if the server has already stopped it waits forever.
 *
 * So: shut down cleanly with `pg_ctl stop -m fast` (the postmaster stops all of its workers), fall back to the library's
 * stop with a time limit, and finally release the child's pipes so nothing left over can hold the process open.
 */
async function stopEmbeddedPostgres(pg, dataDir) {
  const child = pg.process;
  if (!child) return;

  if (process.platform === 'win32' && !hasExited(child)) {
    try {
      const { pg_ctl } = await import('@embedded-postgres/windows-x64');
      await new Promise((resolve) => {
        const ctl = spawn(pg_ctl, ['stop', '-D', dataDir, '-m', 'fast', '-w', '-t', '20'], { stdio: 'ignore', windowsHide: true });
        const timer = setTimeout(() => { ctl.kill(); resolve(); }, 25_000);
        ctl.once('exit', () => { clearTimeout(timer); resolve(); });
        ctl.once('error', () => { clearTimeout(timer); resolve(); });
      });
      await waitForExit(child, 5_000);
    } catch { /* fall through to the library's stop */ }
  }

  if (!hasExited(child)) await Promise.race([pg.stop(), delay(10_000)]);
  pg.process = undefined; // the library's stop() is a no-op from here on

  for (const s of [child.stdin, child.stdout, child.stderr]) s?.destroy();
  child.removeAllListeners();
  child.unref();
}
