// Real PostgreSQL (via the `embedded-postgres` dev dependency) for local development and tests,
// so contributors without Docker or a system Postgres can still run the full stack.
// Never used in production: production supplies DATABASE_URL explicitly.
import EmbeddedPostgres from 'embedded-postgres';
import fs from 'fs';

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
    stop: () => pg.stop(),
  };
}
