import crypto from 'node:crypto';
import type {
  DietType,
  GroupOrder,
  GroupOrderParticipantItem,
  UserProfile,
} from '../../shared/types.js';
import { computeOrderPricing } from '../../shared/eta.js';
import { normalizeAllergens, normalizeDiet } from '../../shared/guardrails.js';
import { generateId } from '../auth/crypto.js';
import { config } from '../config.js';
import type { CommerceService } from './commerce.js';
import {
  TwiggyError,
  assertDishSafeForProfile,
  assertRestaurantOpen,
} from './guardrails.js';

export class GroupOrderService {
  private commerce: CommerceService;

  constructor(commerce: CommerceService) {
    this.commerce = commerce;
  }

  private generateCode(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let suffix = '';
    for (let i = 0; i < 4; i++) {
      suffix += chars[crypto.randomInt(chars.length)];
    }
    return `TWG-${suffix}`;
  }

  async createGroup(
    host: UserProfile,
    input: { restaurant_id: string; title?: string },
  ): Promise<GroupOrder> {
    const rest = await this.commerce.getRestaurantById(input.restaurant_id);
    if (!rest) {
      throw new TwiggyError(
        'RESTAURANT_NOT_FOUND',
        `Restaurant "${input.restaurant_id}" was not found.`,
        404,
      );
    }
    assertRestaurantOpen(rest);

    let code = this.generateCode();
    for (let i = 0; i < 5; i++) {
      const exists = await this.commerce.db.get<{ code: string }>(
        'SELECT code FROM group_orders WHERE code = ?',
        [code],
      );
      if (!exists) break;
      code = this.generateCode();
    }

    const title = input.title?.trim().slice(0, 80) || `${host.name}'s ${rest.name} Group`;
    const now = new Date().toISOString();
    await this.commerce.db.run(
      `INSERT INTO group_orders (code, title, host_user_id, host_name, restaurant_id, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'OPEN', ?)`,
      [code, title, host.id, host.name, rest.id, now],
    );
    return this.getGroup(code);
  }

  async listHostGroups(host: UserProfile): Promise<GroupOrder[]> {
    const rows = await this.commerce.db.query<{ code: string }>(
      'SELECT code FROM group_orders WHERE host_user_id = ? ORDER BY created_at DESC LIMIT 15',
      [host.id],
    );
    const list: GroupOrder[] = [];
    for (const r of rows) {
      list.push(await this.getGroup(r.code));
    }
    return list;
  }

  async getGroup(code: string): Promise<GroupOrder> {
    const clean = code.trim().toUpperCase();
    const row = await this.commerce.db.get<{
      code: string;
      title: string;
      host_user_id: string;
      host_name: string;
      restaurant_id: string;
      status: 'OPEN' | 'LOCKED' | 'ORDERED';
      created_at: string;
    }>('SELECT * FROM group_orders WHERE UPPER(code) = ?', [clean]);
    if (!row) {
      throw new TwiggyError(
        'GROUP_NOT_FOUND',
        `Group order "${code}" was not found.`,
        404,
      );
    }
    const rest = await this.commerce.getRestaurantById(row.restaurant_id);
    if (!rest) {
      throw new TwiggyError('RESTAURANT_NOT_FOUND', 'Restaurant missing.', 404);
    }

    const itemRows = await this.commerce.db.query<{
      id: string;
      participant_name: string;
      participant_diet: string;
      participant_allergens_json: string;
      dish_id: string;
      quantity: number;
      added_at: string;
      dish_name: string;
      price: number;
    }>(
      `SELECT g.id, g.participant_name, g.participant_diet, g.participant_allergens_json,
              g.dish_id, g.quantity, g.added_at, d.name as dish_name, d.price
       FROM group_order_items g
       JOIN dishes d ON d.id = g.dish_id
       WHERE g.group_code = ?
       ORDER BY g.added_at ASC`,
      [row.code],
    );

    const items: GroupOrderParticipantItem[] = itemRows.map((r) => ({
      id: r.id,
      participant_name: r.participant_name,
      participant_diet: normalizeDiet(r.participant_diet),
      participant_allergens: normalizeAllergens(JSON.parse(r.participant_allergens_json || '[]')),
      dish_id: r.dish_id,
      dish_name: r.dish_name,
      unit_price: Number(r.price),
      quantity: Number(r.quantity),
      line_total: Number(r.price) * Number(r.quantity),
      added_at: r.added_at,
    }));

    const subtotal = items.reduce((s, i) => s + i.line_total, 0);
    const participants = new Set(items.map((i) => i.participant_name.toLowerCase()));

    return {
      code: row.code,
      title: row.title,
      host_user_id: row.host_user_id,
      host_name: row.host_name,
      restaurant_id: rest.id,
      restaurant_name: rest.name,
      city: rest.city,
      is_open: rest.is_open,
      status: row.status,
      share_url: `${config.publicBaseUrl}/?group=${row.code}`,
      items,
      pricing: computeOrderPricing(subtotal),
      participant_count: participants.size,
      created_at: row.created_at,
    };
  }

