import { CITY_CENTERS, estimateEtaMinutes, haversineKm, resolveCityInfo } from '../../shared/eta.js';
import { checkDishSafety } from '../../shared/guardrails.js';
import type { SuggestionBundle, UserProfile } from '../../shared/types.js';
import { config } from '../config.js';
import type { CommerceService } from './commerce.js';

interface WeatherSnapshot {
  city: string;
  temp_c: number;
  condition: string;
  source: 'live' | 'simulated';
  vibe_tag: string;
}

const SIMULATED_WEATHER: Record<string, { temp_c: number; condition: string; vibe_tag: string }> = {
  Bengaluru: { temp_c: 22, condition: 'Light Rain & Breezy', vibe_tag: 'rainy' },
  Mumbai: { temp_c: 29, condition: 'Humid Coastal Showers', vibe_tag: 'rainy' },
  Delhi: { temp_c: 34, condition: 'Warm & Sunny', vibe_tag: 'hot' },
  Hyderabad: { temp_c: 31, condition: 'Partly Cloudy', vibe_tag: 'warm' },
  Pune: { temp_c: 24, condition: 'Pleasant & Cool', vibe_tag: 'cool' },
  Chennai: { temp_c: 33, condition: 'Bright & Humid', vibe_tag: 'hot' },
};

const weatherCache = new Map<string, { snap: WeatherSnapshot; expiresAt: number }>();

