// Inbound payment-provider webhooks: POST /api/webhooks/:provider  (paystack | flutterwave)
// Intentionally public (providers cannot log in) but authenticated by the provider's signature over the RAW body.
// All logic (signature, de-duplication, reference/amount checks, settlement) lives in payment.service.
import { Router, Request, Response } from 'express';
import { asyncHandler } from '../../http/errors';
import { handleProviderWebhook } from '../payments/payment.service';

export const paymentWebhookRouter = Router();

paymentWebhookRouter.post('/:provider', asyncHandler(async (req: Request, res: Response) => {
  const r = await handleProviderWebhook(req.params.provider, (req as any).rawBody as Buffer | undefined, req.headers, req.body ?? {});
  res.status(r.httpStatus).json(r.body);
}));
