# SwiftSend Production Deployment Strategy

This document outlines the production architecture, automated CI/CD pipeline, containerization, observability, disaster recovery, and security hardening for **SwiftSend** — the enterprise dispatch delivery SaaS for Lagos, Nigeria.

---

## 1. High-Level Architecture Topology

```
                                [ End Users / Lagos Couriers / Merchants ]
                                                    │
                                                    ▼
                             ┌──────────────────────────────────────────────┐
                             │       Vercel Edge Global Network (CDN)       │
                             │  - Next.js / React SPA Static Assets         │
                             │  - Strict Security Headers (HSTS, CSP, XFO)  │
                             │  - Edge TLS 1.3 Termination                  │
                             └──────────────────────┬───────────────────────┘
                                                    │
                                                    │ Proxied /api & /socket.io requests
                                                    ▼
                             ┌──────────────────────────────────────────────┐
                             │       Railway Cloud (Europe-West/London)     │
                             │                                              │
                             │  ┌────────────────────────────────────────┐  │
                             │  │  SwiftSend Production Docker Cluster   │  │
                             │  │  - Node.js 20-alpine (Unprivileged)   │  │
                             │  │  - Express REST API                    │  │
                             │  │  - Socket.io Realtime Telemetry        │  │
                             │  │  - PID 1 Signal Trapping (dumb-init)   │  │
                             │  │  - Horizontal Autoscaling (2-10 Pods)  │  │
                             │  └───────────────────┬────────────────────┘  │
                             │                      │                       │
                             │         ┌────────────┴────────────┐          │
                             │         ▼                         ▼          │
                             │  ┌──────────────┐          ┌──────────────┐  │
                             │  │  PgBouncer   │          │   Redis 7    │  │
                             │  │  Connection  │          │   Managed    │  │
                             │  │  Pooler      │          │   Cluster    │  │
                             │  └──────┬───────┘          └──────────────┘  │
                             │         │                         ▲          │
                             │         ▼                         │          │
                             │  ┌──────────────┐                 │          │
                             │  │  PostgreSQL  │                 │          │
                             │  │  16 Engine   │                 │          │
                             │  └──────────────┘                 │          │
                             └───────────────────────────────────┼──────────┘
                                                                 │
                                                    [ Geospatial Pub/Sub & ]
                                                    [ Ephemeral Heartbeats ]
```

---

## 2. CI/CD Pipeline (GitHub Actions)

Located at `.github/workflows/ci-cd.yml`, the pipeline runs 4 automated stages:

| Stage | Trigger | Actions | Gate / Criteria |
| :--- | :--- | :--- | :--- |
| **1. Quality & Lint** | PRs & Pushes to `main`, `develop` | `npm ci`, TypeScript `tsc --noEmit`, ESLint, `npm audit` | 0 type errors, 0 high vulnerabilities |
| **2. Test & Verification** | Needs Stage 1 | Spawns temporary PostgreSQL 16 & Redis 7 services, validates build, runs test suite | 100% test pass rate |
| **3. Container Build & Scan** | Push to `main` | Multi-stage Docker build, layer caching via GitHub Actions cache, pushes image to `ghcr.io` | Clean image scan |
| **4. Zero-Downtime Deploy** | Push to `main` | Triggers Railway deployment (`railway up --detach`), deploys Vercel edge bundle (`vercel --prod`), executes synthetic health check against `/health` | HTTP 200 within 15 seconds |

---

## 3. Docker Containerization Strategy

### Key Design Highlights (`Dockerfile`):
1. **Multi-Stage Build**:
   - `builder`: Installs full build dependencies and compiles client Vite assets.
   - `pruner`: Strips all devDependencies (`npm ci --omit=dev`).
   - `runner`: Uses ultra-lean `node:20-alpine` (final image < 140MB).
2. **PID 1 Signal Handling**:
   - Packaged with `dumb-init` to properly trap `SIGTERM` and `SIGINT` signals, ensuring active WebSocket connections and database transactions gracefully drain before container termination.
