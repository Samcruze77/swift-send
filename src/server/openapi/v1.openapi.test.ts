// Consistency tests for the OpenAPI document (no database needed): the document must describe exactly the routes, scopes, limits and
// behaviours that exist in the source, must be a valid OpenAPI 3.1 document, must contain no secrets, and the checked-in copy must be current.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import { Validator } from '@seriousme/openapi-schema-validator';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { z } from 'zod';
import { createRequire } from 'module';
const nodeRequire = createRequire(import.meta.url);
process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://x:x@127.0.0.1:1/x';
import { buildV1OpenApi, OPERATIONS, DESCRIPTION } from './v1.openapi';
import * as R from './v1.responses';
import { EXAMPLES } from './v1.examples';
import { v1Router } from '../modules/merchant/v1.routes';
import { allowedNextStatuses, DELIVERY_STATUSES } from '../domain/delivery/deliveryStateMachine';
import { API_SCOPES } from '../modules/merchant/apiKeys';
import { MERCHANT_EVENTS } from '../modules/webhooks/outbound';
import { merchantDeliverySchema, merchantQuoteSchema } from '../modules/merchant/merchant.service';
import { v1CancelBody, v1WebhookEndpointCreate, v1WebhookEndpointPatch, v1ReplayBody } from '../modules/merchant/v1.schemas';
import { DeliveryStatus as PrismaDeliveryStatus } from '@prisma/client';

const doc = buildV1OpenApi();
const text = JSON.stringify(doc);
const read = (f: string) => fs.readFileSync(f, 'utf8');
const ROUTES_SRC = read('src/server/modules/merchant/v1.routes.ts');
const OUTBOUND_SRC = read('src/server/modules/webhooks/outbound.ts');
const ALL_SRC = fs.readdirSync('src/server', { recursive: true }).map(String).filter((f) => f.endsWith('.ts') && !f.includes('testing') && !f.endsWith('.test.ts')).map((f) => read(`src/server/${f}`)).join('\n');

/** Real routes registered on the /v1 express router: "METHOD /v1/path/{param}". */
function implementedRoutes(): string[] {
  const out: string[] = [];
  for (const layer of (v1Router as any).stack) {
    if (!layer.route) continue;
    for (const m of Object.keys(layer.route.methods)) out.push(`${m.toUpperCase()} /v1${layer.route.path.replace(/:([A-Za-z]+)/g, '{$1}')}`);
  }
  return out.sort();
}
const documentedRoutes = () => Object.entries(doc.paths as Record<string, any>).flatMap(([p, item]) => Object.keys(item).map((m) => `${m.toUpperCase()} ${p}`)).sort();