  async addParticipantItem(
    code: string,
    input: {
      participant_name: string;
      participant_diet?: string;
      participant_allergens?: string[];
      dish_id: string;
      quantity?: number;
    },
  ): Promise<GroupOrder> {
    const group = await this.getGroup(code);
    if (group.status !== 'OPEN') {
      throw new TwiggyError(
        'GROUP_CLOSED',
        `Group order ${group.code} is already ${group.status}.`,
        409,
      );
    }
    const rest = await this.commerce.getRestaurantById(group.restaurant_id);
    if (!rest) {
      throw new TwiggyError('RESTAURANT_NOT_FOUND', 'Restaurant not found.', 404);
    }
    assertRestaurantOpen(rest);

    const dish = await this.commerce.getDishById(input.dish_id);
    if (!dish || dish.restaurant_id !== rest.id) {
      throw new TwiggyError(
        'DISH_NOT_FOUND',
        `Dish "${input.dish_id}" is not on ${rest.name}'s menu.`,
        404,
      );
    }

    const name = input.participant_name.trim().slice(0, 40);
    if (!name) {
      throw new TwiggyError('BAD_REQUEST', 'Please enter your name.', 400);
    }
    const qty = Math.round(Number(input.quantity ?? 1));
    if (!Number.isFinite(qty) || qty < 1 || qty > 20) {
      throw new TwiggyError('BAD_REQUEST', 'Quantity must be between 1 and 20.', 400);
    }

    const diet: DietType = normalizeDiet(input.participant_diet ?? 'nonveg');
    const allergens = normalizeAllergens(input.participant_allergens);
    // Enforce each friend's own dietary & allergen guardrails when joining!
    assertDishSafeForProfile(dish, { diet, allergens });

    await this.commerce.db.run(
      `INSERT INTO group_order_items (
         id, group_code, participant_name, participant_diet, participant_allergens_json,
         dish_id, quantity, added_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        generateId('gi', 6),
        group.code,
        name,
        diet,
        JSON.stringify(allergens),
        dish.id,
        qty,
        new Date().toISOString(),
      ],
    );

    return this.getGroup(group.code);
  }

  async loadGroupIntoHostCart(host: UserProfile, code: string) {
    const group = await this.getGroup(code);
    if (group.host_user_id !== host.id) {
      throw new TwiggyError(
        'FORBIDDEN',
        'Only the group order host can import this group cart for checkout.',
        403,
      );
    }
    if (group.items.length === 0) {
      throw new TwiggyError(
        'CART_EMPTY',
        'No items have been added to this group order yet.',
        400,
      );
    }

    // Aggregate quantities by dish_id
    const byDish = new Map<string, number>();
    for (const item of group.items) {
      byDish.set(item.dish_id, (byDish.get(item.dish_id) ?? 0) + item.quantity);
    }

    // Validate host safety on every dish before mutating host cart.
    for (const dishId of byDish.keys()) {
      const dish = await this.commerce.getDishById(dishId);
      if (!dish) {
        throw new TwiggyError('DISH_NOT_FOUND', `Dish ${dishId} missing.`, 404);
      }
      assertDishSafeForProfile(dish, host);
    }

    await this.commerce.clearCart(host);
    for (const [dishId, qty] of byDish.entries()) {
      await this.commerce.addToCart(host, {
        dish_id: dishId,
        quantity: Math.min(50, qty),
        mode: 'add',
        replace_cart: false,
      });
    }

    await this.commerce.db.run(
      `UPDATE group_orders SET status = 'LOCKED' WHERE code = ?`,
      [group.code],
    );

    return {
      group: await this.getGroup(group.code),
      cart: await this.commerce.viewCart(host),
    };
  }
}
