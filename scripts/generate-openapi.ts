// Generates docs/openapi/v1.json from the code (src/server/openapi). `npm run openapi:generate` writes it; `npm run openapi:check` fails if
// the checked-in file is out of date (also enforced by the test suite).
import fs from 'fs';
import path from 'path';
import { buildV1OpenApi } from '../src/server/openapi/v1.openapi';

const file = path.resolve('docs', 'openapi', 'v1.json');
const text = JSON.stringify(buildV1OpenApi(), null, 2) + '\n';
if (process.argv.includes('--check')) {
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (current !== text) { console.error('docs/openapi/v1.json is out of date. Run: npm run openapi:generate'); process.exit(1); }
  console.log('docs/openapi/v1.json is up to date.');
} else {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  console.log(`wrote ${path.relative(process.cwd(), file)} (${text.length} bytes)`);
}
