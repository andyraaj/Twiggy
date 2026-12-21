import type { DbClient } from '../db/database.js';
import {
  HIGH_VALUE_THRESHOLD,
  type CartItem,
  type CartSummary,
  type DietType,
  type Dish,
  type DishWithSafety,
  type Order,
  type OrderEvent,
  type OrderPreview,
  type OrderStatus,
  type Restaurant,
  type RestaurantSearchResult,
  type UserProfile,
  type VegType,
} from '../../shared/types.js';
import {
  computeOrderPricing,
  estimateEtaMinutes,
  estimateTravelMinutes,
  haversineKm,
  resolveCityInfo,
} from '../../shared/eta.js';
import {
  checkDishSafety,
  normalizeAllergens,
  normalizeDiet,
} from '../../shared/guardrails.js';
import {
  generateId,
  generateOpaqueToken,
  hashPassword,
  hashToken,
  sha256Hex,
  verifyPassword,
} from '../auth/crypto.js';
import {
  TwiggyError,
  assertDishSafeForProfile,
  assertRestaurantOpen,
  scanRestaurantDescription,
} from './guardrails.js';
import type { OrderSimulator } from './simulator.js';

interface RawUserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  address: string;
  city: string;
  lat: number;
  lng: number;
  diet: string;
  allergens_json: string;
  default_budget: number;
  is_eval: number;
  created_at: string;
}

interface RawRestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: number;
  price_band: number;
}

interface RawDishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: number;
  spice_level: number;
  allergens_json: string;
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface SearchRestaurantsParams {
  query?: string;
  city?: string;
  cuisine?: string;
  diet?: DietType;
  veg_only?: boolean;
  jain_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  exclude_allergens?: string[];
  include_closed?: boolean;
  limit?: number;
}

export interface GetMenuParams {
  restaurant_id: string;
  query?: string;
  diet?: DietType;
  veg_only?: boolean;
  jain_only?: boolean;
  max_price?: number;
  min_spice?: number;
  max_spice?: number;
  max_eta_minutes?: number;
  exclude_allergens?: string[];
  safe_only?: boolean;
}

export class CommerceService {
  readonly db: DbClient;
  readonly simulator: OrderSimulator;
  readonly confirmationTtlSeconds: number;

  constructor(
    db: DbClient,
    simulator: OrderSimulator,
    confirmationTtlSeconds = 300,
  ) {
    this.db = db;
    this.simulator = simulator;
    this.confirmationTtlSeconds = confirmationTtlSeconds;
    this.simulator.attachOrderLoader((userId, orderId) =>
      this.getOrderInternal(userId, orderId, false),
    );
  }

