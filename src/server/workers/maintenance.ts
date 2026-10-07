// Background maintenance. Every task is idempotent and uses database compare-and-set, so a timer overlap, a crash
// mid-run, or (later) several instances running it are all safe. Tests call runMaintenanceOnce() directly.
import { processDueRefunds } from '../modules/payments/payment.service';
import { expireStaleOffers, reassignUnreachableRiders, retrySearching } from '../modules/dispatch/dispatch.service';
import { expireUnpaidDeliveries, failSearchTimeouts } from '../modules/deliveries/delivery.service';
import { processDueMessages } from '../comms/notify.service';
import { runShopifyMaintenance } from '../integrations/shopify/shopify.service';
import { runWooMaintenance } from '../integrations/woocommerce/woo.service';
import { processWebhooksNow, startWebhookDispatcher } from '../modules/webhooks/outbound';

type Task = { name: string; run: () => Promise<number | void> };
const extraTasks: Task[] = [];

/** Other modules (e.g. webhook dispatcher) register their periodic work here. */
export const registerMaintenanceTask = (t: Task) => { extraTasks.push(t); };

export async function runMaintenanceOnce(): Promise<Record<string, number | string>> {
  const out: Record<string, number | string> = {};
  const tasks: Task[] = [
    { name: 'expiredOffers', run: () => expireStaleOffers() },
    { name: 'unreachableRiders', run: () => reassignUnreachableRiders() },
    { name: 'searchingRetried', run: () => retrySearching() },
    { name: 'unpaidExpired', run: () => expireUnpaidDeliveries() },
    { name: 'searchTimeouts', run: () => failSearchTimeouts() },
    { name: 'refundsProcessed', run: () => processDueRefunds() },
    { name: 'webhooks', run: async () => (await processWebhooksNow()).deliveries },
    { name: 'messagesSent', run: () => processDueMessages() },
    { name: 'shopify', run: () => runShopifyMaintenance() },
    { name: 'woocommerce', run: () => runWooMaintenance() },
    ...extraTasks,
  ];
  for (const t of tasks) {
    try { out[t.name] = (await t.run()) ?? 0; } catch (e) { out[t.name] = `error: ${(e as Error).message}`; console.error(`[maintenance] ${t.name}`, e); }
  }
  return out;
}

let timer: NodeJS.Timeout | null = null;
let running = false;

export function startWorkers(intervalMs = Number(process.env.MAINTENANCE_INTERVAL_MS) || 5000) {
  if (timer) return;
  startWebhookDispatcher(); // webhook delivery within milliseconds of a status change; the tick is the safety net
  timer = setInterval(async () => {
    if (running) return; // never overlap
    running = true;
    try { await runMaintenanceOnce(); } finally { running = false; }
  }, intervalMs);
  timer.unref();
}

export function stopWorkers() {
  if (timer) clearInterval(timer);
  timer = null;
}
