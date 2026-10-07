// `npm run db:dev` - starts a persistent local PostgreSQL on 127.0.0.1:54329 (database "swiftsend").
// Data lives in .local/pgdata (git-ignored). Leave it running in its own terminal.
import { startEmbeddedPostgres } from './embeddedPg.mjs';
import path from 'path';

const dataDir = path.resolve('.local', 'pgdata');
const db = await startEmbeddedPostgres({ dataDir, port: 54329, database: 'swiftsend' });
console.log(`Local PostgreSQL ready.\nDATABASE_URL=${db.url}\n(Ctrl+C to stop)`);

const shutdown = async () => { await db.stop(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
setInterval(() => {}, 1 << 30);
