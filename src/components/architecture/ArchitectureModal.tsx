import React, { useState } from 'react';
import { X, Server, Database, Zap, Shield, GitBranch, Cpu, Radio, Layers } from 'lucide-react';

interface ArchitectureModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const ArchitectureModal: React.FC<ArchitectureModalProps> = ({ isOpen, onClose }) => {
  const [activeSection, setActiveSection] = useState<'OVERVIEW' | 'PRISMA' | 'POSTGIS' | 'REDIS' | 'PAYMENTS' | 'SCALE'>('OVERVIEW');

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/85 backdrop-blur-md overflow-y-auto">
      <div className="relative w-full max-w-4xl rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl my-8 overflow-hidden">
        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-slate-800 p-6 bg-slate-950">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/10 text-amber-400">
              <Layers className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">
                SwiftSend Architecture & Scaling Blueprint
              </h2>
              <p className="text-xs text-slate-400">
                Lagos Logistics Enterprise System Design (1M+ Daily Deliveries Capacity)
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex border-b border-slate-800 bg-slate-950/50 px-6 gap-2 overflow-x-auto text-xs font-semibold">
          {[
            { id: 'OVERVIEW', label: 'System Overview' },
            { id: 'PRISMA', label: 'PostgreSQL Prisma Schema' },
            { id: 'POSTGIS', label: 'PostGIS & Geo Matching' },
            { id: 'REDIS', label: 'Redis & BullMQ Queue' },
            { id: 'PAYMENTS', label: 'Paystack/Flutterwave Webhooks' },
            { id: 'SCALE', label: 'High-Concurrency Scaling' },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveSection(tab.id as any)}
              className={`py-3 px-3 border-b-2 transition-colors whitespace-nowrap ${
                activeSection === tab.id
                  ? 'border-emerald-500 text-emerald-400'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Content Body */}
        <div className="p-6 text-xs text-slate-300 space-y-5 max-h-[70vh] overflow-y-auto">
          {activeSection === 'OVERVIEW' && (
            <div className="space-y-4">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Server className="h-4 w-4 text-emerald-400" />
                Clean Enterprise Tiered Architecture
              </h3>
              <p className="text-slate-300 leading-relaxed">
                SwiftSend is structured around the <strong>Clean Hexagonal Architecture</strong> to isolate core business rules (dispatch logic, distance-based pricing, and escrow verification) from infrastructure providers (Paystack, Flutterwave, Google Maps, PostGIS, Socket.io).
              </p>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 space-y-2">
                  <div className="font-bold text-emerald-400 flex items-center gap-1.5">
                    <Zap className="h-4 w-4" />
                    <span>Presentation Tier</span>
                  </div>
                  <p className="text-slate-400 text-[11px]">
                    Next.js / React with mobile-first responsiveness, real-time SVG logistics canvas, unboxed metadata typography, and WebSocket streaming.
                  </p>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 space-y-2">
                  <div className="font-bold text-sky-400 flex items-center gap-1.5">
                    <Cpu className="h-4 w-4" />
                    <span>Domain & Services Tier</span>
                  </div>
                  <p className="text-slate-400 text-[11px]">
                    Pricing engine (distance + weight + bridge tolls), dispatch state machine (Assignment -&gt; In Transit -&gt; OTP verification), and escrow ledger.
                  </p>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 space-y-2">
                  <div className="font-bold text-amber-400 flex items-center gap-1.5">
                    <Database className="h-4 w-4" />
                    <span>Data & Persistence Tier</span>
                  </div>
                  <p className="text-slate-400 text-[11px]">
                    PostgreSQL with Prisma ORM and PostGIS spatial extensions, paired with Redis Cluster for distributed locking and sub-10ms driver geolocation lookups.
                  </p>
                </div>
              </div>
            </div>
          )}

          {activeSection === 'PRISMA' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div>
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Database className="h-4 w-4 text-emerald-400" />
                    Production PostgreSQL Prisma ORM Schema
                  </h3>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Includes all 11 core entities, enums, composite indexes, soft deletes, and audit tracking fields.
                  </p>
                </div>
                <span className="font-mono text-xs text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">
                  prisma/schema.prisma
                </span>
              </div>

              {/* Entity Index Overview */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {[
                  { name: 'Users', count: 'Core Auth & Identity' },
                  { name: 'Businesses', count: 'CAC & Verified Merchants' },
                  { name: 'Riders', count: 'LASRAA & Telemetry' },
                  { name: 'Deliveries', count: 'Shipments & Distance Fare' },
                  { name: 'Transactions', count: 'Escrow Ledger & NGN' },
                  { name: 'Wallets', count: 'Optimistic Concurrency' },
                  { name: 'Tracking & Pings', count: 'PostGIS GPS Logs' },
                  { name: 'Admins & Audit', count: 'RBAC & Change History' },
                  { name: 'Reviews', count: '2-Way 5-Star Ratings' },
                  { name: 'Saved Addresses', count: 'Frequent Pickup Hubs' },
                  { name: 'Notifications', count: 'SMS / Push / In-App' },
                  { name: 'Disputes & Zones', count: 'Lagos Bridge Toll Rules' },
                ].map((item) => (
                  <div key={item.name} className="rounded-lg bg-slate-950 p-2.5 border border-slate-800">
                    <span className="font-bold text-slate-200 block text-xs">{item.name}</span>
                    <span className="text-[10px] text-slate-400">{item.count}</span>
                  </div>
                ))}
              </div>

              {/* Code Snippet Preview */}
              <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 font-mono text-[11px] text-slate-300 space-y-2 overflow-x-auto max-h-64">
                <div className="text-emerald-400">// Key Schema Patterns: Soft Deletes, Audit Fields, and Composite Indexes</div>
                <div>
                  <span className="text-purple-400">model</span> <span className="text-amber-300">Delivery</span> &#123;<br />
                  &nbsp;&nbsp;id &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;String &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;@id @default(uuid())<br />
                  &nbsp;&nbsp;trackingNumber &nbsp;&nbsp;&nbsp;&nbsp;String &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;@unique<br />
                  &nbsp;&nbsp;businessId &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;String<br />
                  &nbsp;&nbsp;riderId &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;String?<br />
                  &nbsp;&nbsp;status &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;DeliveryStatus &nbsp;&nbsp;@default(PENDING_ASSIGNMENT)<br />
                  &nbsp;&nbsp;paymentStatus &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;PaymentStatus &nbsp;&nbsp;&nbsp;@default(PENDING)<br />
                  &nbsp;&nbsp;deliveryOtp &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;String<br />
                  &nbsp;&nbsp;<span className="text-slate-500">// Timestamps</span><br />
                  &nbsp;&nbsp;createdAt &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;DateTime &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;@default(now())<br />
                  &nbsp;&nbsp;updatedAt &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;DateTime &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;@updatedAt<br />
                  &nbsp;&nbsp;<span className="text-slate-500">// Soft Delete &amp; Audit</span><br />
                  &nbsp;&nbsp;deletedAt &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;DateTime?<br />
                  &nbsp;&nbsp;isDeleted &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;Boolean &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;@default(false)<br />
                  &nbsp;&nbsp;createdBy &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;String?<br />
                  &nbsp;&nbsp;updatedBy &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;String?<br />
                  &nbsp;&nbsp;<span className="text-slate-500">// Composite Indexes for High-Throughput Queries</span><br />
                  &nbsp;&nbsp;@@index([businessId, createdAt])<br />
                  &nbsp;&nbsp;@@index([riderId, status])<br />
                  &nbsp;&nbsp;@@index([status])<br />
                  &nbsp;&nbsp;@@index([isDeleted])<br />
                  &#125;
                </div>
              </div>
            </div>
          )}

          {activeSection === 'POSTGIS' && (
            <div className="space-y-4">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Radio className="h-4 w-4 text-sky-400" />
                PostGIS & Sub-50ms Geospatial Dispatch
              </h3>
              <p className="text-slate-300 leading-relaxed">
                Lagos has unique geographical constraints: Mainland and Island are separated by the Lagos Lagoon, connected only via 3 bridges (Third Mainland Bridge, Eko Bridge, Carter Bridge). Straight-line Euclidean distance fails in Lagos because a rider 2km away across water would need to travel 20km over bridge traffic!
              </p>

              <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 font-mono text-[11px] text-slate-300 overflow-x-auto space-y-2">
                <div className="text-emerald-400">// PostGIS Spatial Query: Select nearest eligible couriers in same Lagos sector</div>
                <div className="text-slate-200">
                  SELECT r.id, r.plate_number, r.rating,<br />
                  &nbsp;&nbsp;ST_Distance(r.location, ST_SetSRID(ST_Point($pickup_lng, $pickup_lat), 4326)::geography) AS distance_meters<br />
                  FROM "RiderProfile" r<br />
                  WHERE r.status = 'AVAILABLE_ONLINE'<br />
                  &nbsp;&nbsp;AND r.is_verified = true<br />
                  &nbsp;&nbsp;AND r.current_region = $pickup_region -- Mainland vs Island partition<br />
                  &nbsp;&nbsp;AND ST_DWithin(r.location, ST_SetSRID(ST_Point($pickup_lng, $pickup_lat), 4326)::geography, 5000)<br />
                  ORDER BY distance_meters ASC<br />
                  LIMIT 5;
                </div>
              </div>

              <p className="text-slate-400 text-[11px]">
                By enforcing <code>current_region</code> affinity before calculating bridge crossings, we prevent inappropriate Mainland-to-Island dispatch latency.
              </p>
            </div>
          )}

          {activeSection === 'REDIS' && (
            <div className="space-y-4">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Zap className="h-4 w-4 text-amber-400" />
                Redis GeoSets & BullMQ Dispatch Queue
              </h3>
              <p className="text-slate-300 leading-relaxed">
                High-throughput mobile rider GPS telemetry (thousands of pings per second across Lagos) is written directly to in-memory Redis GeoSets before persisting sampled paths to PostgreSQL.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 space-y-2">
                  <div className="font-bold text-white">1. Redis Geo Spatial Registry</div>
                  <p className="text-slate-400 text-[11px]">
                    <code>GEOADD lagos:riders:available 3.4842 6.4474 rd_003</code>
                    <br />
                    Allows sub-millisecond radius search with <code>GEORADIUSBYMEMBER</code> for instant order dispatching.
                  </p>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 space-y-2">
                  <div className="font-bold text-white">2. BullMQ 30s Cascade Timeout</div>
                  <p className="text-slate-400 text-[11px]">
                    Dispatched orders trigger a 30-second delayed job in BullMQ. If the candidate rider fails to accept within 30s, the job automatically re-queues the delivery to the second closest courier.
                  </p>
                </div>
              </div>
            </div>
          )}

          {activeSection === 'PAYMENTS' && (
            <div className="space-y-4">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Shield className="h-4 w-4 text-emerald-400" />
                Paystack & Flutterwave Webhook Idempotency
              </h3>
              <p className="text-slate-300 leading-relaxed">
                Network drops and duplicate webhooks are common across mobile telcos in Nigeria. SwiftSend implements strict idempotency keys and cryptographic HMAC validation.
              </p>

              <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 font-mono text-[11px] text-slate-300 space-y-2">
                <div className="text-amber-400">// Paystack Webhook Verification in Express:</div>
                <div className="text-slate-300">
                  const hash = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY)<br />
                  &nbsp;&nbsp;.update(JSON.stringify(req.body))<br />
                  &nbsp;&nbsp;.digest('hex');<br />
                  if (hash !== req.headers['x-paystack-signature']) return res.status(401);
                </div>
                <div className="text-slate-400 pt-2 border-t border-slate-800 text-[10px]">
                  Double-spend prevention: All transactions use <code>reference</code> as a unique database constraint. If an event with the same reference is received, the database silently acknowledges without duplicate credits.
                </div>
              </div>
            </div>
          )}

          {activeSection === 'SCALE' && (
            <div className="space-y-4">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <GitBranch className="h-4 w-4 text-purple-400" />
                Horizontal Scale to 1M+ Daily Trips
              </h3>
              <div className="space-y-2">
                <div className="flex items-start gap-2">
                  <span className="font-mono text-emerald-400 font-bold">•</span>
                  <p className="text-slate-300">
                    <strong>Postgres Table Partitioning:</strong> The <code>DeliveryRequest</code> and <code>RiderLocationHistory</code> tables are partitioned monthly by range on <code>createdAt</code> to maintain index scan efficiency.
                  </p>
                </div>
                <div className="flex items-start gap-2">
                  <span className="font-mono text-emerald-400 font-bold">•</span>
                  <p className="text-slate-300">
                    <strong>Read Replicas & Connection Pooling:</strong> Prisma Client configured with PgBouncer connection pooling and separate read replicas for merchant dashboard analytics.
                  </p>
                </div>
                <div className="flex items-start gap-2">
                  <span className="font-mono text-emerald-400 font-bold">•</span>
                  <p className="text-slate-300">
                    <strong>WebSocket Connection Gateways:</strong> Socket.io instances grouped behind NGINX with Redis Adapter for horizontal pub/sub broadcasting to tracking rooms.
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="flex items-center justify-between border-t border-slate-800 p-4 bg-slate-950">
          <span className="text-[11px] text-slate-400">
            PostgreSQL · Prisma ORM · Redis Geo · BullMQ · Paystack · Flutterwave · PostGIS
          </span>
          <button
            onClick={onClose}
            className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 transition-colors"
          >
            Close Blueprint
          </button>
        </div>
      </div>
    </div>
  );
};
