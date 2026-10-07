// Express application factory (no listening, no Vite): importable by tests and by server.ts.
//
// ROUTE ACCESS MAP (also documented in docs/PHASE1_SECURITY_REVIEW.md)
//   PUBLIC            GET  /health, /api/health            liveness: database up/down only
//                     POST /api/auth/{signup,login,refresh,logout,forgot-password,reset-password,verify-email,google}
//                     POST /api/pricing/quote, GET /api/pricing/{rules,zones}, GET /api/track/:code (recipient link)
//                     POST /api/webhooks/{paystack,flutterwave}   (signature-verified)
//                     GET  /openapi/v1.json                       (OpenAPI description of the public /v1 contract; secret-free)
//   AUTHENTICATED     GET  /api/auth/me, /api/deliveries*, /api/wallet*, /api/riders*, /api/analytics, /api/realtime/*, POST /api/pricing/matrix
//                     (each also enforces permissions + ownership scoping, see the modules)
//   PERMISSION-GATED  /api/admin/* (audit:view, admins:manage, customer:manage, rider:manage, settings:manage),
//                     /api/deliveries/:id/assign (dispatch:manage), /api/pricing/test (pricing:manage)
//   API-KEY AUTH      /v1/*  (merchant API; bearer ssk_ key bound to one business; scopes + per-key rate limit)
//   TOKEN-PROTECTED   GET /metrics (METRICS_TOKEN bearer; disabled in production if unset)
import crypto from 'crypto';
import express, { Express, NextFunction, Request, Response } from 'express';
import { authRouter } from './auth/auth.routes';
import { pricingRouter } from './pricing/pricing.routes';
import { realtimeRouter } from './realtime/realtime.routes';
import { deliveryRouter, quoteRouter } from './modules/deliveries/delivery.routes';
import { paymentRouter } from './modules/payments/payment.routes';
import { publicTrackingRouter } from './modules/tracking/public.routes';
import { businessRouter } from './modules/business/business.routes';
import { merchantDashboardRouter } from './modules/merchant/dashboard.routes';
import { v1Router } from './modules/merchant/v1.routes';
import { walletRouter } from './modules/wallet/wallet.routes';
import { riderRouter, riderWorkRouter } from './modules/riders/rider.routes';
import { analyticsRouter } from './modules/analytics/analytics.routes';
import { adminRouter } from './modules/admin/admin.routes';
import { deviceRouter, notificationRouter } from './comms/comms.routes';
import { addressRouter } from './modules/addresses/address.routes';
import { startNotificationSubscribers } from './comms/notify.service';
import { paymentWebhookRouter } from './modules/webhooks/payment.webhooks';
import { getPublicHealth, renderPrometheusMetrics, recordHttpRequest } from './monitoring/metrics';
import { requestCorrelationMiddleware } from './monitoring/logger';
import { asyncHandler, errorHandler } from './http/errors';
import { corsOrigins, isProduction } from './config/env';
import { buildV1OpenApi } from './openapi/v1.openapi';
import { shopifyBusinessRouter, shopifyProviderRouter } from './integrations/shopify/shopify.routes';
import { wooBusinessRouter, wooProviderRouter } from './integrations/woocommerce/woo.routes';

