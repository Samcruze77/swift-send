// Where the payment provider sends the browser after checkout (/payment/callback?reference=...).
// The page NEVER trusts what the URL or the provider's redirect says. It asks our server, which asks the provider.
import React, { useCallback, useEffect, useState } from 'react';
import { Card, CardContent } from '../ui/card';
import { Button } from '../ui/button';
import { api, errText } from '../../services/sharedApi';
import { Notice, formatNgn } from '../common/ui';
import type { PaymentDto } from '../../../packages/shared/src';

export const PaymentCallback: React.FC<{ onDone: (tab: string) => void }> = ({ onDone }) => {
  const reference = new URLSearchParams(window.location.search).get('reference') || new URLSearchParams(window.location.search).get('trxref');
  const [payment, setPayment] = useState<PaymentDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [tries, setTries] = useState(0);

  const check = useCallback(async () => {
    if (!reference) { setError('No payment reference in the link.'); setChecking(false); return; }
    setChecking(true);
    try { const r = await api.verifyPayment(reference); setPayment(r.data); setError(null); } catch (e) { setError(errText(e)); } finally { setChecking(false); }
  }, [reference]);

  useEffect(() => { check(); }, [check, tries]);
  // the webhook may arrive a moment after the redirect: keep asking the server for a short while
  useEffect(() => {
    if (payment && ['PENDING', 'INITIALIZED'].includes(payment.status) && tries < 6) { const t = setTimeout(() => setTries((n) => n + 1), 2500); return () => clearTimeout(t); }
  }, [payment, tries]);

  const finish = (tab: string) => { window.history.replaceState({}, '', '/'); onDone(tab); };
  const paid = payment && ['SUCCESS', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(payment.status);

  return (
    <div className="mx-auto max-w-md pt-16">
      <Card><CardContent className="p-6 space-y-4 text-center">
        <h1 className="text-lg font-black text-white">{paid ? 'Payment confirmed' : payment?.status === 'FAILED' ? 'Payment not completed' : 'Confirming your payment…'}</h1>
        {payment && <div className="text-xs text-slate-400">{formatNgn(payment.amountNgn)} · <span className="font-mono">{payment.reference}</span></div>}
        {paid && <Notice tone="ok">{payment!.purpose === 'WALLET_TOPUP' ? 'Your wallet has been credited.' : 'Your delivery is paid and is being dispatched to a rider.'}</Notice>}
        {payment?.status === 'FAILED' && <Notice tone="error">The payment was declined or cancelled. You have not been charged.{payment.failureReason ? ` (${payment.failureReason})` : ''}</Notice>}
        {payment && ['PENDING', 'INITIALIZED'].includes(payment.status) && <Notice tone="info">We have not received confirmation from the payment provider yet. This usually takes a few seconds.</Notice>}
        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex justify-center gap-2">
          {payment && ['PENDING', 'INITIALIZED'].includes(payment.status) && <Button variant="outline" size="sm" disabled={checking} onClick={() => setTries((n) => n + 1)}>Check again</Button>}
          <Button variant="emerald" size="sm" onClick={() => finish(payment?.purpose === 'DELIVERY' ? 'deliveries' : 'wallet')}>{payment?.purpose === 'DELIVERY' ? 'View my deliveries' : 'Go to wallet'}</Button>
        </div>
      </CardContent></Card>
    </div>
  );
};
