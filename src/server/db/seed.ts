import fs from 'node:fs';
import path from 'node:path';
import type { DbClient } from './database.js';
import type { Dish, Restaurant } from '../../shared/types.js';
import { hashPassword } from '../auth/crypto.js';
import { resolveCityInfo } from '../../shared/eta.js';

export interface SeedResult {
  restaurants: number;
  dishes: number;
  demoUserCreated: boolean;
}

export async function seedDatabase(
  db: DbClient,
  datasetDir: string,
  options?: { force?: boolean },
): Promise<SeedResult> {
  const restaurantsPath = path.join(datasetDir, 'restaurants.json');
  const dishesPath = path.join(datasetDir, 'dishes.json');

  if (!fs.existsSync(restaurantsPath) || !fs.existsSync(dishesPath)) {
    throw new Error(
      `Dataset files not found in ${datasetDir}. Expected restaurants.json and dishes.json.`,
    );
  }

  const existingRestaurants = await db.get<{ cnt: number }>(
    'SELECT COUNT(*) as cnt FROM restaurants',
  );
  const existingDishes = await db.get<{ cnt: number }>(
    'SELECT COUNT(*) as cnt FROM dishes',
  );

  const restaurantCount = Number(existingRestaurants?.cnt ?? 0);
  const dishCount = Number(existingDishes?.cnt ?? 0);

  const restaurants: Restaurant[] = JSON.parse(
    fs.readFileSync(restaurantsPath, 'utf8'),
  );
  const dishes: Dish[] = JSON.parse(fs.readFileSync(dishesPath, 'utf8'));

  if (options?.force || restaurantCount !== restaurants.length || dishCount !== dishes.length) {
    await db.transaction(async (tx) => {
      for (const r of restaurants) {
        const sql =
          db.dialect === 'postgres'
            ? `INSERT INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (id) DO UPDATE SET
                 name = EXCLUDED.name,
                 city = EXCLUDED.city,
                 cuisine = EXCLUDED.cuisine,
                 description = EXCLUDED.description,
                 lat = EXCLUDED.lat,
                 lng = EXCLUDED.lng,
                 rating = EXCLUDED.rating,
                 open_hours = EXCLUDED.open_hours,
                 is_open = EXCLUDED.is_open,
                 price_band = EXCLUDED.price_band`
            : `INSERT OR REPLACE INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
        await tx.run(sql, [
          r.id,
          r.name,
          r.city,
          r.cuisine,
          r.description,
          r.lat,
          r.lng,
          r.rating,
          r.open_hours,
          r.is_open ? 1 : 0,
          r.price_band,
        ]);
      }

      for (const d of dishes) {
        const sql =
          db.dialect === 'postgres'
            ? `INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens_json, price, prep_minutes, rating)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT (id) DO UPDATE SET
                 restaurant_id = EXCLUDED.restaurant_id,
                 name = EXCLUDED.name,
                 veg_type = EXCLUDED.veg_type,
                 jain_friendly = EXCLUDED.jain_friendly,
                 spice_level = EXCLUDED.spice_level,
                 allergens_json = EXCLUDED.allergens_json,
                 price = EXCLUDED.price,
                 prep_minutes = EXCLUDED.prep_minutes,
                 rating = EXCLUDED.rating`
            : `INSERT OR REPLACE INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens_json, price, prep_minutes, rating)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
        await tx.run(sql, [
          d.id,
          d.restaurant_id,
          d.name,
          d.veg_type,
          d.jain_friendly ? 1 : 0,
          d.spice_level,
          JSON.stringify(d.allergens ?? []),
          d.price,
          d.prep_minutes,
          d.rating,
        ]);
      }
    });
  }

  // Seed a demo user so reviewers can explore immediately without signing up from scratch.
  const demoEmail = 'demo@twiggy.ai';
  const existingDemo = await db.get<{ id: string }>(
    'SELECT id FROM users WHERE email = ?',
    [demoEmail],
  );
  let demoUserCreated = false;
  if (!existingDemo) {
    const cityInfo = resolveCityInfo('Bengaluru');
    const pwHash = await hashPassword('TwiggyDemo!2026');
    const now = new Date().toISOString();
    const demoUserId = 'usr_demo_bengaluru';
    await db.run(
      `INSERT INTO users (id, email, password_hash, name, address, city, lat, lng, diet, allergens_json, default_budget, is_eval, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        demoUserId,
        demoEmail,
        pwHash,
        'Aarav Sharma',
        cityInfo.defaultAddress,
        cityInfo.name,
        cityInfo.lat,
        cityInfo.lng,
        'veg',
        JSON.stringify(['peanut']),
        500,
        0,
        now,
      ],
    );

    // Seed two realistic delivered orders for demo user so G2 ("your usual") works immediately.
    const r001 = restaurants.find((r) => r.id === 'R001');
    const d0001 = dishes.find((d) => d.id === 'D0001');
    const d0004 = dishes.find((d) => d.id === 'D0004');
    if (r001 && d0001) {
      const sampleItems = [
        {
          dish_id: d0001.id,
          restaurant_id: r001.id,
          name: d0001.name,
          veg_type: d0001.veg_type,
          jain_friendly: d0001.jain_friendly,
          spice_level: d0001.spice_level,
          allergens: d0001.allergens,
          unit_price: d0001.price,
          quantity: 1,
          line_total: d0001.price,
          prep_minutes: d0001.prep_minutes,
          rating: d0001.rating,
        },
      ];
      if (d0004 && d0004.veg_type === 'veg' && !d0004.allergens.includes('peanut')) {
        sampleItems.push({
          dish_id: d0004.id,
          restaurant_id: r001.id,
          name: d0004.name,
          veg_type: d0004.veg_type,
          jain_friendly: d0004.jain_friendly,
          spice_level: d0004.spice_level,
          allergens: d0004.allergens,
          unit_price: d0004.price,
          quantity: 1,
          line_total: d0004.price,
          prep_minutes: d0004.prep_minutes,
          rating: d0004.rating,
        });
      }
      const subtotal = sampleItems.reduce((s, i) => s + i.line_total, 0);
      const deliveryFee = subtotal >= 499 ? 0 : 25;
      const gst = Math.round(subtotal * 0.05);
      const total = subtotal + deliveryFee + gst;
      const pastDate1 = new Date(Date.now() - 86400_000 * 3).toISOString();
      const pastDate2 = new Date(Date.now() - 86400_000 * 7).toISOString();

      for (const [idx, placedAt] of [pastDate1, pastDate2].entries()) {
        const orderId = `ORD-DEMO-${idx + 1}`;
        await db.run(
          `INSERT INTO orders (order_id, user_id, restaurant_id, restaurant_name, restaurant_city, status, items_json, subtotal, delivery_fee, gst, total, delivery_address, delivery_instructions, eta_minutes, confirmation_id, high_value_confirmed, cancel_reason, placed_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            orderId,
            demoUserId,
            r001.id,
            r001.name,
            r001.city,
            'DELIVERED',
            JSON.stringify(sampleItems),
            subtotal,
            deliveryFee,
            gst,
            total,
            cityInfo.defaultAddress,
            'Leave at gate',
            22,
            `cnf_demo_seed_${idx + 1}`,
            0,
            null,
            placedAt,
            placedAt,
          ],
        );
        await db.run(
          `INSERT INTO order_events (order_id, status, message, timestamp) VALUES (?, ?, ?, ?)`,
          [orderId, 'PLACED', 'Order received by Twiggy.', placedAt],
        );
        await db.run(
          `INSERT INTO order_events (order_id, status, message, timestamp) VALUES (?, ?, ?, ?)`,
          [orderId, 'DELIVERED', 'Order delivered hot and fresh.', placedAt],
        );
      }
    }
    demoUserCreated = true;
  }

  return {
    restaurants: restaurants.length,
    dishes: dishes.length,
    demoUserCreated,
  };
}
