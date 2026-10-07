# Real-Time Delivery Tracking System Architecture
**Stack:** Socket.io v4 · Redis 7 (GEO + Pub/Sub + Presence) · PostgreSQL 16 (PostGIS) · React 19

---

## 1. High-Level System Topology

```
                         ┌────────────────────────────────────────────────────────┐
                         │              SwiftSend Client Applications             │
                         │   (Merchant Web App / Customer Tracking / Mobile PWA)  │
                         └─────────────────▲────────────────────▲─────────────────┘
                                           │ WebSocket          │ WebSocket
                                           │ (Socket.io)        │ (Socket.io)
                                           ▼                    ▼
                                 ┌─────────────────────────────────┐
                                 │   Node.js Socket.io Server Cluster│
                                 │   (Express + Socket.io Server) │
                                 └─────────────────┬───────────────┘
                                                   │
                  ┌────────────────────────────────┴────────────────────────────────┐
                  ▼                                                                 ▼
      ┌───────────────────────┐                                         ┌───────────────────────┐
      │     Redis 7 Cluster   │                                         │ PostgreSQL Database   │
      │  (Low-Latency Ephemeral)│                                       │ (Authoritative Store) │
      ├───────────────────────┤                                         ├───────────────────────┤
      │ • GEOADD Geospatial   │                                         │ • `deliveries` table  │
      │ • Pub/Sub Multi-node  │                                         │ • `riders` roster     │
      │ • Presence Heartbeats │                                         │ • `location_audit`    │
      │ • Delivery State Hash │                                         │   (append-only log)   │
      └───────────────────────┘                                         └───────────────────────┘
```

---

## 2. Redis Data Structures & Strategy

| Key Pattern | Data Structure | TTL | Purpose |
|---|---|---|---|
| `lagos:riders:geo` | **Sorted Set (GEO)** | Persistent | Geospatial index (`GEOADD`) for rider proximity queries (`GEORADIUS`). |
| `rider:presence:<riderId>` | **String (Sentinel)** | 15s | Rider heartbeat dead-man switch. If expired, rider is marked OFFLINE. |
| `rider:telemetry:<riderId>` | **Hash (HSET)** | 24h | Latest GPS coordinates, heading, speed (km/h), battery %, and timestamp. |
| `delivery:state:<deliveryId>` | **Hash (HSET)** | 7d | Ephemeral active delivery snapshot (Rider ID, current ETA, status, waypoint). |
| `delivery:breadcrumbs:<deliveryId>`| **List (LPUSH + LTRIM)**| 48h | Last 100 GPS breadcrumbs for instant reconnect map polyline rendering. |
| `channel:delivery:<deliveryId>` | **Pub/Sub Channel** | N/A | Broadcasts location & ETA packets across clustered Socket.io nodes. |
| `channel:fleet:dispatch` | **Pub/Sub Channel** | N/A | Operations tower broadcasts for rider status changes & offline alerts. |

---

## 3. Event Protocol Specification

### Client $\to$ Server Events
- `delivery:subscribe`: Client joins room `delivery:${deliveryId}`.
- `delivery:unsubscribe`: Client leaves room.
- `rider:heartbeat`: Couriers pulse every 5–10s with battery, network quality & GPS status.
- `rider:location:update`: High-frequency GPS packet (`lat`, `lng`, `speedKmh`, `heading`, `accuracyMeters`).
- `delivery:status:update`: Triggered upon pickup, arrival, OTP verification, or exception.
- `delivery:reconnect:sync`: Disconnected client reconnects and provides `lastSeq` or timestamp to fetch missed states.

### Server $\to$ Client Broadcasts
- `delivery:location`: Emitted to `delivery:${deliveryId}` room with throttled coordinates (every 2s).
- `delivery:eta`: Emitted when distance-to-dropoff recalculates transit time (>60s delta).
- `delivery:status`: Emitted on state transitions (`HEADING_TO_PICKUP` $\to$ `PACKAGE_PICKED_UP` $\to$ `IN_TRANSIT` $\to$ `DELIVERED`).
- `rider:status`: Emitted when rider transitions (`AVAILABLE_ONLINE`, `ON_DELIVERY`, `OFFLINE`).
- `rider:offline`: Emitted if rider misses 2 consecutive heartbeats (>30s) while on active delivery.
- `delivery:reconnect:ack`: Reconnection response with full current state & breadcrumb replay.

---

## 4. Offline Detection Strategy (Dead-Man Switch)

1. Courier mobile app / tracker sends `rider:heartbeat` packet every 8 seconds.
2. Server writes `SETEX rider:presence:<riderId> 15 "ONLINE"`.
3. Background **Reaper Worker** checks active deliveries every 10 seconds:
   - For every in-transit delivery, verifies `EXISTS rider:presence:<riderId>`.
   - If key does not exist or TTL expired:
     - Courier status set to `OFFLINE_WARNING`.
     - Alert broadcast to merchant/customer: `rider:offline` (`"Courier signal lost in Third Mainland Bridge corridor"`).
     - If no signal restored within 120s, dispatches urgent SMS alert and flags admin console.

---

## 5. Reconnection & Idempotency Strategy

- Every broadcast packet carries a monotonic sequence number `seq: number`.
- On mobile network switch (e.g. 4G to 3G or Lagos tunnel drop), Socket.io automatically attempts exponential backoff.
- On `connect` event, client sends `delivery:reconnect:sync` with `lastReceivedSeq`.
- Server fetches missed breadcrumbs from Redis list `delivery:breadcrumbs:<deliveryId>` and returns them in a single fast replay burst.
