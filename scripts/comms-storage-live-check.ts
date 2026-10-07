// Live check of the REAL vendors once you have credentials. Run: npm run check:comms -- [--storage] [--email you@x.com] [--sms +234...] [--push ExponentPushToken[..]]
// Each flag runs one real call through SwiftSend's own provider classes (the same code the server uses) and prints PASS/FAIL.
//   --storage  STORAGE_DRIVER=s3 + S3_* : put / get / overwrite-refusal / delete of a throwaway object
//   --email    EMAIL_PROVIDER=resend + RESEND_API_KEY + EMAIL_FROM
//   --sms      SMS_PROVIDER=termii + TERMII_API_KEY + TERMII_SENDER_ID
//   --push     PUSH_PROVIDER=expo (a real device token from the mobile app)
import crypto from 'crypto';
import { S3Storage, s3ConfigFromEnv } from '../src/server/storage/s3';
import { getEmailProvider, getSmsProvider, getPushProvider } from '../src/server/comms/registry';

const arg = (n: string) => { const i = process.argv.indexOf(n); return i < 0 ? undefined : (process.argv[i + 1]?.startsWith('--') ? '' : process.argv[i + 1] ?? ''); };
let failed = 0;
const step = async (name: string, f: () => Promise<string | void>) => {
  try { await f(); console.log(`PASS ${name}`); } catch (e: any) { failed++; console.log(`FAIL ${name} - ${e.message}`); }
};

async function main() {
  let ran = 0;
  if (arg('--storage') !== undefined) {
    ran++;
    const s = new S3Storage(s3ConfigFromEnv());
    const key = `live-check/${crypto.randomUUID()}.bin`;
    const data = crypto.randomBytes(64);
    await step('s3 put', () => s.put(key, data, { contentType: 'application/octet-stream' }));
    await step('s3 get returns the same bytes', async () => { if (!(await s.get(key)).equals(data)) throw new Error('bytes differ'); });
    await step('s3 refuses overwrite', async () => { try { await s.put(key, data); } catch { return; } throw new Error('overwrite was accepted (If-None-Match unsupported by this provider?)'); });
    await step('s3 delete', () => s.delete(key));
    await step('s3 get after delete is notFound', async () => { try { await s.get(key); } catch (e: any) { if (e.notFound) return; throw e; } throw new Error('still readable'); });
  }
  const email = arg('--email');
  if (email) { ran++; await step(`email via ${getEmailProvider().name} to ${email}`, async () => { await getEmailProvider().send({ to: email, subject: 'SwiftSend live check', text: 'If you can read this, the email provider works.' }); }); }
  const sms = arg('--sms');
  if (sms) { ran++; await step(`sms via ${getSmsProvider().name} to ${sms}`, async () => { await getSmsProvider().send({ to: sms, text: 'SwiftSend live check' }); }); }
  const push = arg('--push');
  if (push) { ran++; await step(`push via ${getPushProvider().name}`, async () => { const r = await getPushProvider().send({ token: push, title: 'SwiftSend', body: 'Live check' }); if (r.invalidToken) throw new Error('token not registered'); }); }
  if (!ran) console.log('nothing to check: pass --storage, --email <addr>, --sms <number> and/or --push <token>');
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(`FAIL ${e.message}`); process.exit(1); });