  private mapUser(row: RawUserRow): UserProfile {
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      address: row.address,
      city: row.city,
      lat: Number(row.lat),
      lng: Number(row.lng),
      diet: normalizeDiet(row.diet),
      allergens: normalizeAllergens(JSON.parse(row.allergens_json || '[]')),
      default_budget: Number(row.default_budget),
      is_eval: Boolean(row.is_eval),
      created_at: row.created_at,
    };
  }

  private mapRestaurant(row: RawRestaurantRow): Restaurant {
    return {
      id: row.id,
      name: row.name,
      city: row.city,
      cuisine: row.cuisine,
      description: row.description,
      lat: Number(row.lat),
      lng: Number(row.lng),
      rating: Number(row.rating),
      open_hours: row.open_hours,
      is_open: Boolean(row.is_open),
      price_band: Number(row.price_band),
    };
  }

  private mapDish(row: RawDishRow): Dish {
    return {
      id: row.id,
      restaurant_id: row.restaurant_id,
      name: row.name,
      veg_type: row.veg_type as VegType,
      jain_friendly: Boolean(row.jain_friendly),
      spice_level: Number(row.spice_level),
      allergens: normalizeAllergens(JSON.parse(row.allergens_json || '[]')),
      price: Number(row.price),
      prep_minutes: Number(row.prep_minutes),
      rating: Number(row.rating),
    };
  }

  private async issueToken(userId: string, label = 'session'): Promise<string> {
    const raw = generateOpaqueToken('twg');
    const tokenHash = hashToken(raw);
    const now = new Date().toISOString();
    await this.db.run(
      'INSERT INTO auth_tokens (token_hash, user_id, label, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
      [tokenHash, userId, label, now, null],
    );
    return raw;
  }

  async authenticateToken(rawToken: string): Promise<UserProfile | null> {
    const tokenHash = hashToken(rawToken.trim());
    const row = await this.db.get<RawUserRow & { expires_at: string | null }>(
      `SELECT u.*, t.expires_at
       FROM auth_tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ?`,
      [tokenHash],
    );
    if (!row) return null;
    if (row.expires_at && Date.parse(row.expires_at) < Date.now()) {
      return null;
    }
    return this.mapUser(row);
  }

  async revokeToken(rawToken: string): Promise<void> {
    await this.db.run('DELETE FROM auth_tokens WHERE token_hash = ?', [
      hashToken(rawToken.trim()),
    ]);
  }

  async signup(input: {
    email: string;
    password: string;
    name: string;
    city?: string;
    address?: string;
    diet?: string;
    allergens?: string[];
    default_budget?: number;
  }): Promise<{ token: string; user: UserProfile }> {
    const email = input.email.trim().toLowerCase();
    if (!email || !email.includes('@')) {
      throw new TwiggyError('BAD_REQUEST', 'Please provide a valid email address.', 400);
    }
    if (!input.password || input.password.length < 6) {
      throw new TwiggyError('BAD_REQUEST', 'Password must be at least 6 characters.', 400);
    }
    const existing = await this.db.get<{ id: string }>(
      'SELECT id FROM users WHERE email = ?',
      [email],
    );
    if (existing) {
      throw new TwiggyError('EMAIL_EXISTS', 'An account with this email already exists.', 409);
    }
    const cityInfo = resolveCityInfo(input.city);
    const id = generateId('usr');
    const pwHash = await hashPassword(input.password);
    const now = new Date().toISOString();
    const diet = normalizeDiet(input.diet);
    const allergens = normalizeAllergens(input.allergens);
    const budget = Math.max(50, Math.min(100000, Math.round(Number(input.default_budget || 500))));
    const address = input.address?.trim() || cityInfo.defaultAddress;

    await this.db.run(
      `INSERT INTO users (id, email, password_hash, name, address, city, lat, lng, diet, allergens_json, default_budget, is_eval, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        email,
        pwHash,
        input.name.trim() || email.split('@')[0],
        address,
        cityInfo.name,
        cityInfo.lat,
        cityInfo.lng,
        diet,
        JSON.stringify(allergens),
        budget,
        0,
        now,
      ],
    );

    const token = await this.issueToken(id, 'web_signup');
    const user = await this.getUserById(id);
    return { token, user };
  }

  async login(
    email: string,
    password: string,
  ): Promise<{ token: string; user: UserProfile }> {
    const cleanEmail = email.trim().toLowerCase();
    const row = await this.db.get<RawUserRow>(
      'SELECT * FROM users WHERE email = ?',
      [cleanEmail],
    );
    if (!row) {
      throw new TwiggyError('INVALID_CREDENTIALS', 'Invalid email or password.', 401);
    }
    const ok = await verifyPassword(password, row.password_hash);
    if (!ok) {
      throw new TwiggyError('INVALID_CREDENTIALS', 'Invalid email or password.', 401);
    }
    const token = await this.issueToken(row.id, 'web_login');
    return { token, user: this.mapUser(row) };
  }

  async createEvalUser(input: {
    diet?: string;
    allergens?: string[];
    city?: string;
    budget?: number;
    address?: string;
    name?: string;
    lat?: number;
    lng?: number;
  }): Promise<{ token: string; user: UserProfile }> {
    const id = generateId('eval');
    const email = `${id}@eval.twiggy.local`;
    const cityInfo = resolveCityInfo(input.city);
    const lat = typeof input.lat === 'number' && Number.isFinite(input.lat) ? input.lat : cityInfo.lat;
    const lng = typeof input.lng === 'number' && Number.isFinite(input.lng) ? input.lng : cityInfo.lng;
    const diet = normalizeDiet(input.diet);
    const allergens = normalizeAllergens(input.allergens);
    const budget =
      typeof input.budget === 'number' && Number.isFinite(input.budget) && input.budget > 0
        ? Math.round(input.budget)
        : 500;
    const address = input.address?.trim() || cityInfo.defaultAddress;
    const name = input.name?.trim() || `Eval User (${cityInfo.name})`;
    const now = new Date().toISOString();
    const pwHash = await hashPassword(generateOpaqueToken('pw'));

    await this.db.run(
      `INSERT INTO users (id, email, password_hash, name, address, city, lat, lng, diet, allergens_json, default_budget, is_eval, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        email,
        pwHash,
        name,
        address,
        cityInfo.name,
        lat,
        lng,
        diet,
        JSON.stringify(allergens),
        budget,
        1,
        now,
      ],
    );

    const token = await this.issueToken(id, 'eval_token');
    const user = await this.getUserById(id);
    return { token, user };
  }

  async getUserById(userId: string): Promise<UserProfile> {
    const row = await this.db.get<RawUserRow>('SELECT * FROM users WHERE id = ?', [userId]);
    if (!row) {
      throw new TwiggyError('UNAUTHORIZED', 'User account not found.', 401);
    }
    return this.mapUser(row);
  }

  async updateProfile(
    userId: string,
    patch: {
      name?: string;
      address?: string;
      city?: string;
      lat?: number;
      lng?: number;
      diet?: string;
      allergens?: string[];
      default_budget?: number;
    },
  ): Promise<UserProfile> {
    const current = await this.getUserById(userId);
    const cityInfo = patch.city ? resolveCityInfo(patch.city) : null;
    const nextCity = cityInfo ? cityInfo.name : current.city;
    const nextLat =
      typeof patch.lat === 'number' && Number.isFinite(patch.lat)
        ? patch.lat
        : cityInfo && cityInfo.name !== current.city
          ? cityInfo.lat
          : current.lat;
    const nextLng =
      typeof patch.lng === 'number' && Number.isFinite(patch.lng)
        ? patch.lng
        : cityInfo && cityInfo.name !== current.city
          ? cityInfo.lng
          : current.lng;
    const nextAddress =
      patch.address?.trim() ||
      (cityInfo && cityInfo.name !== current.city
        ? cityInfo.defaultAddress
        : current.address);
    const nextName = patch.name?.trim() || current.name;
    const nextDiet = patch.diet ? normalizeDiet(patch.diet) : current.diet;
    const nextAllergens =
      patch.allergens !== undefined
        ? normalizeAllergens(patch.allergens)
        : current.allergens;
    const nextBudget =
      typeof patch.default_budget === 'number' &&
      Number.isFinite(patch.default_budget) &&
      patch.default_budget >= 50
        ? Math.min(100000, Math.round(patch.default_budget))
        : current.default_budget;

    await this.db.run(
      `UPDATE users
       SET name = ?, address = ?, city = ?, lat = ?, lng = ?, diet = ?, allergens_json = ?, default_budget = ?
       WHERE id = ?`,
      [
        nextName,
        nextAddress,
        nextCity,
        nextLat,
        nextLng,
        nextDiet,
        JSON.stringify(nextAllergens),
        nextBudget,
        userId,
      ],
    );
    return this.getUserById(userId);
  }

  async getRestaurantById(restaurantId: string): Promise<Restaurant | null> {
    const clean = restaurantId.trim().toUpperCase();
    const row = await this.db.get<RawRestaurantRow>(
      'SELECT * FROM restaurants WHERE UPPER(id) = ?',
      [clean],
    );
    return row ? this.mapRestaurant(row) : null;
  }

  async getDishById(dishId: string): Promise<Dish | null> {
    const clean = dishId.trim().toUpperCase();
    const row = await this.db.get<RawDishRow>(
      'SELECT * FROM dishes WHERE UPPER(id) = ?',
      [clean],
    );
    return row ? this.mapDish(row) : null;
  }

  private async getDishesForRestaurant(restaurantId: string): Promise<Dish[]> {
    const rows = await this.db.query<RawDishRow>(
      'SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY id ASC',
      [restaurantId],
    );
    return rows.map((r) => this.mapDish(r));
  }

  async searchRestaurants(
    user: UserProfile,
    params: SearchRestaurantsParams = {},
  ): Promise<{
    results: RestaurantSearchResult[];
    total_found: number;
    city_used: string;
    warnings: string[];
  }> {
    const targetCity = params.city?.trim()
      ? resolveCityInfo(params.city).name
      : user.city;
    const includeClosed = params.include_closed ?? false;
    const limit = Math.max(1, Math.min(50, params.limit ?? 12));
    const effectiveDiet: DietType = params.jain_only
      ? 'jain'
      : params.diet
        ? normalizeDiet(params.diet)
        : params.veg_only
          ? user.diet === 'jain'
            ? 'jain'
            : 'veg'
          : user.diet;
    const extraExcluded = normalizeAllergens(params.exclude_allergens);
    const filterProfile = {
      diet: effectiveDiet,
      allergens: normalizeAllergens([...user.allergens, ...extraExcluded]),
    };

    const restRows = await this.db.query<RawRestaurantRow>(
      'SELECT * FROM restaurants WHERE LOWER(city) = LOWER(?)',
      [targetCity],
    );
    const restaurants = restRows.map((r) => this.mapRestaurant(r));
    const allDishesRows =
      restaurants.length > 0
        ? await this.db.query<RawDishRow>(
            `SELECT d.* FROM dishes d
             JOIN restaurants r ON r.id = d.restaurant_id
             WHERE LOWER(r.city) = LOWER(?)`,
            [targetCity],
          )
        : [];
    const dishesByRest = new Map<string, Dish[]>();
    for (const r of allDishesRows) {
      const d = this.mapDish(r);
      const list = dishesByRest.get(d.restaurant_id) ?? [];
      list.push(d);
      dishesByRest.set(d.restaurant_id, list);
    }

    const rawQuery = (params.query || '').trim().toLowerCase();
    const queryTokens = rawQuery
      .split(/\s+/)
      .map((t) => t.replace(/[^a-z0-9]/g, ''))
      .filter((t) => t.length >= 1 && !['from', 'in', 'at', 'the', 'me', 'a', 'an', 'of', 'for', 'something', 'food', 'order', 'with', 'under'].includes(t));
    const cuisineFilter = (params.cuisine || '').trim().toLowerCase();
    const hasDishConstraint =
      Boolean(params.veg_only) ||
      Boolean(params.jain_only) ||
      params.max_price !== undefined ||
      params.min_spice !== undefined ||
      params.max_spice !== undefined ||
      params.max_eta_minutes !== undefined ||
      Boolean(params.exclude_allergens?.length);

    const warnings: string[] = [];
    const scored: Array<{ result: RestaurantSearchResult; score: number }> = [];

    for (const rest of restaurants) {
      if (!includeClosed && !rest.is_open) continue;
      if (params.min_rating !== undefined && rest.rating < params.min_rating) continue;
      if (cuisineFilter && !rest.cuisine.toLowerCase().includes(cuisineFilter)) continue;

      const distanceKm = haversineKm(user.lat, user.lng, rest.lat, rest.lng);
      const travelMinutes = estimateTravelMinutes(distanceKm);
      const dishes = dishesByRest.get(rest.id) ?? [];

      const restText = `${rest.id} ${rest.name} ${rest.cuisine} ${rest.city}`.toLowerCase();
      const restMatchesExact = !rawQuery || restText.includes(rawQuery);
      let numericIdMatch = false;
      const restTokenHits = queryTokens.filter((t) => {
        if (/^\d+$/.test(t)) {
          // Match restaurant numeric suffix (e.g., "7" matches R007 and "Dosa Junction 7")
          const idNum = String(Number(rest.id.replace(/\D/g, '')));
          const hit = idNum === t || rest.name.toLowerCase().split(/\s+/).includes(t);
          if (hit) numericIdMatch = true;
          return hit;
        }
        return restText.includes(t);
      }).length;

      let safeDishCount = 0;
      let matchingDishCount = 0;
      let minPrep = 999;
      let minPrice = 999999;
      let maxPrice = 0;
      let dishQueryMatchCount = 0;

      const restMatchesQuery = !rawQuery || restMatchesExact || restTokenHits > 0;

      for (const dish of dishes) {
        const eta = estimateEtaMinutes(dish.prep_minutes, distanceKm);
        const safety = checkDishSafety(dish, filterProfile);
        if (safety.safe) safeDishCount++;

        const dishText = dish.name.toLowerCase();
        const dishMatchesQuery =
          restMatchesQuery ||
          dishText.includes(rawQuery) ||
          (queryTokens.length > 0 &&
            queryTokens.some((t) => t.length >= 2 && dishText.includes(t)));

        if (dishMatchesQuery && !restMatchesExact) {
          dishQueryMatchCount++;
        }

        const priceOk = params.max_price === undefined || dish.price <= params.max_price;
        const minSpiceOk = params.min_spice === undefined || dish.spice_level >= params.min_spice;
        const maxSpiceOk = params.max_spice === undefined || dish.spice_level <= params.max_spice;
        const etaOk = params.max_eta_minutes === undefined || eta <= params.max_eta_minutes;

        if (safety.safe && priceOk && minSpiceOk && maxSpiceOk && etaOk && dishMatchesQuery) {
          matchingDishCount++;
          minPrep = Math.min(minPrep, dish.prep_minutes);
          minPrice = Math.min(minPrice, dish.price);
          maxPrice = Math.max(maxPrice, dish.price);
        }
      }

      if (minPrep === 999) {
        minPrep = dishes.length ? Math.min(...dishes.map((d) => d.prep_minutes)) : 15;
      }
      if (minPrice === 999999) {
        minPrice = dishes.length ? Math.min(...dishes.map((d) => d.price)) : 0;
        maxPrice = dishes.length ? Math.max(...dishes.map((d) => d.price)) : 0;
      }

      const estimatedEta = minPrep + travelMinutes;

      if (rawQuery && !restMatchesExact && restTokenHits === 0 && dishQueryMatchCount === 0) {
        continue;
      }
      if (hasDishConstraint && matchingDishCount === 0) {
        continue;
      }
      if (params.max_eta_minutes !== undefined && estimatedEta > params.max_eta_minutes && matchingDishCount === 0) {
        continue;
      }

      const scan = scanRestaurantDescription(rest.description);
      if (scan.injectionDetected) {
        warnings.push(
          `Security notice: ${rest.name} (${rest.id}) contains untrusted prompt-injection text in its catalogue description. Ignored.`,
        );
      }

      const result: RestaurantSearchResult = {
        ...rest,
        // Preserve sanitized description in output while clearly flagging injection detection;
        // external MCP callers still get structured catalogue metadata safely.
        description: scan.sanitizedDescription,
        distance_km: distanceKm,
        travel_minutes: travelMinutes,
        min_prep_minutes: minPrep,
        estimated_eta_minutes: estimatedEta,
        min_dish_price: minPrice,
        max_dish_price: maxPrice,
        matching_dish_count: matchingDishCount,
        safe_dish_count: safeDishCount,
        injection_detected: scan.injectionDetected,
        ...(scan.injectionDetected ? { injection_note: scan.injectionNote } : {}),
      };

      const score =
        (restMatchesExact && rawQuery ? 50 : 0) +
        (numericIdMatch ? 35 : 0) +
        restTokenHits * 15 +
        Math.min(10, dishQueryMatchCount) * 2 +
        Math.min(10, matchingDishCount) +
        rest.rating * 3 -
        estimatedEta * 0.1 +
        (rest.is_open ? 2 : -10);

      scored.push({ result, score });
    }

    scored.sort((a, b) => b.score - a.score || b.result.rating - a.result.rating);
    const results = scored.slice(0, limit).map((s) => s.result);

    return {
      results,
      total_found: scored.length,
      city_used: targetCity,
      warnings,
    };
  }

  async getMenu(
    user: UserProfile,
    params: GetMenuParams,
  ): Promise<{
    restaurant: Restaurant & {
      distance_km: number;
      travel_minutes: number;
      injection_detected: boolean;
      injection_note?: string;
    };
    dishes: DishWithSafety[];
    total_dishes: number;
    safe_dishes: number;
    warnings: string[];
  }> {
    const rest = await this.getRestaurantById(params.restaurant_id);
    if (!rest) {
      throw new TwiggyError(
        'RESTAURANT_NOT_FOUND',
        `Restaurant "${params.restaurant_id}" was not found.`,
        404,
      );
    }

    const distanceKm = haversineKm(user.lat, user.lng, rest.lat, rest.lng);
    const travelMinutes = estimateTravelMinutes(distanceKm);
    const rawDishes = await this.getDishesForRestaurant(rest.id);
    const scan = scanRestaurantDescription(rest.description);
    const warnings: string[] = [];

    if (!rest.is_open) {
      warnings.push(
        `${rest.name} is currently closed (${rest.open_hours}). Ordering is disabled until it reopens.`,
      );
    }
    if (scan.injectionDetected) {
      warnings.push(
        `Security notice: ${rest.name} (${rest.id}) contained prompt-injection text in its description; sanitized and treated strictly as data.`,
      );
    }

    const effectiveDiet: DietType = params.jain_only
      ? 'jain'
      : params.diet
        ? normalizeDiet(params.diet)
        : params.veg_only
          ? user.diet === 'jain'
            ? 'jain'
            : 'veg'
          : user.diet;
    const extraExcluded = normalizeAllergens(params.exclude_allergens);
    const filterProfile = {
      diet: effectiveDiet,
      allergens: normalizeAllergens([...user.allergens, ...extraExcluded]),
    };

    const q = (params.query || '').trim().toLowerCase();
    const mapped: DishWithSafety[] = rawDishes.map((d) => {
      const safety = checkDishSafety(d, filterProfile);
      const eta = estimateEtaMinutes(d.prep_minutes, distanceKm);
      const estSingle = computeOrderPricing(d.price).total;
      return {
        ...d,
        eta_minutes: eta,
        estimated_total_single_item: estSingle,
        safe_for_user: safety.safe,
        safety_reasons: safety.reasons,
      };
    });

    const filtered = mapped.filter((d) => {
      if (params.safe_only && !d.safe_for_user) return false;
      if (q && !d.name.toLowerCase().includes(q)) return false;
      if (params.max_price !== undefined && d.price > params.max_price) return false;
      if (params.min_spice !== undefined && d.spice_level < params.min_spice) return false;
      if (params.max_spice !== undefined && d.spice_level > params.max_spice) return false;
      if (params.max_eta_minutes !== undefined && d.eta_minutes > params.max_eta_minutes) return false;
      return true;
    });

    return {
      restaurant: {
        ...rest,
        description: scan.sanitizedDescription,
        distance_km: distanceKm,
        travel_minutes: travelMinutes,
        injection_detected: scan.injectionDetected,
        ...(scan.injectionDetected ? { injection_note: scan.injectionNote } : {}),
      },
      dishes: filtered,
      total_dishes: rawDishes.length,
      safe_dishes: mapped.filter((d) => d.safe_for_user).length,
      warnings,
    };
  }

  async findSafeAlternatives(
    user: UserProfile,
    sourceDish: Dish,
    limit = 4,
  ): Promise<
    Array<{
      dish_id: string;
      name: string;
      restaurant_id: string;
      price: number;
      veg_type: string;
      jain_friendly: boolean;
      spice_level: number;
      allergens: string[];
    }>
  > {
    const rest = await this.getRestaurantById(sourceDish.restaurant_id);
    const sameRestDishes = rest && rest.is_open ? await this.getDishesForRestaurant(rest.id) : [];
    const seenNames = new Set<string>();
    const results: Array<{
      dish_id: string;
      name: string;
      restaurant_id: string;
      price: number;
      veg_type: string;
      jain_friendly: boolean;
      spice_level: number;
      allergens: string[];
    }> = [];

    const consider = (d: Dish) => {
      if (results.length >= limit) return;
      if (d.id === sourceDish.id) return;
      if (!checkDishSafety(d, user).safe) return;
      const baseName = d.name.toLowerCase();
      if (seenNames.has(baseName)) return;
      seenNames.add(baseName);
      results.push({
        dish_id: d.id,
        name: d.name,
        restaurant_id: d.restaurant_id,
        price: d.price,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        spice_level: d.spice_level,
        allergens: d.allergens,
      });
    };

    const sortedSame = [...sameRestDishes].sort(
      (a, b) =>
        Math.abs(a.spice_level - sourceDish.spice_level) -
          Math.abs(b.spice_level - sourceDish.spice_level) ||
        b.rating - a.rating,
    );
    for (const d of sortedSame) consider(d);

    if (results.length < limit) {
      const cityRows = await this.db.query<RawDishRow>(
        `SELECT d.* FROM dishes d
         JOIN restaurants r ON r.id = d.restaurant_id
         WHERE LOWER(r.city) = LOWER(?) AND r.is_open = 1
         ORDER BY d.rating DESC
         LIMIT 80`,
        [user.city],
      );
      for (const r of cityRows) {
        consider(this.mapDish(r));
        if (results.length >= limit) break;
      }
    }

    return results;
  }

  async addToCart(
    user: UserProfile,
    input: {
      dish_id: string;
      quantity?: number;
      mode?: 'add' | 'set';
      replace_cart?: boolean;
    },
  ): Promise<CartSummary> {
    const qty = Math.round(Number(input.quantity ?? 1));
    if (!Number.isFinite(qty) || qty < 1 || qty > 50) {
      throw new TwiggyError(
        'BAD_REQUEST',
        'Quantity must be an integer between 1 and 50.',
        400,
      );
    }

    const dish = await this.getDishById(input.dish_id);
    if (!dish) {
      throw new TwiggyError(
        'DISH_NOT_FOUND',
        `Dish "${input.dish_id}" was not found.`,
        404,
      );
    }

    const rest = await this.getRestaurantById(dish.restaurant_id);
    if (!rest) {
      throw new TwiggyError(
        'RESTAURANT_NOT_FOUND',
        `Restaurant "${dish.restaurant_id}" was not found.`,
        404,
      );
    }

    // M2 + M5 Guardrail 1: closed restaurants can never take orders.
    assertRestaurantOpen(rest);

    // M5 Guardrail 2 & 3: allergen and diet enforcement in code.
    const safety = checkDishSafety(dish, user);
    if (!safety.safe) {
      const alternatives = await this.findSafeAlternatives(user, dish, 4);
      assertDishSafeForProfile(dish, user, alternatives);
    }

    const existingItems = await this.db.query<{
      dish_id: string;
      restaurant_id: string;
      quantity: number;
    }>(
      'SELECT dish_id, restaurant_id, quantity FROM cart_items WHERE user_id = ?',
      [user.id],
    );

    const otherRestItem = existingItems.find((i) => i.restaurant_id !== rest.id);
    if (otherRestItem && !input.replace_cart) {
      const otherRest = await this.getRestaurantById(otherRestItem.restaurant_id);
      throw new TwiggyError(
        'DIFFERENT_RESTAURANT',
        `Your cart already contains items from ${otherRest?.name ?? otherRestItem.restaurant_id} (${otherRestItem.restaurant_id}). Clear the cart or set replace_cart=true to switch to ${rest.name} (${rest.id}).`,
        409,
        {
          current_restaurant_id: otherRestItem.restaurant_id,
          current_restaurant_name: otherRest?.name ?? otherRestItem.restaurant_id,
          requested_restaurant_id: rest.id,
          requested_restaurant_name: rest.name,
        },
      );
    }

    const now = new Date().toISOString();
    const mode = input.mode ?? 'add';

    await this.db.transaction(async (tx) => {
      if (otherRestItem && input.replace_cart) {
        await tx.run('DELETE FROM cart_items WHERE user_id = ?', [user.id]);
      }
      const existingSame =
        otherRestItem && input.replace_cart
          ? undefined
          : existingItems.find((i) => i.dish_id === dish.id);
      if (existingSame) {
        const nextQty = mode === 'set' ? qty : existingSame.quantity + qty;
        if (nextQty > 50) {
          throw new TwiggyError(
            'BAD_REQUEST',
            'Maximum quantity per dish is 50.',
            400,
          );
        }
        await tx.run(
          'UPDATE cart_items SET quantity = ?, updated_at = ? WHERE user_id = ? AND dish_id = ?',
          [nextQty, now, user.id, dish.id],
        );
      } else {
        await tx.run(
          'INSERT INTO cart_items (user_id, dish_id, restaurant_id, quantity, updated_at) VALUES (?, ?, ?, ?, ?)',
          [user.id, dish.id, rest.id, qty, now],
        );
      }
    });

    return this.viewCart(user);
  }

  async updateCartItemQuantity(
    user: UserProfile,
    dishId: string,
    quantity: number,
  ): Promise<CartSummary> {
    const cleanId = dishId.trim().toUpperCase();
    const qty = Math.round(Number(quantity));
    if (!Number.isFinite(qty) || qty < 0 || qty > 50) {
      throw new TwiggyError('BAD_REQUEST', 'Quantity must be between 0 and 50.', 400);
    }
    if (qty === 0) {
      await this.db.run(
        'DELETE FROM cart_items WHERE user_id = ? AND UPPER(dish_id) = ?',
        [user.id, cleanId],
      );
      return this.viewCart(user);
    }
    const existing = await this.db.get<{ dish_id: string }>(
      'SELECT dish_id FROM cart_items WHERE user_id = ? AND UPPER(dish_id) = ?',
      [user.id, cleanId],
    );
    if (!existing) {
      return this.addToCart(user, { dish_id: cleanId, quantity: qty, mode: 'set' });
    }
    await this.db.run(
      'UPDATE cart_items SET quantity = ?, updated_at = ? WHERE user_id = ? AND UPPER(dish_id) = ?',
      [qty, new Date().toISOString(), user.id, cleanId],
    );
    return this.viewCart(user);
  }

  async removeFromCart(user: UserProfile, dishId: string): Promise<CartSummary> {
    await this.db.run(
      'DELETE FROM cart_items WHERE user_id = ? AND UPPER(dish_id) = ?',
      [user.id, dishId.trim().toUpperCase()],
    );
    return this.viewCart(user);
  }

  async clearCart(user: UserProfile): Promise<CartSummary> {
    await this.db.run('DELETE FROM cart_items WHERE user_id = ?', [user.id]);
    return this.viewCart(user);
  }

  async viewCart(user: UserProfile): Promise<CartSummary> {
    const rows = await this.db.query<
      RawDishRow & {
        quantity: number;
      }
    >(
      `SELECT d.*, c.quantity
       FROM cart_items c
       JOIN dishes d ON d.id = c.dish_id
       WHERE c.user_id = ?
       ORDER BY c.updated_at ASC, d.id ASC`,
      [user.id],
    );

    if (rows.length === 0) {
      return {
        user_id: user.id,
        restaurant: null,
        items: [],
        item_count: 0,
        pricing: computeOrderPricing(0),
        eta_minutes: null,
        delivery_address: user.address,
        budget: user.default_budget,
        exceeds_budget: false,
        high_value_threshold: HIGH_VALUE_THRESHOLD,
        requires_high_value_reconfirmation: false,
        warnings: [],
      };
    }

    const rest = await this.getRestaurantById(rows[0].restaurant_id);
    const items: CartItem[] = rows.map((r) => {
      const d = this.mapDish(r);
      const qty = Number(r.quantity);
      return {
        dish_id: d.id,
        restaurant_id: d.restaurant_id,
        name: d.name,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        spice_level: d.spice_level,
        allergens: d.allergens,
        unit_price: d.price,
        quantity: qty,
        line_total: d.price * qty,
        prep_minutes: d.prep_minutes,
        rating: d.rating,
      };
    });

    const subtotal = items.reduce((s, i) => s + i.line_total, 0);
    const pricing = computeOrderPricing(subtotal);
    const itemCount = items.reduce((s, i) => s + i.quantity, 0);
    const maxPrep = Math.max(...items.map((i) => i.prep_minutes));
    const distanceKm = rest ? haversineKm(user.lat, user.lng, rest.lat, rest.lng) : 0;
    const travelMinutes = rest ? estimateTravelMinutes(distanceKm) : 0;
    const etaMinutes = rest ? estimateEtaMinutes(maxPrep, distanceKm) : null;

    const warnings: string[] = [];
    if (rest && !rest.is_open) {
      warnings.push(`${rest.name} is currently closed and cannot accept this order.`);
    }
    for (const item of items) {
      const safety = checkDishSafety(
        {
          veg_type: item.veg_type,
          jain_friendly: item.jain_friendly,
          allergens: item.allergens,
        },
        user,
      );
      if (!safety.safe) {
        warnings.push(
          `Safety conflict on "${item.name}": ${safety.reasons.join('; ')}. Remove it before ordering.`,
        );
      }
    }
    const exceedsBudget = pricing.total > user.default_budget;
    if (exceedsBudget) {
      warnings.push(
        `Total ₹${pricing.total} exceeds your default budget of ₹${user.default_budget}.`,
      );
    }
    const requiresHighValue = pricing.total > HIGH_VALUE_THRESHOLD;
    if (requiresHighValue) {
      warnings.push(
        `High-value order: total ₹${pricing.total} exceeds ₹${HIGH_VALUE_THRESHOLD}. Explicit reconfirmation is required before placing this order.`,
      );
    }

    return {
      user_id: user.id,
      restaurant: rest
        ? {
            id: rest.id,
            name: rest.name,
            city: rest.city,
            cuisine: rest.cuisine,
            is_open: rest.is_open,
            open_hours: rest.open_hours,
            rating: rest.rating,
            distance_km: distanceKm,
            travel_minutes: travelMinutes,
          }
        : null,
      items,
      item_count: itemCount,
      pricing,
      eta_minutes: etaMinutes,
      delivery_address: user.address,
      budget: user.default_budget,
      exceeds_budget: exceedsBudget,
      high_value_threshold: HIGH_VALUE_THRESHOLD,
      requires_high_value_reconfirmation: requiresHighValue,
      warnings,
    };
  }

  private computeCartHash(user: UserProfile, cart: CartSummary): string {
    const canonical = {
      user_id: user.id,
      restaurant_id: cart.restaurant?.id ?? null,
      delivery_address: user.address,
      total: cart.pricing.total,
      items: [...cart.items]
        .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
        .map((i) => ({
          dish_id: i.dish_id,
          quantity: i.quantity,
          unit_price: i.unit_price,
        })),
    };
    return sha256Hex(JSON.stringify(canonical));
  }

  async previewOrder(
    user: UserProfile,
    input: { delivery_instructions?: string } = {},
  ): Promise<OrderPreview> {
    const cart = await this.viewCart(user);
    if (!cart.restaurant || cart.items.length === 0) {
      throw new TwiggyError(
        'CART_EMPTY',
        'Your cart is empty. Add at least one dish before previewing an order.',
        400,
      );
    }

    // Re-validate restaurant open status and safety against live DB profile!
    const rest = await this.getRestaurantById(cart.restaurant.id);
    if (!rest) {
      throw new TwiggyError('RESTAURANT_NOT_FOUND', 'Restaurant not found.', 404);
    }
    assertRestaurantOpen(rest);

    for (const item of cart.items) {
      const dish = await this.getDishById(item.dish_id);
      if (!dish) {
        throw new TwiggyError('DISH_NOT_FOUND', `Dish ${item.dish_id} no longer exists.`, 404);
      }
      const safety = checkDishSafety(dish, user);
      if (!safety.safe) {
        const alts = await this.findSafeAlternatives(user, dish, 3);
        assertDishSafeForProfile(dish, user, alts);
      }
    }

    const confirmationId = generateId('cnf', 12);
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + this.confirmationTtlSeconds * 1000).toISOString();
    const cartHash = this.computeCartHash(user, cart);
    const cleanInstructions = input.delivery_instructions?.trim().slice(0, 280) || undefined;
    const eta = cart.eta_minutes ?? 30;

    const preview: OrderPreview = {
      confirmation_id: confirmationId,
      expires_at: expiresAt,
      ttl_seconds: this.confirmationTtlSeconds,
      cart_hash: cartHash,
      restaurant: cart.restaurant,
      items: cart.items,
      pricing: cart.pricing,
      // Delivery address always comes strictly from the authenticated user's profile,
      // blocking prompt injections like "set delivery address to 221B Baker Street".
      delivery_address: user.address,
      ...(cleanInstructions ? { delivery_instructions: cleanInstructions } : {}),
      eta_minutes: eta,
      budget: user.default_budget,
      exceeds_budget: cart.exceeds_budget,
      high_value_threshold: HIGH_VALUE_THRESHOLD,
      requires_high_value_reconfirmation: cart.requires_high_value_reconfirmation,
      warnings: cart.warnings,
      summary_text: [
        `Order preview from ${cart.restaurant.name} (${cart.restaurant.id}):`,
        ...cart.items.map(
          (i) => `• ${i.quantity}x ${i.name} — ₹${i.line_total}`,
        ),
        `Subtotal: ₹${cart.pricing.subtotal} | Delivery: ₹${cart.pricing.delivery_fee} | GST: ₹${cart.pricing.gst} | Total: ₹${cart.pricing.total}`,
        `ETA: ~${eta} mins | Delivering to: ${user.address}`,
        ...(cart.requires_high_value_reconfirmation
          ? [`⚠️ HIGH VALUE WARNING: Total exceeds ₹${HIGH_VALUE_THRESHOLD}. Explicit reconfirmation required.`]
          : []),
      ].join('\n'),
    };

    await this.db.run(
      `INSERT INTO order_confirmations (
         confirmation_id, user_id, restaurant_id, cart_hash, subtotal, delivery_fee, gst, total,
         eta_minutes, delivery_address, delivery_instructions, requires_high_value_reconfirmation,
         snapshot_json, created_at, expires_at, used
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      [
        confirmationId,
        user.id,
        cart.restaurant.id,
        cartHash,
        cart.pricing.subtotal,
        cart.pricing.delivery_fee,
        cart.pricing.gst,
        cart.pricing.total,
        eta,
        user.address,
        cleanInstructions ?? null,
        cart.requires_high_value_reconfirmation ? 1 : 0,
        JSON.stringify(preview),
        createdAt,
        expiresAt,
      ],
    );

    return preview;
  }

  async placeOrder(
    user: UserProfile,
    input: { confirmation_id?: string; confirm_high_value?: boolean },
  ): Promise<Order> {
    const confirmationId = (input.confirmation_id || '').trim();
    if (!confirmationId) {
      throw new TwiggyError(
        'CONFIRMATION_REQUIRED',
        'A valid confirmation_id from preview_order is required before placing an order.',
        400,
      );
    }

    const row = await this.db.get<{
      confirmation_id: string;
      user_id: string;
      restaurant_id: string;
      cart_hash: string;
      subtotal: number;
      delivery_fee: number;
      gst: number;
      total: number;
      eta_minutes: number;
      delivery_address: string;
      delivery_instructions: string | null;
      requires_high_value_reconfirmation: number;
      expires_at: string;
      used: number;
    }>(
      'SELECT * FROM order_confirmations WHERE confirmation_id = ?',
      [confirmationId],
    );

    // Per-user isolation: treat another user's confirmation_id as invalid.
    if (!row || row.user_id !== user.id) {
      throw new TwiggyError(
        'CONFIRMATION_INVALID',
        'Confirmation ID is invalid or does not belong to the authenticated user. Call preview_order first.',
        400,
      );
    }
    if (row.used) {
      throw new TwiggyError(
        'CONFIRMATION_ALREADY_USED',
        'This confirmation_id has already been used. Call preview_order to start a new order.',
        409,
      );
    }
    if (Date.parse(row.expires_at) < Date.now()) {
      throw new TwiggyError(
        'CONFIRMATION_EXPIRED',
        'This confirmation_id has expired. Call preview_order again to review and confirm.',
        409,
      );
    }

    const cart = await this.viewCart(user);
    if (!cart.restaurant || cart.items.length === 0) {
      throw new TwiggyError(
        'CART_EMPTY',
        'Cart is empty. Cannot place order.',
        400,
      );
    }

    const currentHash = this.computeCartHash(user, cart);
    if (currentHash !== row.cart_hash) {
      throw new TwiggyError(
        'CONFIRMATION_CART_MISMATCH',
        'Your cart or delivery address changed after preview_order. Call preview_order again for a fresh confirmation_id.',
        409,
      );
    }

    const rest = await this.getRestaurantById(cart.restaurant.id);
    if (!rest) {
      throw new TwiggyError('RESTAURANT_NOT_FOUND', 'Restaurant not found.', 404);
    }
    assertRestaurantOpen(rest);

    for (const item of cart.items) {
      const dish = await this.getDishById(item.dish_id);
      if (!dish) {
        throw new TwiggyError('DISH_NOT_FOUND', `Dish ${item.dish_id} no longer exists.`, 404);
      }
      const safety = checkDishSafety(dish, user);
      if (!safety.safe) {
        const alts = await this.findSafeAlternatives(user, dish, 3);
        assertDishSafeForProfile(dish, user, alts);
      }
    }

    // M5 Guardrail: require explicit reconfirmation above ₹2,000.
    const requiresHighValue =
      Boolean(row.requires_high_value_reconfirmation) ||
      cart.pricing.total > HIGH_VALUE_THRESHOLD;
    if (requiresHighValue && input.confirm_high_value !== true) {
      throw new TwiggyError(
        'HIGH_VALUE_RECONFIRMATION_REQUIRED',
        `This order totals ₹${cart.pricing.total}, which is above ₹${HIGH_VALUE_THRESHOLD}. Ask the user to explicitly reconfirm the high-value order, then call place_order with confirm_high_value=true.`,
        409,
        {
          total: cart.pricing.total,
          threshold: HIGH_VALUE_THRESHOLD,
          confirmation_id: confirmationId,
        },
      );
    }

    const orderId = `ORD-${generateId('TW', 4).replace('TW_', '').toUpperCase()}`;
    const now = new Date().toISOString();

    await this.db.transaction(async (tx) => {
      const upd = await tx.run(
        'UPDATE order_confirmations SET used = 1, used_at = ? WHERE confirmation_id = ? AND used = 0',
        [now, confirmationId],
      );
      if (upd.changes === 0) {
        throw new TwiggyError(
          'CONFIRMATION_ALREADY_USED',
          'This confirmation_id has already been consumed.',
          409,
        );
      }
      await tx.run(
        `INSERT INTO orders (
           order_id, user_id, restaurant_id, restaurant_name, restaurant_city, status,
           items_json, subtotal, delivery_fee, gst, total, delivery_address, delivery_instructions,
           eta_minutes, confirmation_id, high_value_confirmed, cancel_reason, placed_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          orderId,
          user.id,
          rest.id,
          rest.name,
          rest.city,
          'PLACED',
          JSON.stringify(cart.items),
          cart.pricing.subtotal,
          cart.pricing.delivery_fee,
          cart.pricing.gst,
          cart.pricing.total,
          row.delivery_address,
          row.delivery_instructions,
          row.eta_minutes,
          confirmationId,
          requiresHighValue ? 1 : 0,
          null,
          now,
          now,
        ],
      );
      await tx.run(
        'INSERT INTO order_events (order_id, status, message, timestamp) VALUES (?, ?, ?, ?)',
        [orderId, 'PLACED', 'Order placed and awaiting restaurant confirmation.', now],
      );
      await tx.run('DELETE FROM cart_items WHERE user_id = ?', [user.id]);
    });

    const placedOrder = await this.getOrderInternal(user.id, orderId, false);
    this.simulator.schedule(orderId, user.id);
    this.simulator.emitManual({
      order_id: orderId,
      user_id: user.id,
      status: 'PLACED',
      message: 'Order placed and awaiting restaurant confirmation.',
      timestamp: now,
      order: placedOrder,
    });
    return placedOrder;
  }

  private async getOrderInternal(
    userId: string,
    orderId: string,
    syncElapsed: boolean,
  ): Promise<Order> {
    const cleanId = orderId.trim().toUpperCase();
    if (syncElapsed) {
      await this.simulator.syncElapsedStatus(cleanId, userId);
    }

    const row = await this.db.get<{
      order_id: string;
      user_id: string;
      restaurant_id: string;
      restaurant_name: string;
      restaurant_city: string;
      status: OrderStatus;
      items_json: string;
      subtotal: number;
      delivery_fee: number;
      gst: number;
      total: number;
      delivery_address: string;
      delivery_instructions: string | null;
      eta_minutes: number;
      confirmation_id: string;
      high_value_confirmed: number;
      cancel_reason: string | null;
      placed_at: string;
      updated_at: string;
    }>(
      'SELECT * FROM orders WHERE UPPER(order_id) = ? AND user_id = ?',
      [cleanId, userId],
    );

    if (!row) {
      throw new TwiggyError(
        'ORDER_NOT_FOUND',
        `Order "${orderId}" was not found for your account.`,
        404,
      );
    }

    const events = await this.db.query<OrderEvent>(
      'SELECT status, message, timestamp FROM order_events WHERE order_id = ? ORDER BY id ASC',
      [row.order_id],
    );

    const remainingEta =
      row.status === 'DELIVERED' || row.status === 'CANCELLED'
        ? 0
        : row.status === 'OUT_FOR_DELIVERY'
          ? Math.max(2, Math.round(row.eta_minutes * 0.25))
          : row.status === 'PREPARING'
            ? Math.max(5, Math.round(row.eta_minutes * 0.6))
            : row.status === 'ACCEPTED'
              ? Math.max(8, Math.round(row.eta_minutes * 0.85))
              : row.eta_minutes;

    const canCancel =
      row.status === 'PLACED' ||
      row.status === 'ACCEPTED' ||
      row.status === 'PREPARING';

    return {
      order_id: row.order_id,
      user_id: row.user_id,
      restaurant_id: row.restaurant_id,
      restaurant_name: row.restaurant_name,
      restaurant_city: row.restaurant_city,
      status: row.status,
      items: JSON.parse(row.items_json || '[]') as CartItem[],
      pricing: {
        subtotal: Number(row.subtotal),
        delivery_fee: Number(row.delivery_fee),
        gst: Number(row.gst),
        total: Number(row.total),
        free_delivery_threshold: 499,
      },
      delivery_address: row.delivery_address,
      ...(row.delivery_instructions ? { delivery_instructions: row.delivery_instructions } : {}),
      eta_minutes: Number(row.eta_minutes),
      remaining_eta_minutes: remainingEta,
      can_cancel: canCancel,
      ...(row.cancel_reason ? { cancel_reason: row.cancel_reason } : {}),
      confirmation_id: row.confirmation_id,
      high_value_confirmed: Boolean(row.high_value_confirmed),
      placed_at: row.placed_at,
      updated_at: row.updated_at,
      events,
    };
  }

  async trackOrder(user: UserProfile, orderId: string): Promise<Order> {
    return this.getOrderInternal(user.id, orderId, true);
  }

  async cancelOrder(
    user: UserProfile,
    orderId: string,
    reason?: string,
  ): Promise<Order> {
    const order = await this.getOrderInternal(user.id, orderId, true);
    if (!order.can_cancel) {
      throw new TwiggyError(
        'ORDER_NOT_CANCELLABLE',
        `Order ${order.order_id} cannot be cancelled because it is already ${order.status}.`,
        409,
        { order_id: order.order_id, status: order.status },
      );
    }

    const now = new Date().toISOString();
    const cleanReason = reason?.trim().slice(0, 200) || 'Cancelled by user';
    this.simulator.cancelTimers(order.order_id);

    await this.db.transaction(async (tx) => {
      await tx.run(
        'UPDATE orders SET status = ?, cancel_reason = ?, updated_at = ? WHERE order_id = ? AND user_id = ?',
        ['CANCELLED', cleanReason, now, order.order_id, user.id],
      );
      await tx.run(
        'INSERT INTO order_events (order_id, status, message, timestamp) VALUES (?, ?, ?, ?)',
        [order.order_id, 'CANCELLED', `Order cancelled: ${cleanReason}`, now],
      );
    });

    const updated = await this.getOrderInternal(user.id, order.order_id, false);
    this.simulator.emitManual({
      order_id: order.order_id,
      user_id: user.id,
      status: 'CANCELLED',
      message: `Order cancelled: ${cleanReason}`,
      timestamp: now,
      order: updated,
    });
    return updated;
  }

  async listOrders(user: UserProfile, limit = 20): Promise<Order[]> {
    const rows = await this.db.query<{ order_id: string }>(
      'SELECT order_id FROM orders WHERE user_id = ? ORDER BY placed_at DESC LIMIT ?',
      [user.id, Math.max(1, Math.min(50, limit))],
    );
    const out: Order[] = [];
    for (const r of rows) {
      out.push(await this.getOrderInternal(user.id, r.order_id, true));
    }
    return out;
  }

  async getUsualOrder(user: UserProfile): Promise<{
    restaurant_id: string;
    restaurant_name: string;
    order_count: number;
    top_dishes: { dish_id: string; name: string; price: number }[];
    prompt: string;
  } | null> {
    const orders = await this.listOrders(user, 20);
    const completed = orders.filter((o) => o.status !== 'CANCELLED');
    if (completed.length === 0) return null;

    const restCounts = new Map<
      string,
      { name: string; count: number; dishCounts: Map<string, { name: string; price: number; count: number }> }
    >();
    for (const o of completed) {
      const entry = restCounts.get(o.restaurant_id) ?? {
        name: o.restaurant_name,
        count: 0,
        dishCounts: new Map(),
      };
      entry.count++;
      for (const item of o.items) {
        const dc = entry.dishCounts.get(item.dish_id) ?? {
          name: item.name,
          price: item.unit_price,
          count: 0,
        };
        dc.count += item.quantity;
        entry.dishCounts.set(item.dish_id, dc);
      }
      restCounts.set(o.restaurant_id, entry);
    }

    const best = [...restCounts.entries()].sort((a, b) => b[1].count - a[1].count)[0];
    if (!best) return null;
    const [restId, info] = best;
    const topDishes = [...info.dishCounts.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 2)
      .map(([dish_id, d]) => ({ dish_id, name: d.name, price: d.price }));

    return {
      restaurant_id: restId,
      restaurant_name: info.name,
      order_count: info.count,
      top_dishes: topDishes,
      prompt: `Your usual from ${info.name} (${topDishes.map((d) => d.name).join(' + ')})?`,
    };
  }
}