describe('OpenAPI document: structure', () => {
  it('is a valid OpenAPI 3.1 document', async () => {
    const v = new Validator();
    const r = await v.validate(JSON.parse(text));
    assert.equal(r.valid, true, JSON.stringify(r.errors ?? r, null, 1).slice(0, 1500));
    assert.equal(doc.openapi, '3.1.0');
  });

  it('every $ref resolves, every operationId is unique, and every operation declares security, tags, responses and a success response', () => {
    const refs = [...text.matchAll(/"\$ref":"(#[^"]+)"/g)].map((m) => m[1]);
    for (const r of refs) { const parts = r.slice(2).split('/'); let n: any = doc; for (const p of parts) n = n?.[p]; assert.ok(n !== undefined, `unresolved $ref ${r}`); }
    const ids = OPERATIONS.map((o) => o.operationId); assert.equal(new Set(ids).size, ids.length);
    for (const [p, item] of Object.entries(doc.paths as Record<string, any>)) for (const [m, op] of Object.entries<any>(item)) {
      assert.ok(op.security?.length, `${m} ${p} security`); assert.ok(op.tags?.length); assert.ok(Object.keys(op.responses).some((c) => /^2/.test(c)), `${m} ${p} success response`);
      assert.ok(op.responses['401'], `${m} ${p} documents 401`); assert.ok(op.responses['429'], `${m} ${p} documents 429`);
    }
  });

  it('describes ONLY the public /v1 contract: no customer, rider, admin, dashboard or provider-callback endpoints', () => {
    for (const p of Object.keys(doc.paths)) assert.match(p, /^\/v1\//, p);
    for (const banned of ['/api/', '/admin', '/rider', '/wallet', '/payments/', '/auth/', '/openapi']) assert.equal(Object.keys(doc.paths).some((p) => p.includes(banned)), false, banned);
    assert.deepEqual(Object.keys(doc.webhooks), ['delivery.event']);
    assert.deepEqual(Object.keys(doc.components.securitySchemes).sort(), ['ApiKeyBearer', 'WebhookSignature']);
  });

  it('the checked-in docs/openapi/v1.json is exactly what the code generates (run `npm run openapi:generate` after changing a contract)', () => {
    assert.equal(read('docs/openapi/v1.json'), JSON.stringify(doc, null, 2) + '\n');
  });
});

describe('OpenAPI document vs the implemented /v1 routes', () => {
  it('every documented operation is a real route and every real route is documented (methods and paths match exactly)', () => {
    const real = implementedRoutes(); const docd = documentedRoutes();
    assert.deepEqual(docd.filter((r) => !real.includes(r)), [], 'documented but not implemented');
    assert.deepEqual(real.filter((r) => !docd.includes(r)), [], 'implemented but not documented');
    assert.equal(real.length, OPERATIONS.length);
    assert.equal(real.length, 16);
  });

  it('the scope documented for each operation is the scope the route enforces', () => {
    const declared = [...ROUTES_SRC.matchAll(/v1Router\.(get|post|patch|delete)\('([^']+)',\s*scope\('([^']+)'\)/g)].map((m) => ({ key: `${m[1].toUpperCase()} /v1${m[2].replace(/:([A-Za-z]+)/g, '{$1}')}`, scope: m[3] }));
    assert.equal(declared.length, 16);
    for (const d of declared) {
      const [m, p] = d.key.split(' '); const op = (doc.paths as any)[p][m.toLowerCase()];
      assert.equal(op['x-required-scope'], d.scope, d.key);
      assert.deepEqual(op.security, [{ ApiKeyBearer: [d.scope] }], d.key);
    }
    for (const s of OPERATIONS.map((o) => o.scope)) assert.ok((API_SCOPES as readonly string[]).includes(s));
  });

  it('idempotency is documented exactly where the code requires it', () => {
    const required = [...ROUTES_SRC.matchAll(/v1Router\.post\('([^']+)'(?:(?!v1Router\.)[\s\S])*?readIdempotencyKey\(req, true\)/g)].map((m) => `POST /v1${m[1]}`);
    assert.deepEqual(required, ['POST /v1/deliveries']);
    const documented = documentedRoutes().filter((r) => { const [m, p] = r.split(' '); return (doc.paths as any)[p][m.toLowerCase()]['x-idempotency'] === 'required'; });
    assert.deepEqual(documented, required);
    const params = (doc.paths as any)['/v1/deliveries'].post.parameters as any[];
    assert.ok(params.some((x) => x.name === 'Idempotency-Key' && x.in === 'header' && x.required && x.schema.minLength === 8 && x.schema.maxLength === 128));
  });

  it('request schemas in the document are generated from the schemas the handlers parse with', () => {
    const gen = (s: z.ZodType) => { const { $schema, ...r } = z.toJSONSchema(s, { target: 'draft-2020-12', io: 'input', unrepresentable: 'any' }) as any; void $schema; return r; };
    const strip = (n: any): any => (Array.isArray(n) ? n.map(strip) : n && typeof n === 'object' ? Object.fromEntries(Object.entries(n).filter(([k]) => k !== '$id').map(([k, v]) => [k, strip(v)])) : n);
    const pairs: Array<[string, z.ZodType]> = [['CreateDeliveryRequest', merchantDeliverySchema], ['CreateQuoteRequest', merchantQuoteSchema], ['CancelDeliveryRequest', v1CancelBody], ['CreateWebhookEndpointRequest', v1WebhookEndpointCreate], ['UpdateWebhookEndpointRequest', v1WebhookEndpointPatch], ['ReplayWebhookEventRequest', v1ReplayBody]];
    for (const [id, s] of pairs) assert.deepEqual(strip((doc.components.schemas as any)[id]), strip(gen(s)), id);
    // required fields of the create-delivery body, spelled out so a loosened schema is noticed in review too
    const cd = (doc.components.schemas as any).CreateDeliveryRequest;
    assert.deepEqual([...cd.required].sort(), ['dropoff', 'package', 'pickup']);
    assert.deepEqual([...cd.properties.dropoff.required].sort(), ['address', 'contact_name', 'contact_phone', 'lat', 'lng']);
  });

  it('query parameters of the list endpoints come from the handlers\' schemas (names, defaults, bounds)', () => {
    const q = Object.fromEntries(((doc.paths as any)['/v1/deliveries'].get.parameters as any[]).map((p) => [p.name, p]));
    assert.deepEqual(Object.keys(q).sort(), ['cursor', 'external_reference', 'from', 'limit', 'q', 'source', 'status', 'to']);
    assert.equal(q.limit.schema.maximum, 100); assert.equal(q.limit.schema.minimum, 1); assert.equal(q.limit.schema.default, 50);
    assert.deepEqual(q.source.schema.enum, ['WEB', 'MOBILE', 'API']);
    const e = Object.fromEntries(((doc.paths as any)['/v1/webhook-events'].get.parameters as any[]).map((p) => [p.name, p]));
    assert.equal(e.limit.schema.default, 25); assert.equal(e.limit.schema.maximum, 100);
  });
});

describe('Documented behaviour matches the implementation constants', () => {
  it('numbers quoted in the prose (limits, retries, timeouts, windows) equal the values in the source', () => {
    assert.match(OUTBOUND_SRC, /DEFAULT_SCHEDULE_S = \[10, 60, 300, 1800, 7200, 21600\]/); assert.match(DESCRIPTION, /after 10 s, 1 min, 5 min, 30 min, 2 h and 6 h/);
    assert.match(OUTBOUND_SRC, /TIMEOUT_MS = 8000/); assert.match(DESCRIPTION, /within 8 seconds/);
    assert.match(OUTBOUND_SRC, /DISABLE_AFTER_FAILURES = 25/); assert.match(DESCRIPTION, /fails 25 times in a row/);
    assert.match(OUTBOUND_SRC, /MAX_ENDPOINTS = 10/); assert.match(JSON.stringify(doc), /At most 10 endpoints per business/);
    assert.match(read('src/server/modules/merchant/rateLimit.ts'), /\|\| 120/); assert.match(DESCRIPTION, /default 120/);
    assert.match(ROUTES_SRC, /express\.json\(\{ limit: '100kb' \}\)/); assert.match(DESCRIPTION, /100 KB/);
    assert.match(read('src/server/modules/deliveries/delivery.service.ts'), /QUOTE_TTL_MS = 15 \* 60 \* 1000/); assert.match(text, /15 minutes/);
    assert.match(read('src/server/integrations/webhookSignature.ts'), /DEFAULT_TOLERANCE_SECONDS = 300/); assert.match(DESCRIPTION, /older than 5 minutes/);
    assert.match(read('src/server/integrations/webhookSignature.ts'), /SIGNATURE_HEADER = 'x-swiftsend-signature'/);
    assert.match(read('src/server/integrations/webhookSignature.ts'), /`t=\$\{timestamp\},v1=\$\{hmac\('sha256'/);
    assert.match(read('src/server/idempotency/idempotency.ts'), /key\.length < 8 \|\| key\.length > 128/);
    assert.match(OUTBOUND_SRC, /redirect: 'manual'/); assert.match(OUTBOUND_SRC, /'user-agent': 'SwiftSend-Webhooks\/1\.0'/);
    for (const h of ['x-swiftsend-event', 'x-swiftsend-event-id', 'x-swiftsend-delivery-attempt']) assert.match(OUTBOUND_SRC, new RegExp(`'${h}'`));
    assert.match(read('src/server/modules/webhooks/outbound.ts'), /export const API_VERSION = '2026-10-01'/);
  });

  it('the lifecycle table is generated from the state machine, and cancellation is documented exactly where a business may cancel', () => {
    const rows = [...DESCRIPTION.matchAll(/^\| `([a-z_]+)` \| (.*?) \| (yes|no) \|$/gm)];
    assert.equal(rows.length, DELIVERY_STATUSES.length);
    for (const s of DELIVERY_STATUSES) {
      const row = rows.find((r) => r[1] === s.toLowerCase())!;
      const next = allowedNextStatuses(s).map((x) => x.toLowerCase());
      assert.deepEqual([...row[2].matchAll(/`([a-z_]+)`/g)].map((m) => m[1]), next, s);
      assert.equal(row[3] === 'yes', allowedNextStatuses(s, 'BUSINESS').includes('CANCELLED'), `${s} cancel`);
    }
    // the status enums of the schemas are the state machine's list and the Prisma enum, lower-cased
    assert.deepEqual([...R.DeliveryStatusEnum.options], DELIVERY_STATUSES.map((s) => s.toLowerCase()));
    assert.deepEqual(Object.values(PrismaDeliveryStatus).sort(), [...DELIVERY_STATUSES].sort());
    // the API never claims clients can set arbitrary statuses
    assert.match(DESCRIPTION, /Clients cannot set statuses; the single client-requested change is \*\*cancel\*\*/);
    assert.equal(documentedRoutes().some((r) => /PUT|PATCH \/v1\/deliveries/.test(r)), false, 'no status-setting endpoint exists');
  });

  it('event types are the server\'s event list and webhook events cannot carry the handover code', () => {
    assert.deepEqual([...R.EventTypeEnum.options], [...MERCHANT_EVENTS]);
    const ev = (doc.components.schemas as any).WebhookEvent;
    assert.deepEqual(ev.properties.type.enum, [...MERCHANT_EVENTS]);
    assert.match(DESCRIPTION, /Webhook payloads never contain `handover_code`/);
    assert.equal(JSON.stringify(EXAMPLES.webhookEvent).includes('handover_code'), false);
  });

  it('payment statements: wallet-only deliveries, provider-verified funding, no redirect proof, refunds per policy', () => {
    assert.match(read('src/server/modules/merchant/merchant.service.ts'), /paymentMethod: 'WALLET'/);
    for (const phrase of ['paid from the business wallet', 'only** when the server has confirmed it with the provider', 'browser redirect or any client-side message is **never** treated as proof of payment', 'refunded_to_merchant', 'settling the same reference twice']) assert.ok(DESCRIPTION.includes(phrase), phrase);
    assert.match(read('src/server/modules/deliveries/delivery.service.ts'), /REFUNDED_TO_MERCHANT/);
  });

  it('every documented error code exists in the server source (no invented codes)', () => {
    const src = ALL_SRC.toLowerCase();
    const codes = new Set<string>();
    for (const item of Object.values(doc.paths as Record<string, any>)) for (const op of Object.values<any>(item)) for (const r of Object.values<any>(op.responses)) for (const c of r['x-codes'] ?? []) codes.add(c);
    assert.ok(codes.size >= 25, `codes documented: ${codes.size}`);
    for (const c of codes) assert.ok(src.includes(`'${c}'`) || src.includes(`"${c}"`) || src.includes(c), `error code "${c}" does not appear in the server source`);
  });
});

describe('Examples and secrets', () => {
  const ajv = new Ajv2020({ strict: false, allErrors: true }); addFormats(ajv);
  const validate = (schemaId: string, value: unknown) => { const v = ajv.compile({ $ref: `#/components/schemas/${schemaId}`, components: doc.components }); const ok = v(value); return { ok, errors: v.errors }; };

  it('every example validates against its JSON Schema in the document AND against the strict zod schema', () => {
    const zodFor: Record<string, z.ZodType> = { Account: R.Account, Quote: R.Quote, Delivery: R.Delivery, DeliveryList: R.DeliveryList, DeliveryStatusObject: R.DeliveryStatusObject, Tracking: R.Tracking, WebhookEndpoint: R.WebhookEndpoint, WebhookEndpointCreated: R.WebhookEndpointCreated, WebhookEndpointList: R.WebhookEndpointList, WebhookEventList: R.WebhookEventList, RotatedSecret: R.RotatedSecret, TestEventQueued: R.TestEventQueued, ReplayQueued: R.ReplayQueued, CreateDeliveryRequest: merchantDeliverySchema, CreateQuoteRequest: merchantQuoteSchema, CancelDeliveryRequest: v1CancelBody, CreateWebhookEndpointRequest: v1WebhookEndpointCreate, UpdateWebhookEndpointRequest: v1WebhookEndpointPatch, ReplayWebhookEventRequest: v1ReplayBody };
    let checked = 0;
    const check = (schemaId: string, value: unknown, where: string) => {
      const j = validate(schemaId, value); assert.equal(j.ok, true, `${where}: JSON Schema ${schemaId}: ${JSON.stringify(j.errors?.slice(0, 3))}`);
      const zs = zodFor[schemaId]; if (zs) { const r = zs.safeParse(value); assert.equal(r.success, true, `${where}: zod ${schemaId}: ${r.success ? '' : JSON.stringify(r.error.issues.slice(0, 3))}`); }
      checked++;
    };
    for (const [p, item] of Object.entries(doc.paths as Record<string, any>)) for (const [m, op] of Object.entries<any>(item)) {
      const body = op.requestBody?.content?.['application/json']; if (body?.example !== undefined) check(body.schema.$ref.split('/').pop(), body.example, `${m} ${p} request`);
      for (const [code, r] of Object.entries<any>(op.responses)) { const c = r.content?.['application/json']; if (c?.example !== undefined) check(c.schema.$ref.split('/').pop(), c.example, `${m} ${p} ${code}`); }
    }
    for (const [k, v] of Object.entries<any>(doc.webhooks['delivery.event'].post.requestBody.content['application/json'].examples)) { check('WebhookEvent', v.value, `webhook ${k}`); assert.equal(R.WebhookEvent.safeParse(v.value).success, true); }
    assert.ok(checked > 30, `checked ${checked} examples`);
  });

  it('the document contains no credentials, tokens, secrets, real-looking keys or internal hostnames', () => {
    const patterns: Array<[RegExp, string]> = [
      [/ssk_[0-9a-f]{8}_[0-9a-f]{40,}/, 'api key'], [/whsec_[0-9a-f]{32,}/, 'webhook secret'], [/\bsk_(test|live)_[A-Za-z0-9]+/, 'provider secret key'], [/\bpk_(test|live)_/, 'provider public key'],
      [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./, 'JWT'], [/Bearer\s+[A-Za-z0-9._-]{24,}/, 'bearer token'], [/AKIA[0-9A-Z]{12,}/, 'AWS key'], [/re_[A-Za-z0-9]{16,}/, 'resend key'],
      [/postgres(ql)?:\/\//i, 'database url'], [/ExponentPushToken/, 'push token'], [/"password"\s*:|password=/i, 'password'], [/localhost|127\.0\.0\.1|\.internal\b/i, 'internal host'],
    ];
    for (const [re, what] of patterns) assert.equal(re.test(text), false, `document contains a ${what}`);
    for (const secretEnv of ['JWT_SECRET', 'OTP_SECRET', 'ENCRYPTION_KEY', 'PAYSTACK_SECRET_KEY', 'RESEND_API_KEY', 'S3_SECRET_ACCESS_KEY', 'METRICS_TOKEN']) assert.equal(text.includes(secretEnv), false, secretEnv);
    // phone numbers and emails are synthetic: example.com domains and the fictional +23480000000xx range only
    for (const m of text.matchAll(/\+234\d{9,10}/g)) assert.match(m[0], /^\+2348000000\d{3}$/, m[0]);
    for (const m of text.matchAll(/[A-Za-z0-9._-]+@([A-Za-z0-9.-]+)/g)) assert.match(m[1], /^example\.com$/, m[0]);
    assert.match(DESCRIPTION, /Authorization: Bearer ssk_<prefix>_<secret>/);
  });

  it('the documented webhook verification code sample works (extracted from the document and executed)', async () => {
    const code = /```js\n([\s\S]*?)```/.exec(DESCRIPTION)![1];
    const fn = new Function('require', `${code.replace("import crypto from 'node:crypto';", 'const crypto = require("node:crypto");').replace('export function verify', 'function verify')}\nreturn verify;`)(nodeRequire) as (s: string, b: string, h: string, tol?: number) => boolean;
    const { signWebhook } = await import('../integrations/webhookSignature');
    const body = JSON.stringify(EXAMPLES.webhookEvent); const secret = 'whsec_test_example_only';
    const now = Math.floor(Date.now() / 1000);
    assert.equal(fn(secret, body, signWebhook(secret, body, now)), true);
    assert.equal(fn(secret, body + ' ', signWebhook(secret, body, now)), false, 'modified body');
    assert.equal(fn('other', body, signWebhook(secret, body, now)), false, 'wrong secret');
    assert.equal(fn(secret, body, signWebhook(secret, body, now - 301)), false, 'stale timestamp');
    assert.equal(fn(secret, body, 'garbage'), false);
  });
});

describe('Developer documentation (docs/OPENAPI.md) matches the repository', () => {
  const guide = read('docs/OPENAPI.md');

  it('every API prefix mounted by the app is classified in the surface map, and /v1 and webhooks are the only public-spec surfaces', () => {
    const app = read('src/server/app.ts');
    const prefixes = [...new Set([...app.matchAll(/app\.use\('(\/[^']*)'/g)].map((m) => m[1]))].filter((p) => p !== '/api' && !p.includes(':'));
    assert.ok(prefixes.length >= 18, `found ${prefixes.length} mounted prefixes`);
    for (const p of prefixes) assert.ok(guide.includes('`' + p) || guide.includes(p + '/*') || guide.includes('`' + p + '`'), `surface map does not mention ${p}`);
    for (const p of ['/health', '/metrics', '/openapi/v1.json']) assert.ok(guide.includes(p), p);
    assert.ok(guide.includes('**No, by design**'), 'admin APIs are explicitly excluded from the public spec');
  });

  it('files, npm scripts and routes named in the guide exist', () => {
    const pkg = JSON.parse(read('package.json'));
    for (const s of ['openapi:generate', 'openapi:check']) { assert.ok(pkg.scripts[s], s); assert.ok(guide.includes(`npm run ${s}`), s); }
    for (const f of ['docs/openapi/v1.json', 'src/server/openapi/v1.openapi.ts', 'src/server/openapi/v1.responses.ts', 'src/server/openapi/v1.examples.ts', 'src/server/modules/merchant/v1.schemas.ts', 'src/server/modules/merchant/v1.routes.ts', 'scripts/generate-openapi.ts']) assert.ok(fs.existsSync(f), f);
    assert.match(read('src/server/app.ts'), /app\.get\('\/openapi\/v1\.json'/);
    assert.equal(read('src/server/app.ts').includes("'/docs'"), false, 'no interactive docs route');
  });

  it('the inconsistency list states the fixed middleware order, and the code has it', () => {
    const src = ROUTES_SRC;
    assert.ok(src.indexOf("req.requestId = `req_") < src.indexOf("express.json({ limit: '100kb' })"), 'request id is assigned before the body parser');
    assert.ok(guide.includes('Fixed'));
  });
});