export function createApp(): Express {
  const app = express();
  startNotificationSubscribers(); // domain events -> queued messages (idempotent: subscribes once per process)
  app.disable('x-powered-by');
  // Behind Railway/nginx set TRUST_PROXY=1 so req.ip (rate limits, audit) is the real client address.
  const trust = process.env.TRUST_PROXY;
  if (trust) app.set('trust proxy', /^\d+$/.test(trust) ? Number(trust) : trust === 'true' ? true : trust);

  // Public merchant API: has its own body parser + structured error format, so it is mounted before the global parser.
  app.use('/v1', v1Router);

  // Proof-of-delivery photos arrive as base64 JSON: allow a larger body on that one route only.
  app.use('/api/deliveries/:id/proof', express.json({ limit: '3mb' }));
  // Shopify webhooks are read RAW by their own route (exact bytes for the HMAC, up to 1 MB); everything else uses the global JSON parser below.
  app.use('/api/integrations/shopify', shopifyProviderRouter);
  app.use('/api/integrations/woocommerce', wooProviderRouter); // raw body too: the WooCommerce signature covers the exact bytes
  app.use(express.json({
    limit: '100kb',
    // Keep the exact bytes: webhook signatures are computed over the raw body.
    verify: (req, _res, buf) => { (req as any).rawBody = buf; },
  }));

  // CORS: explicit allow-list only. With no CORS_ORIGINS the API is same-origin only.
  const origins = corsOrigins();
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    const origin = req.headers.origin;
    if (origin && origins?.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key, X-Request-Id');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') return void res.sendStatus(204);
    next();
  });

  app.use(requestCorrelationMiddleware);
  app.use((req, res, next) => {
    res.on('finish', () => recordHttpRequest(req.path, res.statusCode));
    next();
  });

  // Public liveness probe. Detailed health lives at /api/admin/health (settings:manage).
  app.get(['/health', '/api/health'], asyncHandler(async (_req: Request, res: Response) => {
    const h = await getPublicHealth();
    res.status(h.status === 'UP' ? 200 : 503).json(h);
  }));

  // The OpenAPI description of the PUBLIC integration contract (/v1 + webhooks) only. Static, secret-free, cacheable. There is deliberately no
  // interactive /docs page (no third-party scripts served from our origin) and no spec for customer/rider/admin APIs.
  let openApiBody: string | null = null; let openApiEtag = '';
  app.get('/openapi/v1.json', (req: Request, res: Response) => {
    if (!openApiBody) { openApiBody = JSON.stringify(buildV1OpenApi()); openApiEtag = `"${crypto.createHash('sha256').update(openApiBody).digest('hex').slice(0, 32)}"`; }
    res.setHeader('ETag', openApiEtag);
    res.setHeader('Cache-Control', 'public, max-age=300');
    if (req.headers['if-none-match'] === openApiEtag) return void res.status(304).end();
    res.type('application/json').send(openApiBody);
  });

  app.get(['/metrics', '/api/metrics'], (req: Request, res: Response) => {
    const token = process.env.METRICS_TOKEN;
    if (!token) {
      if (isProduction()) return void res.status(404).json({ success: false, error: 'NOT_FOUND' });
    } else {
      const given = Buffer.from(String(req.headers.authorization ?? ''));
      const want = Buffer.from(`Bearer ${token}`);
      if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
        return void res.status(401).json({ success: false, error: 'UNAUTHORIZED' });
      }
    }
    res.set('Content-Type', 'text/plain; version=0.0.4');
    res.send(renderPrometheusMetrics());
  });

  app.use('/api/auth', authRouter);
  app.use('/api/pricing', pricingRouter);
  app.use('/api/realtime', realtimeRouter);
  app.use('/api/quotes', quoteRouter);
  app.use('/api/deliveries', deliveryRouter);
  app.use('/api/payments', paymentRouter);
  app.use('/api/track', publicTrackingRouter);
  app.use('/api/business/integrations/shopify', shopifyBusinessRouter);
  app.use('/api/business/integrations/woocommerce', wooBusinessRouter);
  app.use('/api/business', businessRouter);
  app.use('/api/business', merchantDashboardRouter);
  app.use('/api/rider', riderWorkRouter);
  app.use('/api/wallet', walletRouter);
  app.use('/api/riders', riderRouter);
  app.use('/api/analytics', analyticsRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/addresses', addressRouter);
  app.use('/api/devices', deviceRouter);
  app.use('/api/notifications', notificationRouter);
  app.use('/api/webhooks', paymentWebhookRouter);

  // Unknown API paths must never fall through to the SPA.
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ success: false, error: 'NOT_FOUND', message: 'Unknown API endpoint.' });
  });

  app.use(errorHandler);
  return app;
}

export type { NextFunction };
