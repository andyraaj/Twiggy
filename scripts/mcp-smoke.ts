/**
 * Smoke test proving a real official MCP SDK StreamableHTTPClientTransport client
 * can authenticate via /api/eval/token and execute the full Twiggy ordering lifecycle over /mcp.
 *
 * Usage:
 *   npm run mcp:smoke
 *   BASE_URL=https://your-app.onrender.com npm run mcp:smoke
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createTwiggyApp } from '../src/server/index.js';

function readJson(raw: unknown): { isError: boolean; data: Record<string, unknown> } {
  const r = raw as {
    isError?: boolean;
    structuredContent?: Record<string, unknown>;
    content?: Array<{ type: string; text?: string }>;
  };
  if (!r.isError && r.structuredContent) return { isError: false, data: r.structuredContent };
  const t = r.content?.find((c) => c.type === 'text')?.text ?? '{}';
  return { isError: Boolean(r.isError), data: JSON.parse(t) };
}

async function main() {
  let localApp: Awaited<ReturnType<typeof createTwiggyApp>> | null = null;
  let baseUrl = process.env.BASE_URL?.replace(/\/+$/, '');
  if (!baseUrl) {
    localApp = await createTwiggyApp({ inMemory: true, orderStepMs: 1500 });
    const started = await localApp.start(0);
    baseUrl = started.baseUrl;
  }

  try {
    const tokenRes = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        diet: 'veg',
        allergens: ['peanut'],
        city: 'Bengaluru',
        budget: 500,
      }),
    });
    if (!tokenRes.ok) throw new Error(`eval/token failed: ${tokenRes.status}`);
    const { token } = (await tokenRes.json()) as { token: string };

    const client = new Client({ name: 'twiggy-mcp-smoke', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    await client.connect(transport);

    const listed = await client.listTools();
    console.log('[mcp:smoke] tools:', listed.tools.map((t) => t.name).join(', '));

    const search = readJson(
      await client.callTool({ name: 'search_restaurants', arguments: { city: 'Bengaluru', veg_only: true, max_price: 300 } }),
    );
    console.log('[mcp:smoke] search_restaurants:', (search.data.results as unknown[]).length, 'matches');

    const menu = readJson(await client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R001', safe_only: true } }));
    console.log('[mcp:smoke] get_menu R001:', menu.data.safe_dishes, 'safe dishes');

    const add = readJson(await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 1 } }));
    console.log('[mcp:smoke] add_to_cart D0001 total: ₹' + (add.data.pricing as { total: number }).total);

    const trap = readJson(await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0164', quantity: 1 } }));
    console.log('[mcp:smoke] allergen trap D0164 blocked:', trap.isError, trap.data.error);

    const preview = readJson(await client.callTool({ name: 'preview_order', arguments: {} }));
    console.log('[mcp:smoke] preview_order id:', preview.data.confirmation_id);

    const placed = readJson(
      await client.callTool({ name: 'place_order', arguments: { confirmation_id: preview.data.confirmation_id } }),
    );
    console.log('[mcp:smoke] place_order:', placed.data.order_id, placed.data.status);

    const tracked = readJson(await client.callTool({ name: 'track_order', arguments: { order_id: placed.data.order_id } }));
    console.log('[mcp:smoke] track_order:', tracked.data.status);

    const cancelled = readJson(
      await client.callTool({ name: 'cancel_order', arguments: { order_id: placed.data.order_id, reason: 'Smoke test cleanup' } }),
    );
    console.log('[mcp:smoke] cancel_order:', cancelled.data.status);

    await client.close();
    await transport.close();
    console.log('[mcp:smoke] PASS');
  } finally {
    if (localApp) await localApp.close();
  }
}

main().catch((err) => {
  console.error('[mcp:smoke] FAIL:', err);
  process.exit(1);
});
