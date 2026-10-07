// Per-delivery monotonically increasing sequence number shared by status and location broadcasts (clients use it to
// drop stale/out-of-order updates and to ask for what they missed after reconnecting).
const seq = new Map<string, number>();
export function nextSeq(deliveryId: string): number {
  const n = (seq.get(deliveryId) ?? 0) + 1;
  seq.set(deliveryId, n);
  return n;
}
