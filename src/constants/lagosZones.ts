// Lagos Logistics Geographic Zones & Landmark Coordinates
import { LagosZone } from '../types/delivery';
export type { LagosZone };

export const LAGOS_ZONES: LagosZone[] = [
  // ISLAND REGIONS
  {
    id: 'lekki_1',
    name: 'Lekki Phase 1',
    region: 'ISLAND',
    lat: 6.4474,
    lng: 3.4842,
    popularLandmarks: ['Admiralty Way', 'Fola Osibo', 'The Palms Mall', 'Prince Ebeano Supermarket']
  },
  {
    id: 'victoria_island',
    name: 'Victoria Island (VI)',
    region: 'ISLAND',
    lat: 6.4281,
    lng: 3.4219,
    popularLandmarks: ['Ahmadu Bello Way', 'Adeola Odeku', 'Eko Hotel & Suites', 'Sanusi Fafunwa']
  },
  {
    id: 'ikoyi',
    name: 'Ikoyi',
    region: 'ISLAND',
    lat: 6.4549,
    lng: 3.4354,
    popularLandmarks: ['Bourdillon Road', 'Glover Road', 'Kingsway Road', 'Banana Island Gate']
  },
  {
    id: 'marina_cms',
    name: 'Marina / CMS / Lagos Island',
    region: 'ISLAND',
    lat: 6.4531,
    lng: 3.3958,
    popularLandmarks: ['Broad Street', 'Marina Waterfront', 'CMS Bus Stop', 'Balogun Market']
  },
  {
    id: 'ajah',
    name: 'Ajah / Sangotedo',
    region: 'ISLAND',
    lat: 6.4674,
    lng: 3.5672,
    popularLandmarks: ['Ajah Jubilee Bridge', 'Novare Lekki Mall', 'Abraham Adesanya', 'Ajiwe']
  },

  // MAINLAND REGIONS
  {
    id: 'ikeja',
    name: 'Ikeja (GRA / Alausa / Allen)',
    region: 'MAINLAND',
    lat: 6.5957,
    lng: 3.3486,
    popularLandmarks: ['Ikeja City Mall (ICM)', 'Allen Avenue', 'Isaac John Street GRA', 'Alausa Secretariat']
  },
  {
    id: 'yaba',
    name: 'Yaba (Tech Hub / Sabo)',
    region: 'MAINLAND',
    lat: 6.5165,
    lng: 3.3858,
    popularLandmarks: ['Commercial Avenue', 'Herbert Macaulay Way', 'UNILAG Gate', 'Tejuosho Market']
  },
  {
    id: 'surulere',
    name: 'Surulere (Bode Thomas / Stadium)',
    region: 'MAINLAND',
    lat: 6.4969,
    lng: 3.3578,
    popularLandmarks: ['Bode Thomas Street', 'National Stadium', 'Adeniran Ogunsanya', 'Ojuelegba']
  },
  {
    id: 'maryland',
    name: 'Maryland / Anthony',
    region: 'MAINLAND',
    lat: 6.5684,
    lng: 3.3688,
    popularLandmarks: ['Maryland Mall', 'Anthony Village', 'Ikorodu Road Axis', 'Mende']
  },
  {
    id: 'oshodi',
    name: 'Oshodi / Airport Road',
    region: 'MAINLAND',
    lat: 6.5367,
    lng: 3.3429,
    popularLandmarks: ['Oshodi Transport Interchange', 'Murtala Muhammed Airport (MMA2)', 'Mafoluku']
  },
  {
    id: 'magodo',
    name: 'Magodo / Shangisha',
    region: 'MAINLAND',
    lat: 6.6186,
    lng: 3.3842,
    popularLandmarks: ['Magodo Phase 2 Gate', 'CMD Road', 'Brooks Estate']
  }
];

// Key Lagos Bridges & Transit Arteries (for routing visualization & toll logic)
export const LAGOS_BRIDGES = [
  {
    id: 'tmb',
    name: 'Third Mainland Bridge',
    tollNgn: 400,
    startLat: 6.505,
    startLng: 3.390,
    endLat: 6.460,
    endLng: 3.415
  },
  {
    id: 'lekki_ikoyi_link',
    name: 'Lekki-Ikoyi Link Bridge',
    tollNgn: 400,
    startLat: 6.452,
    startLng: 3.442,
    endLat: 6.448,
    endLng: 3.458
  },
  {
    id: 'eko_bridge',
    name: 'Eko Bridge',
    tollNgn: 0,
    startLat: 6.485,
    startLng: 3.375,
    endLat: 6.458,
    endLng: 3.388
  }
];
