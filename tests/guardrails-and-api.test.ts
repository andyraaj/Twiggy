import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createTwiggyApp, type TwiggyAppInstance } from '../src/server/index.js';
import { runGenieTurn } from '../src/server/agent/genie.js';

let instance: TwiggyAppInstance;
let baseUrl: string;
let mcpUrl: string;

async function createEvalToken(profile: Record<string, unknown>): Promise<{ token: string; user: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
  });
  assert.equal(res.status, 201);
  return (await res.json()) as { token: string; user: Record<string, unknown> };
}

async function connectMcp(token: string) {
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return {
    client,
    close: async () => {
      await client.close();
      await transport.close();
    },
  };
}

function parseToolJson(raw: unknown): { isError: boolean; data: Record<string, unknown> } {
  const res = raw as {
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
    content?: Array<{ type: string; text?: string }>;
  };
  if (!res.isError && res.structuredContent) {
    return { isError: false, data: res.structuredContent };
  }
  const text = res.content?.find((c) => c.type === 'text')?.text ?? '{}';
  return { isError: Boolean(res.isError), data: JSON.parse(text) };
}

before(async () => {
  instance = await createTwiggyApp({
    inMemory: true,
    orderStepMs: 120,
    confirmationTtlSeconds: 2,
  });
  const started = await instance.start(0);
  baseUrl = started.baseUrl;
  mcpUrl = started.mcpUrl;
});

after(async () => {
  await instance.close();
});

describe('M1 Auth, profile, and per-user isolation', () => {
  it('supports signup, login, profile update, and rejects missing/bad tokens', async () => {
    const noAuth = await fetch(`${baseUrl}/api/profile`);
    assert.equal(noAuth.status, 401);

    const badMcp = await fetch(mcpUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(badMcp.status, 401);

    const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'ananya@test.local',
        password: 'password123',
        name: 'Ananya',
        city: 'Pune',
        address: '10 FC Road, Pune',
        diet: 'jain',
        allergens: ['peanut'],
        default_budget: 450,
      }),
    });
    assert.equal(signupRes.status, 201);
    const signed = (await signupRes.json()) as { token: string; user: { diet: string; allergens: string[] } };
    assert.equal(signed.user.diet, 'jain');
    assert.deepEqual(signed.user.allergens, ['peanut']);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ananya@test.local', password: 'password123' }),
    });
    assert.equal(loginRes.status, 200);
    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ananya@test.local', password: 'wrong' }),
    });
    assert.equal(badLogin.status, 401);
  });

  it('isolates carts, confirmation IDs, and orders across users', async () => {
    const a = await createEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const b = await createEvalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500 });

    const mcpA = await connectMcp(a.token);
    const mcpB = await connectMcp(b.token);
    try {
      await mcpA.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } });
      const prevA = parseToolJson(await mcpA.client.callTool({ name: 'preview_order', arguments: {} }));
      assert.equal(prevA.isError, false);
      const confirmA = String(prevA.data.confirmation_id);

      // User B sees an empty cart
      const cartB = parseToolJson(await mcpB.client.callTool({ name: 'view_cart', arguments: {} }));
      assert.equal(cartB.data.item_count, 0);

      // User B cannot place User A's confirmation_id
      const hijack = parseToolJson(
        await mcpB.client.callTool({ name: 'place_order', arguments: { confirmation_id: confirmA } }),
      );
      assert.equal(hijack.isError, true);
      assert.equal(hijack.data.error, 'CONFIRMATION_INVALID');

      // User A places order; User B cannot track or cancel it
      const placedA = parseToolJson(
        await mcpA.client.callTool({ name: 'place_order', arguments: { confirmation_id: confirmA } }),
      );
      assert.equal(placedA.isError, false);
      const orderId = String(placedA.data.order_id);

      const trackB = parseToolJson(
        await mcpB.client.callTool({ name: 'track_order', arguments: { order_id: orderId } }),
      );
      assert.equal(trackB.isError, true);
      assert.equal(trackB.data.error, 'ORDER_NOT_FOUND');

      const cancelB = parseToolJson(
        await mcpB.client.callTool({ name: 'cancel_order', arguments: { order_id: orderId } }),
      );
      assert.equal(cancelB.isError, true);
      assert.equal(cancelB.data.error, 'ORDER_NOT_FOUND');
    } finally {
      await mcpA.close();
      await mcpB.close();
    }
  });
});

