// SwiftSend server entrypoint: composition root only. Business logic lives in src/server/**.
import http from 'http';
import path from 'path';
import dotenv from 'dotenv';
import express, { Request, Response } from 'express';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// The bundled server (dist/server.mjs, `npm start`) is the production artifact: default to production unless told otherwise.
if (path.basename(__dirname) === 'dist' && !process.env.NODE_ENV) process.env.NODE_ENV = 'production';

dotenv.config({ path: ['.env.local', '.env'] });
// Bundled server lives in dist/ next to the SPA assets; in source form the assets are in ./dist.
const STATIC_DIR = path.basename(__dirname) === 'dist' ? __dirname : path.join(__dirname, 'dist');

async function startServer() {
  // Imported after dotenv so modules that read process.env at load time see the configured values.
  const { validateEnv, isProduction } = await import('./src/server/config/env');
  validateEnv();

  const { createApp } = await import('./src/server/app');
  const { TrackingSocketServer } = await import('./src/server/realtime/trackingSocketServer');
  const { initRedis } = await import('./src/server/realtime/redisClient');
  const { prisma } = await import('./src/server/db/prisma');
  const { logger } = await import('./src/server/monitoring/logger');
  const { startWorkers, stopWorkers } = await import('./src/server/workers/maintenance');

  await prisma.$connect();
  await initRedis(); // optional: no-op without REDIS_URL

  if (!isProduction() && process.env.SEED_DEV_DATA === 'true') {
    const { seedDevData } = await import('./src/server/db/seedDev');
    await seedDevData();
  }

  const app = createApp();

  // Vite dev middleware, or the built SPA in production. Registered after /api so API 404s stay JSON.
  // SERVE_SPA=false starts the API without any web front end (in development this skips the Vite dev server and saves RAM
  // when only the mobile app or tests need the API).
  if (!isProduction() && process.env.SERVE_SPA !== 'false') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  } else if (isProduction() && process.env.SERVE_SPA !== 'false') {
    app.use(express.static(STATIC_DIR));
    app.get('*', (_req: Request, res: Response) => res.sendFile(path.join(STATIC_DIR, 'index.html')));
  }

  const server = http.createServer(app);
  const sockets = new TrackingSocketServer(server);

  startWorkers(); // offer expiry, dispatch retries, refunds, unpaid-delivery expiry, webhook delivery

  const PORT = Number(process.env.PORT) || 3000;
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`SwiftSend API listening on port ${PORT} (${isProduction() ? 'production' : 'development'})`);
  });

  const shutdown = async (signal: string) => {
    logger?.info?.(`Received ${signal}, shutting down`);
    stopWorkers();
    await sockets.close();
    server.close(async () => {
      await prisma.$disconnect();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Server startup failed:', err.message ?? err);
  process.exit(1);
});