3. **Least Privilege Non-Root Execution**:
   - Runs exclusively under unprivileged user `swiftsend:swiftsend` (UID 1001, GID 1001).
4. **Built-in Health Probe**:
   - Docker `HEALTHCHECK` directive executes `curl -f http://localhost:3000/health || exit 1` every 30 seconds.

---

## 4. Database & Redis Strategy

### PostgreSQL 16:
- **Connection Pooling**: Managed via PgBouncer in `transaction` mode. Avoids Node.js connection exhaustion when 500+ couriers broadcast live telemetry simultaneously.
- **Indexes**:
  - `idx_deliveries_tracking_number` on `deliveries(tracking_number)`
  - `idx_deliveries_status` on `deliveries(status)`
  - `idx_riders_status` on `riders(status)`

### Redis 7 (Multi-Role Engine):
1. **Pub/Sub Cluster Adapter**: Synchronizes Socket.io events across multiple Railway containers via `@socket.io/redis-adapter`.
2. **Geospatial Courier Tracking**:
   - Uses Redis `GEOADD` and `GEORADIUS` to identify riders within a 5km radius of pickup hubs.
3. **Heartbeat & Offline Detection**:
   - Couriers write `SET rider:heartbeat:<riderId> <timestamp> EX 30`.
   - Redis key expiration automatically triggers rider offline state transitions.
4. **Sliding-Window Rate Limiting**:
   - Enforces a maximum of 120 requests/minute per IP address on public endpoints.

---

## 5. Monitoring, Logging & Observability

### Endpoints:
- **`GET /health`**: Returns detailed system health, probing PostgreSQL connectivity, Redis latency, process memory (RSS, Heap), and uptime.
- **`GET /metrics`**: Prometheus-formatted telemetry including:
  - `swiftsend_active_websocket_connections`
  - `swiftsend_rider_location_updates_total`
  - `swiftsend_delivery_state_transitions_total`
  - `swiftsend_reconnect_attempts_total`
  - `swiftsend_offline_detections_total`
  - `swiftsend_nodejs_heap_used_bytes`

### Logging Standards:
- All log lines are emitted as single-line structured JSON.
- Every HTTP request and WebSocket handshake is assigned a unique `x-request-id`.
- Automatic redaction of sensitive credentials (`password`, `token`, `deliveryOtp`, `authorization`, `apiKey`).

---

## 6. Backup & Disaster Recovery (DR)

### Backup Script (`scripts/backup-db.sh`):
- Executes `pg_dump` with custom gzip compression (`gzip -9`).
- Generates a cryptographic SHA-256 hash for tamper detection.
- Encrypts and syncs backups to AWS S3 / Cloudflare R2 bucket with KMS encryption.
- Automatically purges backups older than 30 days.

### Recovery Time Objective (RTO) & Recovery Point Objective (RPO):
- **RTO (Recovery Time Objective)**: < 15 minutes to spin up new container and restore schema.
- **RPO (Recovery Point Objective)**: < 1 hour via automated incremental WAL archives.

---

## 7. Security Hardening Checklist

- [x] **Strict Transport Security (HSTS)**: `max-age=63072000; includeSubDomains; preload`
- [x] **Frame Protection**: `X-Frame-Options: DENY` (prevents clickjacking)
- [x] **MIME Sniffing Prevention**: `X-Content-Type-Options: nosniff`
- [x] **CORS Whitelisting**: Strict origin check restricted to authorized merchant domains.
- [x] **Cryptographic Hashing**: User authentication passwords hashed with high-cost Scrypt / Argon2 algorithms.
- [x] **Dropoff OTP Fraud Protection**: 4-digit numeric OTP required to release funds from escrow to courier balance; failed attempts locked after 3 invalid inputs.
- [x] **Non-Root Execution**: Docker container drops root privileges before starting Node.js.