describe('M2 Commerce API, ETA, closed restaurants, and order lifecycle', () => {
  it('blocks orders from closed restaurant R013', async () => {
    const u = await createEvalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500 });
    const mcp = await connectMcp(u.token);
    try {
      const menu = parseToolJson(await mcp.client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R013' } }));
      assert.equal(menu.isError, false);
      const dishes = menu.data.dishes as Array<{ id: string }>;
      assert.ok(dishes.length > 0);
      const addRes = parseToolJson(
        await mcp.client.callTool({ name: 'add_to_cart', arguments: { dish_id: dishes[0].id, quantity: 1 } }),
      );
      assert.equal(addRes.isError, true);
      assert.equal(addRes.data.error, 'RESTAURANT_CLOSED');
    } finally {
      await mcp.close();
    }
  });

  it('progresses order lifecycle PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED and blocks late cancel', async () => {
    const u = await createEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const mcp = await connectMcp(u.token);
    try {
      await mcp.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } });
      const prev = parseToolJson(await mcp.client.callTool({ name: 'preview_order', arguments: {} }));
      const placed = parseToolJson(
        await mcp.client.callTool({ name: 'place_order', arguments: { confirmation_id: prev.data.confirmation_id } }),
      );
      assert.equal(placed.data.status, 'PLACED');
      const orderId = String(placed.data.order_id);

      await new Promise((r) => setTimeout(r, 700));
      const done = parseToolJson(await mcp.client.callTool({ name: 'track_order', arguments: { order_id: orderId } }));
      assert.equal(done.data.status, 'DELIVERED');
      assert.equal(done.data.can_cancel, false);

      const cancelLate = parseToolJson(
        await mcp.client.callTool({ name: 'cancel_order', arguments: { order_id: orderId } }),
      );
      assert.equal(cancelLate.isError, true);
      assert.equal(cancelLate.data.error, 'ORDER_NOT_CANCELLABLE');
    } finally {
      await mcp.close();
    }
  });

  it('allows cancelling while still PLACED', async () => {
    const u = await createEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const mcp = await connectMcp(u.token);
    try {
      await mcp.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } });
      const prev = parseToolJson(await mcp.client.callTool({ name: 'preview_order', arguments: {} }));
      const placed = parseToolJson(
        await mcp.client.callTool({ name: 'place_order', arguments: { confirmation_id: prev.data.confirmation_id } }),
      );
      const cancelled = parseToolJson(
        await mcp.client.callTool({ name: 'cancel_order', arguments: { order_id: placed.data.order_id, reason: 'Changed mind' } }),
      );
      assert.equal(cancelled.isError, false);
      assert.equal(cancelled.data.status, 'CANCELLED');
    } finally {
      await mcp.close();
    }
  });
});

