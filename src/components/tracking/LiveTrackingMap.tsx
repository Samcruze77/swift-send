import React, { useState, useEffect } from 'react';
import { DeliveryRequestItem, RiderProfileItem } from '../../types/delivery';
import { LAGOS_ZONES, LAGOS_BRIDGES } from '../../constants/lagosZones';
import { formatNgn } from '../../services/pricingEngine';
import { Navigation, Bike, BatteryCharging, Gauge, Compass, MapPin, CheckCircle, ShieldAlert } from 'lucide-react';

interface LiveTrackingMapProps {
  deliveries: DeliveryRequestItem[];
  riders: RiderProfileItem[];
  selectedDeliveryId?: string;
  onSelectDelivery: (id: string) => void;
  onOpenVerifyModal?: (delivery: DeliveryRequestItem) => void;
}

export const LiveTrackingMap: React.FC<LiveTrackingMapProps> = ({
  deliveries,
  riders,
  selectedDeliveryId,
  onSelectDelivery,
  onOpenVerifyModal,
}) => {
  const [filterRegion, setFilterRegion] = useState<'ALL' | 'ISLAND' | 'MAINLAND'>('ALL');
  const [isSimulating, setIsSimulating] = useState<boolean>(true);
  const [simulatedProgress, setSimulatedProgress] = useState<number>(0.55); // 0 to 1 along route

  const activeDeliveries = deliveries.filter(
    (d) => d.status !== 'DELIVERED' && d.status !== 'CANCELLED'
  );
  const currentDelivery =
    activeDeliveries.find((d) => d.id === selectedDeliveryId) ||
    activeDeliveries[0] ||
    deliveries[0];

  // Map viewport boundary in GPS coordinates for Lagos:
  // Lat: 6.410 to 6.640, Lng: 3.310 to 3.590
  const minLat = 6.410;
  const maxLat = 6.635;
  const minLng = 3.320;
  const maxLng = 3.585;

  const projectToSvg = (lat: number, lng: number) => {
    // Normalise to SVG viewBox 0 0 900 600
    const x = ((lng - minLng) / (maxLng - minLng)) * 900;
    // Latitude is inverted in SVG y-axis
    const y = ((maxLat - lat) / (maxLat - minLat)) * 600;
    return { x: Math.max(20, Math.min(880, x)), y: Math.max(20, Math.min(580, y)) };
  };

  // Live GPS simulation loop
  useEffect(() => {
    if (!isSimulating || !currentDelivery) return;
    const interval = setInterval(() => {
      setSimulatedProgress((prev) => {
        const next = prev + 0.015;
        return next > 0.95 ? 0.2 : next;
      });
    }, 1200);
    return () => clearInterval(interval);
  }, [isSimulating, currentDelivery]);

  // Compute animated rider position between pickup and dropoff
  const pickupCoords = currentDelivery
    ? projectToSvg(currentDelivery.pickupLat, currentDelivery.pickupLng)
    : { x: 300, y: 300 };
  const dropoffCoords = currentDelivery
    ? projectToSvg(currentDelivery.dropoffLat, currentDelivery.dropoffLng)
    : { x: 500, y: 450 };

  const currentRiderSvgPos = {
    x: pickupCoords.x + (dropoffCoords.x - pickupCoords.x) * simulatedProgress,
    y: pickupCoords.y + (dropoffCoords.y - pickupCoords.y) * simulatedProgress,
  };

  const filteredZones = LAGOS_ZONES.filter((zone) => {
    if (filterRegion === 'ALL') return true;
    return zone.region === filterRegion;
  });

  return (
    <div className="flex flex-col rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden">
      {/* Map Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 p-4 bg-slate-900/80">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-400">
            <Navigation className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-white">Lagos Real-Time Fleet Telemetry</h2>
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <span>{riders.filter((r) => r.status === 'ON_DELIVERY').length} Riders in Transit</span>
              <span aria-hidden="true">·</span>
              <span>{riders.filter((r) => r.status === 'AVAILABLE_ONLINE').length} Available</span>
              <span aria-hidden="true">·</span>
              <span>Lagos Lagoon Corridor</span>
            </div>
          </div>
        </div>

        {/* Region Filter Segmented Control */}
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950 p-1 text-xs">
            <button
              onClick={() => setFilterRegion('ALL')}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                filterRegion === 'ALL'
                  ? 'bg-slate-800 text-white shadow-sm'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              All Lagos
            </button>
            <button
              onClick={() => setFilterRegion('ISLAND')}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                filterRegion === 'ISLAND'
                  ? 'bg-slate-800 text-emerald-400 shadow-sm'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Island Zones
            </button>
            <button
              onClick={() => setFilterRegion('MAINLAND')}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                filterRegion === 'MAINLAND'
                  ? 'bg-slate-800 text-emerald-400 shadow-sm'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Mainland Zones
            </button>
          </div>

          <button
            onClick={() => setIsSimulating(!isSimulating)}
            className={`rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium transition-colors ${
              isSimulating ? 'bg-emerald-500/10 text-emerald-400' : 'bg-slate-800 text-slate-400'
            }`}
          >
            {isSimulating ? 'GPS Live (Streaming)' : 'GPS Paused'}
          </button>
        </div>
      </div>

      {/* Main Map Canvas Area */}
      <div className="relative w-full aspect-[16/10] sm:aspect-[16/9] bg-slate-950 overflow-hidden select-none">
        <svg
          viewBox="0 0 900 600"
          className="w-full h-full"
          preserveAspectRatio="xMidYMid meet"
        >
          <defs>
            {/* Water and land gradients */}
            <linearGradient id="lagoonGradient" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#09182b" />
              <stop offset="100%" stopColor="#0d2442" />
            </linearGradient>

            <linearGradient id="routeGradient" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#10b981" />
              <stop offset="100%" stopColor="#38bdf8" />
            </linearGradient>

            {/* Glowing filter */}
            <filter id="glow" x="-20%" y="-20%" width="140%" height="140%">
              <feGaussianBlur stdDeviation="3" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* Background Grid Lines (Geographic Coordinates Grid) */}
          <g stroke="#1e293b" strokeWidth="0.5" strokeDasharray="3,3">
            {[100, 200, 300, 400, 500].map((y) => (
              <line key={y} x1="0" y1={y} x2="900" y2={y} />
            ))}
            {[150, 300, 450, 600, 750].map((x) => (
              <line key={x} x1={x} y1="0" x2={x} y2="600" />
            ))}
          </g>

          {/* Lagos Lagoon & Bight of Benin Water Boundaries */}
          {/* Atlantic Ocean (South) */}
          <path
            d="M 0,540 Q 300,560 600,530 T 900,550 L 900,600 L 0,600 Z"
            fill="url(#lagoonGradient)"
            opacity="0.8"
          />
          {/* Lagos Lagoon (Central body separating Mainland from Island) */}
          <path
            d="M 220,380 C 270,330 350,320 480,350 C 560,370 650,330 750,360 C 850,390 900,420 900,470 L 650,490 C 550,510 420,490 320,480 C 250,470 200,420 220,380 Z"
            fill="url(#lagoonGradient)"
            opacity="0.9"
            stroke="#1e3a5f"
            strokeWidth="1"
          />

          {/* Major Lagos Bridges (Mainland to Island transit arteries) */}
          {/* Third Mainland Bridge (From Ebute Metta/Yaba across Lagoon to Lagos Island/Obalende) */}
          <path
            d="M 320,380 Q 420,390 480,480"
            fill="none"
            stroke="#f59e0b"
            strokeWidth="3.5"
            strokeDasharray="4,2"
            opacity="0.85"
          />
          <text x="390" y="420" fill="#f59e0b" fontSize="10" fontWeight="600" opacity="0.9">
            Third Mainland Bridge
          </text>

          {/* Lekki-Ikoyi Link Bridge (Cable Stayed Bridge) */}
          <path
            d="M 520,485 L 590,495"
            fill="none"
            stroke="#38bdf8"
            strokeWidth="3"
            opacity="0.85"
          />
          <text x="515" y="480" fill="#38bdf8" fontSize="9" fontWeight="500">
            Lekki-Ikoyi Link Toll
          </text>

          {/* Eko Bridge (Surulere / Costain to Lagos Island) */}
          <path
            d="M 280,420 L 350,490"
            fill="none"
            stroke="#94a3b8"
            strokeWidth="2.5"
            strokeDasharray="3,2"
            opacity="0.7"
          />

          {/* Zone Land Nodes */}
          {filteredZones.map((zone) => {
            const { x, y } = projectToSvg(zone.lat, zone.lng);
            const isPickup = currentDelivery && currentDelivery.pickupZone.includes(zone.name.split(' ')[0]);
            const isDropoff = currentDelivery && currentDelivery.dropoffZone.includes(zone.name.split(' ')[0]);

            return (
              <g key={zone.id} className="transition-transform duration-200">
                <circle
                  cx={x}
                  cy={y}
                  r={isPickup || isDropoff ? 7 : 4}
                  fill={isPickup ? '#10b981' : isDropoff ? '#38bdf8' : '#475569'}
                  stroke={isPickup || isDropoff ? '#ffffff' : '#1e293b'}
                  strokeWidth="1.5"
                  opacity={isPickup || isDropoff ? 1 : 0.6}
                />
                <text
                  x={x + 9}
                  y={y + 4}
                  fill={isPickup ? '#10b981' : isDropoff ? '#38bdf8' : '#94a3b8'}
                  fontSize={isPickup || isDropoff ? 11 : 9.5}
                  fontWeight={isPickup || isDropoff ? '700' : '500'}
                  className="select-none pointer-events-none"
                >
                  {zone.name.split(' ')[0]}
                </text>
              </g>
            );
          })}

          {/* Active Delivery Dispatch Polyline Route */}
          {currentDelivery && (
            <g>
              {/* Completed route section */}
              <line
                x1={pickupCoords.x}
                y1={pickupCoords.y}
                x2={currentRiderSvgPos.x}
                y2={currentRiderSvgPos.y}
                stroke="#10b981"
                strokeWidth="3.5"
                strokeLinecap="round"
                opacity="0.9"
              />
              {/* Remaining route section */}
              <line
                x1={currentRiderSvgPos.x}
                y1={currentRiderSvgPos.y}
                x2={dropoffCoords.x}
                y2={dropoffCoords.y}
                stroke="#64748b"
                strokeWidth="2.5"
                strokeDasharray="6,4"
                strokeLinecap="round"
                opacity="0.75"
              />

              {/* Pickup Marker */}
              <g transform={`translate(${pickupCoords.x}, ${pickupCoords.y})`}>
                <circle r="12" fill="#10b981" fillOpacity="0.2" className="animate-ping" />
                <circle r="7" fill="#10b981" stroke="#ffffff" strokeWidth="2" />
                <text x="12" y="-6" fill="#10b981" fontSize="10" fontWeight="bold">
                  Pickup: {currentDelivery.pickupZone}
                </text>
              </g>

              {/* Dropoff Marker */}
              <g transform={`translate(${dropoffCoords.x}, ${dropoffCoords.y})`}>
                <circle r="10" fill="#38bdf8" fillOpacity="0.2" />
                <circle r="7" fill="#38bdf8" stroke="#ffffff" strokeWidth="2" />
                <text x="12" y="16" fill="#38bdf8" fontSize="10" fontWeight="bold">
                  Dropoff: {currentDelivery.dropoffZone}
                </text>
              </g>

              {/* Animated Live Dispatch Rider Icon & Radar */}
              <g
                transform={`translate(${currentRiderSvgPos.x}, ${currentRiderSvgPos.y})`}
                filter="url(#glow)"
              >
                {/* Outer sonar wave */}
                <circle r="22" fill="#10b981" fillOpacity="0.15" />
                <circle r="14" fill="#0f172a" stroke="#10b981" strokeWidth="2" />
                {/* Rider Motorcycle indicator */}
                <circle r="4" fill="#34d399" />
                {/* Tag pill */}
                <rect
                  x="-45"
                  y="-34"
                  width="90"
                  height="18"
                  rx="4"
                  fill="#090d16"
                  stroke="#10b981"
                  strokeWidth="1"
                />
                <text
                  x="0"
                  y="-22"
                  textAnchor="middle"
                  fill="#ffffff"
                  fontSize="9"
                  fontFamily="monospace"
                  fontWeight="600"
                >
                  {currentDelivery.riderPlate || 'KJA-492-XA'}
                </text>
              </g>
            </g>
          )}

          {/* Idle/Available Riders around Lagos */}
          {riders
            .filter((r) => r.status === 'AVAILABLE_ONLINE')
            .map((rider) => {
              const pos = projectToSvg(rider.lat, rider.lng);
              return (
                <g key={rider.id} transform={`translate(${pos.x}, ${pos.y})`}>
                  <circle r="5" fill="#3b82f6" fillOpacity="0.3" />
                  <circle r="3.5" fill="#38bdf8" stroke="#0f172a" strokeWidth="1" />
                </g>
              );
            })}
        </svg>

        {/* Live Floating Telemetry HUD (Overlaid on Bottom Left) */}
        {currentDelivery && (
          <div className="absolute bottom-4 left-4 right-4 sm:right-auto sm:max-w-md rounded-xl border border-slate-800 bg-slate-950/95 backdrop-blur-md p-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-3">
                {currentDelivery.riderAvatar ? (
                  <img
                    src={currentDelivery.riderAvatar}
                    alt={currentDelivery.riderName || 'Rider'}
                    className="h-10 w-10 rounded-lg object-cover border border-slate-700"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-400">
                    <Bike className="h-5 w-5" />
                  </div>
                )}
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-white">
                      {currentDelivery.riderName || 'Assigning Rider...'}
                    </span>
                    {currentDelivery.riderPlate && (
                      <span className="font-mono text-xs text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded">
                        {currentDelivery.riderPlate}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <span>{currentDelivery.trackingNumber}</span>
                    <span aria-hidden="true">·</span>
                    <span className="text-emerald-400 font-medium">{currentDelivery.status.replace(/_/g, ' ')}</span>
                  </div>
                </div>
              </div>

              {currentDelivery.status !== 'DELIVERED' && onOpenVerifyModal && (
                <button
                  onClick={() => onOpenVerifyModal(currentDelivery)}
                  className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 transition-colors whitespace-nowrap"
                >
                  Verify OTP
                </button>
              )}
            </div>

            {/* Telemetry Metrics Row */}
            <div className="mt-3 grid grid-cols-4 gap-2 text-center">
              <div className="rounded-lg bg-slate-900/60 p-2">
                <div className="flex items-center justify-center gap-1 text-[11px] text-slate-400">
                  <Gauge className="h-3 w-3" />
                  <span>Speed</span>
                </div>
                <div className="font-mono text-xs font-bold text-white tabular-nums mt-0.5">
                  {Math.round(28 + Math.sin(simulatedProgress * 10) * 12)} km/h
                </div>
              </div>

              <div className="rounded-lg bg-slate-900/60 p-2">
                <div className="flex items-center justify-center gap-1 text-[11px] text-slate-400">
                  <BatteryCharging className="h-3 w-3 text-emerald-400" />
                  <span>Battery</span>
                </div>
                <div className="font-mono text-xs font-bold text-emerald-400 tabular-nums mt-0.5">
                  88%
                </div>
              </div>

              <div className="rounded-lg bg-slate-900/60 p-2">
                <div className="flex items-center justify-center gap-1 text-[11px] text-slate-400">
                  <Navigation className="h-3 w-3 text-sky-400" />
                  <span>Dist Rem</span>
                </div>
                <div className="font-mono text-xs font-bold text-sky-400 tabular-nums mt-0.5">
                  {Math.max(0.4, Math.round(currentDelivery.pricing.distanceKm * (1 - simulatedProgress) * 10) / 10)} km
                </div>
              </div>

              <div className="rounded-lg bg-slate-900/60 p-2">
                <div className="flex items-center justify-center gap-1 text-[11px] text-slate-400">
                  <MapPin className="h-3 w-3 text-amber-400" />
                  <span>ETA</span>
                </div>
                <div className="font-mono text-xs font-bold text-amber-400 tabular-nums mt-0.5">
                  ~{Math.max(3, Math.round(currentDelivery.pricing.estimatedMinutes * (1 - simulatedProgress)))} mins
                </div>
              </div>
            </div>

            {/* Recipient & Secure OTP Info */}
            <div className="mt-3 flex items-center justify-between text-xs text-slate-400 pt-2 border-t border-slate-850">
              <span className="truncate">
                Recipient: <strong className="text-slate-200">{currentDelivery.dropoffReceiverName}</strong> ({currentDelivery.dropoffZone})
              </span>
              <div className="flex items-center gap-1 font-mono text-emerald-400 shrink-0">
                <span>PIN:</span>
                <span className="font-bold tracking-widest bg-slate-900 px-1.5 py-0.5 rounded border border-slate-800">
                  {currentDelivery.deliveryOtp}
                </span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Active Orders Horizontal Selector Ribbon */}
      {activeDeliveries.length > 1 && (
        <div className="flex items-center gap-3 border-t border-slate-800 p-3 bg-slate-900/50 overflow-x-auto text-xs">
          <span className="text-slate-400 font-medium shrink-0">Tracking active orders:</span>
          {activeDeliveries.map((delivery) => (
            <button
              key={delivery.id}
              onClick={() => onSelectDelivery(delivery.id)}
              className={`flex items-center gap-2 rounded-lg px-3 py-1.5 transition-colors shrink-0 ${
                delivery.id === currentDelivery?.id
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                  : 'bg-slate-800/80 text-slate-300 hover:bg-slate-800'
              }`}
            >
              <span className="font-mono font-medium">{delivery.trackingNumber}</span>
              <span aria-hidden="true">·</span>
              <span className="text-slate-400">{delivery.dropoffZone}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