async function fetchWeather(city: string): Promise<WeatherSnapshot> {
  const info = resolveCityInfo(city);
  const cached = weatherCache.get(info.name);
  if (cached && cached.expiresAt > Date.now()) return cached.snap;

  const fallbackRaw = SIMULATED_WEATHER[info.name] ?? {
    temp_c: 26,
    condition: 'Pleasant',
    vibe_tag: 'mild',
  };
  const fallback: WeatherSnapshot = {
    city: info.name,
    ...fallbackRaw,
    source: 'simulated',
  };

  if (!config.enableLiveWeather || !(info.name in CITY_CENTERS)) {
    return fallback;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1800);
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${info.lat}&longitude=${info.lng}&current=temperature_2m,weather_code`;
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return fallback;
    const data = (await res.json()) as {
      current?: { temperature_2m?: number; weather_code?: number };
    };
    const temp = Math.round(data.current?.temperature_2m ?? fallback.temp_c);
    const code = data.current?.weather_code ?? 0;
    let condition = 'Clear & Pleasant';
    let vibe_tag = 'mild';
    if (code >= 51) {
      condition = 'Rainy & Cozy';
      vibe_tag = 'rainy';
    } else if (code >= 3) {
      condition = 'Cloudy';
      vibe_tag = 'cool';
    } else if (temp >= 31) {
      condition = 'Warm & Sunny';
      vibe_tag = 'hot';
    } else if (temp <= 22) {
      condition = 'Cool & Crisp';
      vibe_tag = 'cool';
    }
    const snap: WeatherSnapshot = {
      city: info.name,
      temp_c: temp,
      condition,
      source: 'live',
      vibe_tag,
    };
    weatherCache.set(info.name, { snap, expiresAt: Date.now() + 10 * 60_000 });
    return snap;
  } catch {
    weatherCache.set(info.name, { snap: fallback, expiresAt: Date.now() + 2 * 60_000 });
    return fallback;
  }
}

function detectIstMealSlot(): {
  slot: SuggestionBundle['meal_slot'];
  greeting: string;
  contextLabel: string;
  preferredCuisines: string[];
  maxPriceHint: number;
} {
  // Compute current hour in Asia/Kolkata (UTC+5:30).
  const nowUtcMs = Date.now();
  const istDate = new Date(nowUtcMs + 5.5 * 3600_000);
  const hour = istDate.getUTCHours();

  if (hour >= 5 && hour < 11) {
    return {
      slot: 'breakfast',
      greeting: 'Good morning',
      contextLabel: 'Quick breakfast picks',
      preferredCuisines: ['South Indian', 'Healthy'],
      maxPriceHint: 300,
    };
  }
  if (hour >= 11 && hour < 16) {
    return {
      slot: 'lunch',
      greeting: 'Good afternoon',
      contextLabel: 'Wholesome lunch bowls & thalis',
      preferredCuisines: ['North Indian', 'Biryani', 'South Indian', 'Healthy'],
      maxPriceHint: 400,
    };
  }
  if (hour >= 16 && hour < 19) {
    return {
      slot: 'evening_snacks',
      greeting: 'Good evening',
      contextLabel: 'Chai-time snacks & street bites',
      preferredCuisines: ['Street Food', 'Desserts', 'South Indian'],
      maxPriceHint: 250,
    };
  }
  if (hour >= 19 && hour < 23) {
    return {
      slot: 'dinner',
      greeting: 'Good evening',
      contextLabel: 'Comforting dinner favourites',
      preferredCuisines: ['Biryani', 'North Indian', 'Chinese', 'Seafood'],
      maxPriceHint: 450,
    };
  }
  return {
    slot: 'late_night',
    greeting: 'Late-night cravings',
    contextLabel: 'Fast late-night bites',
    preferredCuisines: ['Biryani', 'Chinese', 'Street Food', 'Desserts'],
    maxPriceHint: 350,
  };
}

export async function buildSuggestions(
  commerce: CommerceService,
  user: UserProfile,
): Promise<SuggestionBundle> {
  const [weather, usualOrder] = await Promise.all([
    fetchWeather(user.city),
    commerce.getUsualOrder(user),
  ]);
  const slotInfo = detectIstMealSlot();

  const rows = await commerce.db.query<{
    id: string;
    restaurant_id: string;
    restaurant_name: string;
    cuisine: string;
    lat: number;
    lng: number;
    name: string;
    veg_type: 'veg' | 'egg' | 'nonveg';
    jain_friendly: number;
    spice_level: number;
    allergens_json: string;
    price: number;
    prep_minutes: number;
    rating: number;
  }>(
    `SELECT d.id, d.restaurant_id, r.name as restaurant_name, r.cuisine, r.lat, r.lng,
            d.name, d.veg_type, d.jain_friendly, d.spice_level, d.allergens_json,
            d.price, d.prep_minutes, d.rating
     FROM dishes d
     JOIN restaurants r ON r.id = d.restaurant_id
     WHERE LOWER(r.city) = LOWER(?) AND r.is_open = 1`,
    [user.city],
  );

  const candidates = rows
    .map((r) => {
      const allergens = JSON.parse(r.allergens_json || '[]') as string[];
      const safety = checkDishSafety(
        { veg_type: r.veg_type, jain_friendly: Boolean(r.jain_friendly), allergens },
        user,
      );
      if (!safety.safe) return null;
      const dist = haversineKm(user.lat, user.lng, Number(r.lat), Number(r.lng));
      const eta = estimateEtaMinutes(Number(r.prep_minutes), dist);
      let score = Number(r.rating) * 2;
      let reason = slotInfo.contextLabel;
      if (slotInfo.preferredCuisines.includes(r.cuisine)) score += 3;
      if (r.price <= Math.min(user.default_budget, slotInfo.maxPriceHint)) score += 2;
      if (weather.vibe_tag === 'rainy' && (r.spice_level >= 3 || r.cuisine === 'Street Food' || r.cuisine === 'Biryani')) {
        score += 3;
        reason = `Cozy ${weather.condition.toLowerCase()} pick`;
      } else if (weather.vibe_tag === 'hot' && (r.cuisine === 'Healthy' || r.cuisine === 'Desserts' || r.spice_level <= 2)) {
        score += 2.5;
        reason = `Light pick for ${weather.temp_c}°C weather`;
      } else if (weather.vibe_tag === 'cool' && r.spice_level >= 3) {
        score += 2;
        reason = `Warm spicy comfort for ${weather.temp_c}°C`;
      }
      if (eta <= 30) score += 1.5;

      return {
        dish_id: r.id,
        restaurant_id: r.restaurant_id,
        restaurant_name: r.restaurant_name,
        name: r.name,
        price: Number(r.price),
        spice_level: Number(r.spice_level),
        veg_type: r.veg_type,
        jain_friendly: Boolean(r.jain_friendly),
        eta_minutes: eta,
        rating: Number(r.rating),
        reason,
        score,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => b.score - a.score);

  const uniqueNames = new Set<string>();
  const recommended_dishes: SuggestionBundle['recommended_dishes'] = [];
  for (const c of candidates) {
    const key = c.name.replace(/\s*\([^)]*\)\s*/g, '').toLowerCase();
    if (uniqueNames.has(key)) continue;
    uniqueNames.add(key);
    const { score: _score, ...rest } = c;
    recommended_dishes.push(rest);
    if (recommended_dishes.length >= 6) break;
  }

  return {
    meal_slot: slotInfo.slot,
    greeting: slotInfo.greeting,
    context_label: slotInfo.contextLabel,
    weather,
    usual_order: usualOrder,
    recommended_dishes,
  };
}