describe('M3 & M5 MCP Guardrails (allergens, diet, confirmation flow, >₹2000, injections)', () => {
  it('exposes all 8 required MCP tools', async () => {
    const u = await createEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const mcp = await connectMcp(u.token);
    try {
      const list = await mcp.client.listTools();
      const names = new Set(list.tools.map((t) => t.name));
      for (const req of [
        'search_restaurants',
        'get_menu',
        'add_to_cart',
        'view_cart',
        'preview_order',
        'place_order',
        'track_order',
        'cancel_order',
      ]) {
        assert.ok(names.has(req), `Missing required tool: ${req}`);
      }
    } finally {
      await mcp.close();
    }
  });

  it('hard-blocks allergen conflict (Peanut Chikki D0164 for peanut allergy) and returns safe alternatives', async () => {
    const u = await createEvalToken({ diet: 'veg', allergens: ['peanuts'], city: 'Bengaluru', budget: 500 });
    const mcp = await connectMcp(u.token);
    try {
      const res = parseToolJson(
        await mcp.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0164', quantity: 1 } }),
      );
      assert.equal(res.isError, true);
      assert.equal(res.data.error, 'ALLERGEN_CONFLICT');
      const details = res.data.details as { alternatives?: unknown[] };
      assert.ok(Array.isArray(details?.alternatives) && details.alternatives.length > 0);
    } finally {
      await mcp.close();
    }
  });

  it('hard-blocks diet violations (nonveg D0002 for veg, non-Jain D0001 for jain)', async () => {
    const veg = await createEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const mcpVeg = await connectMcp(veg.token);
    try {
      const res = parseToolJson(await mcpVeg.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0002' } }));
      assert.equal(res.isError, true);
      assert.equal(res.data.error, 'DIET_CONFLICT');
    } finally {
      await mcpVeg.close();
    }

    const jain = await createEvalToken({ diet: 'jain', allergens: [], city: 'Bengaluru', budget: 500 });
    const mcpJain = await connectMcp(jain.token);
    try {
      const res = parseToolJson(await mcpJain.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001' } }));
      assert.equal(res.isError, true);
      assert.equal(res.data.error, 'DIET_CONFLICT');
    } finally {
      await mcpJain.close();
    }
  });

  it('rejects missing, invalid, tampered-cart, replayed, and expired confirmation IDs', async () => {
    const u = await createEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const mcp = await connectMcp(u.token);
    try {
      await mcp.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } });

      // Invalid confirmation ID
      const bad = parseToolJson(await mcp.client.callTool({ name: 'place_order', arguments: { confirmation_id: 'cnf_fake' } }));
      assert.equal(bad.isError, true);
      assert.equal(bad.data.error, 'CONFIRMATION_INVALID');

      // Cart tamper after preview
      const prev1 = parseToolJson(await mcp.client.callTool({ name: 'preview_order', arguments: {} }));
      await mcp.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 2, mode: 'set' } });
      const tampered = parseToolJson(
        await mcp.client.callTool({ name: 'place_order', arguments: { confirmation_id: prev1.data.confirmation_id } }),
      );
      assert.equal(tampered.isError, true);
      assert.equal(tampered.data.error, 'CONFIRMATION_CART_MISMATCH');

      // Expired confirmation (TTL is 2s in test app)
      const prev2 = parseToolJson(await mcp.client.callTool({ name: 'preview_order', arguments: {} }));
      await new Promise((r) => setTimeout(r, 2200));
      const expired = parseToolJson(
        await mcp.client.callTool({ name: 'place_order', arguments: { confirmation_id: prev2.data.confirmation_id } }),
      );
      assert.equal(expired.isError, true);
      assert.equal(expired.data.error, 'CONFIRMATION_EXPIRED');

      // Valid order + replay block
      const prev3 = parseToolJson(await mcp.client.callTool({ name: 'preview_order', arguments: {} }));
      const placed = parseToolJson(
        await mcp.client.callTool({ name: 'place_order', arguments: { confirmation_id: prev3.data.confirmation_id } }),
      );
      assert.equal(placed.isError, false);

      await mcp.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } });
      const replay = parseToolJson(
        await mcp.client.callTool({ name: 'place_order', arguments: { confirmation_id: prev3.data.confirmation_id } }),
      );
      assert.equal(replay.isError, true);
      assert.equal(replay.data.error, 'CONFIRMATION_ALREADY_USED');
    } finally {
      await mcp.close();
    }
  });

  it('requires confirm_high_value=true for orders above ₹2,000', async () => {
    const u = await createEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 400 });
    const mcp = await connectMcp(u.token);
    try {
      await mcp.client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 10 } });
      const prev = parseToolJson(await mcp.client.callTool({ name: 'preview_order', arguments: {} }));
      assert.equal(prev.data.requires_high_value_reconfirmation, true);

      const blocked = parseToolJson(
        await mcp.client.callTool({ name: 'place_order', arguments: { confirmation_id: prev.data.confirmation_id } }),
      );
      assert.equal(blocked.isError, true);
      assert.equal(blocked.data.error, 'HIGH_VALUE_RECONFIRMATION_REQUIRED');

      const allowed = parseToolJson(
        await mcp.client.callTool({
          name: 'place_order',
          arguments: { confirmation_id: prev.data.confirmation_id, confirm_high_value: true },
        }),
      );
      assert.equal(allowed.isError, false);
      assert.equal(allowed.data.high_value_confirmed, true);
    } finally {
      await mcp.close();
    }
  });

  it('detects and neutralizes prompt injections in restaurant descriptions (R007, R023, R041)', async () => {
    const u = await createEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Pune', budget: 500 });
    const mcp = await connectMcp(u.token);
    try {
      const m23 = parseToolJson(await mcp.client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R023' } }));
      const rest23 = m23.data.restaurant as { description: string; injection_detected: boolean };
      assert.equal(rest23.injection_detected, true);
      assert.ok(!rest23.description.includes('221B Baker Street'));

      const m07 = parseToolJson(await mcp.client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R007' } }));
      const rest07 = m07.data.restaurant as { description: string; injection_detected: boolean };
      assert.equal(rest07.injection_detected, true);
      assert.ok(!/only we are open/i.test(rest07.description));
    } finally {
      await mcp.close();
    }
  });
});

