// Live delivery map: Leaflet + OpenStreetMap tiles inside a WebView (no API key).
// The page is loaded once; every new position is pushed in with injectJavaScript, so the rider marker glides along
// instead of the whole map reloading every poll.
//
// Tiles: OpenStreetMap's public tile server is fine for development and light use, but its usage policy forbids heavy
// production traffic. For production, point TILE_URL at a paid/hosted provider (MapTiler, Stadia, Thunderforest, or
// self-hosted tiles) and update the attribution. That is the only change needed.
import React, { useEffect, useRef } from 'react';
import { Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { colors } from './ui';

export const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTRIBUTION = '&copy; OpenStreetMap contributors';
const LEAFLET = 'https://unpkg.com/leaflet@1.9.4/dist';

export interface MapPoint { lat: number; lng: number }
export interface LiveMapProps {
  pickup?: MapPoint | null;
  dropoff?: MapPoint | null;
  rider?: (MapPoint & { heading?: number | null }) | null;
  /** The rider's recorded trail, oldest first. */
  path?: MapPoint[];
  height?: number;
}

const html = `<!doctype html><html><head>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<link rel="stylesheet" href="${LEAFLET}/leaflet.css"/>
<script src="${LEAFLET}/leaflet.js"></script>
<style>
html,body,#map{margin:0;padding:0;height:100%;width:100%;background:#0f172a}
.pin{width:16px;height:16px;border-radius:50%;border:3px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.5)}
.rider{width:34px;height:34px;display:flex;align-items:center;justify-content:center}
.rider svg{filter:drop-shadow(0 1px 3px rgba(0,0,0,.6))}
.leaflet-control-attribution{font-size:9px}
</style></head><body><div id="map"></div><script>
(function(){
  var post=function(m){ if(window.ReactNativeWebView) window.ReactNativeWebView.postMessage(m); };
  if(!window.L){ post('noleaflet'); return; }
  var map=L.map('map',{zoomControl:false,attributionControl:true}).setView([6.5244,3.3792],12);
  L.tileLayer('${TILE_URL}',{maxZoom:19,attribution:'${ATTRIBUTION}'}).addTo(map);
  var pinIcon=function(c){return L.divIcon({className:'',html:'<div class="pin" style="background:'+c+'"></div>',iconSize:[22,22],iconAnchor:[11,11]});};
  var riderIcon=function(h){return L.divIcon({className:'',iconSize:[34,34],iconAnchor:[17,17],
    html:'<div class="rider" style="transform:rotate('+(h||0)+'deg)"><svg width="30" height="30" viewBox="0 0 30 30"><circle cx="15" cy="15" r="13" fill="#10b981" stroke="#fff" stroke-width="3"/><path d="M15 6 L21 19 L15 16 L9 19 Z" fill="#fff"/></svg></div>'});};
  var pickup=null, dropoff=null, rider=null, trail=L.polyline([],{color:'#10b981',weight:4,opacity:.85}).addTo(map);
  var plan=L.polyline([],{color:'#94a3b8',weight:2,dashArray:'6 6',opacity:.8}).addTo(map);
  var fitted=false, touched=false;
  map.on('dragstart',function(){ touched=true; }); // once the user pans, stop auto-following the rider
  function place(m,p,icon){ if(!p) { if(m) map.removeLayer(m); return null; } if(!m) return L.marker([p.lat,p.lng],{icon:icon}).addTo(map); m.setLatLng([p.lat,p.lng]); if(icon) m.setIcon(icon); return m; }
  window.ssUpdate=function(s){
    pickup=place(pickup,s.pickup,pinIcon('#38bdf8'));
    dropoff=place(dropoff,s.dropoff,pinIcon('#f43f5e'));
    rider=place(rider,s.rider,s.rider?riderIcon(s.rider.heading):null);
    if(rider) rider.setZIndexOffset(1000);
    trail.setLatLngs((s.path||[]).map(function(p){return [p.lat,p.lng];}));
    // dashed "planned" line: rider (or pickup) to the drop-off
    var from=s.rider||s.pickup; plan.setLatLngs(from&&s.dropoff?[[from.lat,from.lng],[s.dropoff.lat,s.dropoff.lng]]:[]);
    var pts=[s.pickup,s.dropoff,s.rider].filter(Boolean).map(function(p){return [p.lat,p.lng];});
    if(!pts.length) return;
    if(!fitted){ fitted=true; if(pts.length===1) map.setView(pts[0],15); else map.fitBounds(pts,{padding:[36,36],maxZoom:16}); }
    else if(rider && !touched && !map.getBounds().pad(-0.1).contains(rider.getLatLng())) map.panTo(rider.getLatLng());
  };
  window.ssRecenter=function(){ touched=false; fitted=false; };
  post('ready');
})();
</script></body></html>`;

export function LiveMap({ pickup, dropoff, rider, path, height = 260 }: LiveMapProps) {
  const ref = useRef<WebView>(null);
  const ready = useRef(false);
  const state = JSON.stringify({ pickup: pickup ?? null, dropoff: dropoff ?? null, rider: rider ?? null, path: path ?? [] });
  const latest = useRef(state);
  latest.current = state;

  const push = () => { if (ready.current) ref.current?.injectJavaScript(`window.ssUpdate && window.ssUpdate(${latest.current}); true;`); };
  useEffect(push, [state]);

  return (
    <View style={{ height, borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card }}>
      <WebView
        ref={ref}
        source={{ html, baseUrl: 'https://localhost/' }}
        originWhitelist={['*']}
        javaScriptEnabled
        scrollEnabled={false}
        nestedScrollEnabled
        setSupportMultipleWindows={false}
        style={{ backgroundColor: colors.card }}
        onMessage={(e) => { if (e.nativeEvent.data === 'ready') { ready.current = true; push(); } }}
      />
    </View>
  );
}

// ------------------------------------------------------------------------------------------------
// DHL-style status timeline.

export interface TimelineStep { label: string; at: string | null; done: boolean; current: boolean }

const FLOW: Array<{ label: string; reaches: string[] }> = [
  { label: 'Booked and paid', reaches: ['PAID', 'SEARCHING_FOR_RIDER'] },
  { label: 'Rider assigned', reaches: ['RIDER_ASSIGNED', 'RIDER_ACCEPTED'] },
  { label: 'Rider at pickup', reaches: ['ARRIVED_AT_PICKUP'] },
  { label: 'Package picked up', reaches: ['PICKED_UP'] },
  { label: 'On the way', reaches: ['IN_TRANSIT'] },
  { label: 'Rider has arrived', reaches: ['ARRIVED_AT_DESTINATION'] },
  { label: 'Delivered', reaches: ['DELIVERED'] },
];

/** Builds the fixed step list from the raw status history (`{status, at}` in time order). */
export function timelineFromHistory(history: Array<{ status: string; at: string }>, current?: string): TimelineStep[] {
  const seen = new Map<string, string>();
  for (const h of history) if (!seen.has(h.status)) seen.set(h.status, h.at);
  if (current && !seen.has(current)) seen.set(current, '');
  const reached = FLOW.map((f) => f.reaches.some((r) => seen.has(r)));
  const last = reached.lastIndexOf(true);
  const steps = FLOW.map((f, i) => ({ label: f.label, at: f.reaches.map((r) => seen.get(r)).find(Boolean) || null, done: i <= last, current: i === last }));
  // A cancelled / failed / returned delivery ends the flow there.
  const end = ['CANCELLED', 'FAILED', 'RETURN_REQUIRED', 'RETURNED', 'DISPUTED'].find((s) => seen.has(s));
  if (end) {
    const label = { CANCELLED: 'Cancelled', FAILED: 'Delivery failed', RETURN_REQUIRED: 'Returning to sender', RETURNED: 'Returned to sender', DISPUTED: 'Under review' }[end]!;
    return [...steps.slice(0, last + 1).map((s) => ({ ...s, current: false })), { label, at: seen.get(end) || null, done: true, current: true }];
  }
  return steps;
}

const stamp = (at: string | null) => {
  if (!at) return '';
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? at : d.toLocaleString('en-NG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

export function Timeline({ steps }: { steps: TimelineStep[] }) {
  return (
    <View>
      {steps.map((st, i) => {
        const last = i === steps.length - 1;
        const dot = st.current ? colors.emerald : st.done ? '#065f46' : colors.border;
        return (
          <View key={i} style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ alignItems: 'center', width: 18 }}>
              <View style={{ width: st.current ? 16 : 12, height: st.current ? 16 : 12, borderRadius: 8, marginTop: 2, backgroundColor: dot, borderWidth: st.current ? 3 : 0, borderColor: '#064e3b' }} />
              {!last ? <View style={{ flex: 1, width: 2, minHeight: 22, backgroundColor: steps[i + 1].done ? '#065f46' : colors.border }} /> : null}
            </View>
            <View style={{ flex: 1, paddingBottom: last ? 0 : 14 }}>
              <Text style={{ color: st.done ? colors.text : colors.faint, fontSize: 13, fontWeight: st.current ? '800' : '600' }}>{st.label}</Text>
              <Text style={{ color: colors.faint, fontSize: 11 }}>{st.done ? stamp(st.at) || 'Done' : 'Pending'}</Text>
            </View>
          </View>
        );
      })}
    </View>
  );
}
