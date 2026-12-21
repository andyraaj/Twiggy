import type { OrderPricing } from './types.js';

export const FREE_DELIVERY_THRESHOLD = 499;
export const BASE_DELIVERY_FEE = 25;
export const GST_RATE = 0.05;

export interface CityInfo {
  name: string;
  lat: number;
  lng: number;
  defaultAddress: string;
}

export const CITY_CENTERS: Record<string, CityInfo> = {
  Bengaluru: {
    name: 'Bengaluru',
    lat: 12.96801,
    lng: 77.5871,
    defaultAddress: '42 Church Street, Shanthala Nagar, Bengaluru 560001',
  },
  Mumbai: {
    name: 'Mumbai',
    lat: 19.05897,
    lng: 72.87822,
    defaultAddress: '18 Bandra Kurla Complex, Mumbai 400051',
  },
  Delhi: {
    name: 'Delhi',
    lat: 28.62248,
    lng: 77.21457,
    defaultAddress: '24 Connaught Place, Inner Circle, New Delhi 110001',
  },
  Hyderabad: {
    name: 'Hyderabad',
    lat: 17.38923,
    lng: 78.48036,
    defaultAddress: '15 Banjara Hills Road No. 12, Hyderabad 500034',
  },
  Pune: {
    name: 'Pune',
    lat: 18.51159,
    lng: 73.87447,
    defaultAddress: '9 Koregaon Park, Lane 6, Pune 411001',
  },
  Chennai: {
    name: 'Chennai',
    lat: 13.06893,
    lng: 80.27467,
    defaultAddress: '31 Anna Salai, Teynampet, Chennai 600018',
  },
};

export function resolveCityInfo(city?: string | null): CityInfo {
  if (!city) return CITY_CENTERS.Bengaluru;
  const normalized = city.trim().toLowerCase();
  const aliases: Record<string, string> = {
    bengaluru: 'Bengaluru',
    bangalore: 'Bengaluru',
    blr: 'Bengaluru',
    mumbai: 'Mumbai',
    bombay: 'Mumbai',
    delhi: 'Delhi',
    'new delhi': 'Delhi',
    ncr: 'Delhi',
    hyderabad: 'Hyderabad',
    hyd: 'Hyderabad',
    pune: 'Pune',
    chennai: 'Chennai',
    madras: 'Chennai',
  };
  const key = aliases[normalized];
  if (key && CITY_CENTERS[key]) return CITY_CENTERS[key];
  const exact = Object.values(CITY_CENTERS).find(
    (c) => c.name.toLowerCase() === normalized,
  );
  return exact ?? {
    name: city.trim() || 'Bengaluru',
    lat: CITY_CENTERS.Bengaluru.lat,
    lng: CITY_CENTERS.Bengaluru.lng,
    defaultAddress: `City Centre, ${city.trim() || 'Bengaluru'}`,
  };
}

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

/**
 * Estimates road travel time in minutes from straight-line distance.
 * Models urban Indian traffic (~2.2 min/km effective + 3 min pickup buffer).
 */
export function estimateTravelMinutes(distanceKm: number): number {
  const raw = Math.round(distanceKm * 2.2 + 3);
  return Math.max(4, Math.min(35, raw));
}

export function estimateEtaMinutes(
  prepMinutes: number,
  distanceKm: number,
): number {
  return Math.max(5, Math.round(prepMinutes) + estimateTravelMinutes(distanceKm));
}

export function computeOrderPricing(subtotal: number): OrderPricing {
  const cleanSubtotal = Math.max(0, Math.round(subtotal));
  if (cleanSubtotal === 0) {
    return {
      subtotal: 0,
      delivery_fee: 0,
      gst: 0,
      total: 0,
      free_delivery_threshold: FREE_DELIVERY_THRESHOLD,
    };
  }
  const delivery_fee =
    cleanSubtotal >= FREE_DELIVERY_THRESHOLD ? 0 : BASE_DELIVERY_FEE;
  const gst = Math.round(cleanSubtotal * GST_RATE);
  return {
    subtotal: cleanSubtotal,
    delivery_fee,
    gst,
    total: cleanSubtotal + delivery_fee + gst,
    free_delivery_threshold: FREE_DELIVERY_THRESHOLD,
  };
}
