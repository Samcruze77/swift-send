# syntax=docker/dockerfile:1
# SwiftSend API + SPA. Multi-stage: build with dev dependencies, run with production dependencies only.

# ---- build ---------------------------------------------------------------------------------
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npx prisma generate
# Public (non-secret) Vite variables are baked into the SPA at build time.
ARG VITE_GOOGLE_CLIENT_ID=""
ENV VITE_GOOGLE_CLIENT_ID=$VITE_GOOGLE_CLIENT_ID
RUN npm run build

# ---- runtime -------------------------------------------------------------------------------
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
# `prisma` (CLI) is a runtime dependency so `migrate deploy` can run on boot.
RUN npm ci --omit=dev && npx prisma generate && npm cache clean --force
COPY prisma ./prisma
COPY --from=build /app/dist ./dist

USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# Apply pending migrations (safe to run from several replicas: Prisma takes an advisory lock), then start.
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/server.mjs"]