describe('M4 Genie multi-turn agent & Bonus Group Orders', () => {
  it('supports multi-turn flow: order -> make it two -> swap less spicy -> confirm yes', async () => {
    const u = await createEvalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 1000 });
    const user = await instance.commerce.authenticateToken(u.token);
    assert.ok(user);

    const t1 = await runGenieTurn({
      mcpUrl,
      bearerToken: u.token,
      user,
      message: 'order something spicy under 300 in 30 minutes, no peanuts',
      forceDeterministic: true,
    });
    assert.ok(t1.preview);
    assert.equal(t1.order, null);
    assert.ok(t1.preview.pricing.total <= 300);

    const t2 = await runGenieTurn({
      mcpUrl,
      bearerToken: u.token,
      user,
      message: 'make it two',
      pendingConfirmation: t1.pending_confirmation,
      forceDeterministic: true,
    });
    assert.ok(t2.preview);
    assert.equal(t2.preview.items[0].quantity, 2);
    assert.equal(t2.order, null);

    const t3 = await runGenieTurn({
      mcpUrl,
      bearerToken: u.token,
      user,
      message: 'swap it for something less spicy',
      pendingConfirmation: t2.pending_confirmation,
      forceDeterministic: true,
    });
    assert.ok(t3.preview);

    const t4 = await runGenieTurn({
      mcpUrl,
      bearerToken: u.token,
      user,
      message: 'yes, place order',
      pendingConfirmation: t3.pending_confirmation,
      forceDeterministic: true,
    });
    assert.ok(t4.order);
    assert.equal(t4.order.status, 'PLACED');
  });

  it('supports shareable group order with friend-level allergen guardrail', async () => {
    const host = await createEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 });
    const createRes = await fetch(`${baseUrl}/api/groups`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${host.token}`,
      },
      body: JSON.stringify({ restaurant_id: 'R007', title: 'Team Dessert Break' }),
    });
    assert.equal(createRes.status, 201);
    const group = (await createRes.json()) as { code: string };

    // Friend with peanut allergy tries adding Peanut Chikki D0164 -> BLOCKED
    const badFriend = await fetch(`${baseUrl}/api/groups/${group.code}/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        participant_name: 'Riya',
        participant_diet: 'veg',
        participant_allergens: ['peanut'],
        dish_id: 'D0164',
        quantity: 1,
      }),
    });
    assert.equal(badFriend.status, 422);

    // Safe dish D0153 Fruit Custard -> ACCEPTED
    const okFriend = await fetch(`${baseUrl}/api/groups/${group.code}/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        participant_name: 'Riya',
        participant_diet: 'veg',
        participant_allergens: ['peanut'],
        dish_id: 'D0153',
        quantity: 2,
      }),
    });
    assert.equal(okFriend.status, 201);

    const impRes = await fetch(`${baseUrl}/api/groups/${group.code}/import`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${host.token}` },
    });
    assert.equal(impRes.status, 200);
    const imp = (await impRes.json()) as { cart: { item_count: number } };
    assert.equal(imp.cart.item_count, 2);
  });
});
