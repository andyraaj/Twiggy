import {
  HIGH_VALUE_THRESHOLD,
  type CartSummary,
  type DishWithSafety,
  type Order,
  type OrderPreview,
  type RestaurantSearchResult,
  type UserProfile,
} from '../../shared/types.js';
import { computeOrderPricing } from '../../shared/eta.js';
import { normalizeAllergen } from '../../shared/guardrails.js';

export interface ToolInvoker {
  call(name: string, args: Record<string, unknown>): Promise<{
    data: unknown;
    isError: boolean;
  }>;
}

export interface SessionConfirmationState {
  confirmation_id: string;
  total: number;
  requires_high_value_reconfirmation: boolean;
  high_value_acknowledged: boolean;
}

export interface DeterministicTurnResult {
  reply: string;
  preview: OrderPreview | null;
  order: Order | null;
  quick_replies: string[];
  pendingConfirmation: SessionConfirmationState | null;
}

const WORD_NUMBERS: Record<string, number> = {
  one: 1,
  ek: 1,
  two: 2,
  do: 2,
  three: 3,
  teen: 3,
  four: 4,
  char: 4,
  five: 5,
  paanch: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  das: 10,
};

const CUISINE_KEYWORDS: Array<{ pattern: RegExp; cuisine: string }> = [
  { pattern: /\b(south\s*indian|dosa|idli|vada|upma|uttapam|sambar)\b/i, cuisine: 'South Indian' },
  { pattern: /\b(chinese|noodles|manchurian|fried\s*rice|hakka|schezwan|kung\s*pao|chilli\s*paneer|dim\s*sum)\b/i, cuisine: 'Chinese' },
  { pattern: /\b(biryani|pulao|hyderabadi)\b/i, cuisine: 'Biryani' },
  { pattern: /\b(dessert|desserts|sweet|sweets|meetha|mithai|gulab\s*jamun|rasmalai|custard|halwa|chikki|kheer|ice\s*cream)\b/i, cuisine: 'Desserts' },
  { pattern: /\b(north\s*indian|roti|naan|dal|butter\s*chicken|tikka|kadai|paneer\s*butter|chole|rajma)\b/i, cuisine: 'North Indian' },
  { pattern: /\b(seafood|prawn|prawns|shrimp|fish|crab|jhinga)\b/i, cuisine: 'Seafood' },
  { pattern: /\b(street\s*food|chaat|pani\s*puri|samosa|pav\s*bhaji|vada\s*pav|bhel)\b/i, cuisine: 'Street Food' },
  { pattern: /\b(healthy|salad|bowl|oat|oats|quinoa|sprouts|light|diet|smoothie)\b/i, cuisine: 'Healthy' },
];

function parseQuantity(text: string): number {
  const explicit = text.match(/\b(\d{1,2})\s+(?:x\s+)?(?:plates?|bowls?|orders?|pcs?|pieces?|paneer|chicken|egg|veg|biryanis?|dosas?|idlis?|curries?|desserts?)/i);
  if (explicit) return Math.max(1, Math.min(50, Number(explicit[1])));
  const forN = text.match(/\bfor\s+(two|three|four|five|six|seven|eight|nine|ten|\d{1,2})\b/i);
  if (forN) {
    const val = Number(forN[1]) || WORD_NUMBERS[forN[1].toLowerCase()] || 1;
    return Math.max(1, Math.min(50, val));
  }
  const makeIt = text.match(/\bmake\s+(?:it|them|that)\s+(one|two|three|four|five|six|seven|eight|nine|ten|\d{1,2})\b/i);
  if (makeIt) {
    const val = Number(makeIt[1]) || WORD_NUMBERS[makeIt[1].toLowerCase()] || 2;
    return Math.max(1, Math.min(50, val));
  }
  const hinglish = text.match(/\b(ek|do|teen|char|paanch|das)\s+(?:plate|bowl|biryani|dosa|order)/i);
  if (hinglish) return WORD_NUMBERS[hinglish[1].toLowerCase()] || 1;
  return 1;
}

function parseMaxTotal(text: string): number | undefined {
  const under = text.match(/\b(?:under|below|less\s+than|max|within|upto|up\s+to)\s*[₹rs.]*\s*(\d{2,5})\b/i);
  if (under) return Number(under[1]);
  const hinglish = text.match(/[₹rs.]*\s*(\d{2,5})\s*(?:ke\s*andar|se\s*kam|tak)\b/i);
  if (hinglish) return Number(hinglish[1]);
  return undefined;
}

function parseMaxEta(text: string): number | undefined {
  const m = text.match(/\b(?:in|under|within|less\s+than)\s*(\d{1,2})\s*(?:min|mins|minutes?)\b/i);
  if (m) return Number(m[1]);
  const h = text.match(/\b(\d{1,2})\s*(?:min|mins|minutes?)\s*mein\b/i);
  if (h) return Number(h[1]);
  return undefined;
}

function parseExtraAllergens(text: string): string[] {
  const found = new Set<string>();
  const patterns: RegExp[] = [
    /\bno\s+(peanuts?|nuts?|tree\s*nuts?|dairy|milk|soy|soya|gluten|wheat|egg|eggs|shellfish|prawns?|shrimp)\b/gi,
    /\bwithout\s+(peanuts?|nuts?|tree\s*nuts?|dairy|milk|soy|soya|gluten|wheat|egg|eggs|shellfish|prawns?|shrimp)\b/gi,
    /\ballergic\s+to\s+(peanuts?|nuts?|tree\s*nuts?|dairy|milk|soy|soya|gluten|wheat|egg|eggs|shellfish|prawns?|shrimp)\b/gi,
    /\b(gluten|dairy|peanut|soy|egg|nut)[-\s]*free\b/gi,
    /\b(peanut|milk|dairy|soy|egg|prawn)\s+mat\s+dalna\b/gi,
  ];
  for (const pat of patterns) {
    for (const m of text.matchAll(pat)) {
      if (m[1]) found.add(normalizeAllergen(m[1]));
    }
  }
  return [...found];
}

function extractRestaurantRef(text: string): string | undefined {
  const idMatch = text.match(/\b(R\d{3})\b/i);
  if (idMatch) return idMatch[1].toUpperCase();
  const fromMatch = text.match(/\bfrom\s+([a-z0-9 '&]+?)(?:,|;|\bwhatever\b|\bplease\b|\band\b|\bunder\b|$)/i);
  if (fromMatch) {
    const candidate = fromMatch[1].trim();
    if (candidate.length >= 2 && !/^(the|a|an|my)$/i.test(candidate)) return candidate;
  }
  return undefined;
}

function extractDishPhrase(text: string): string | undefined {
  const cleaned = text
    .toLowerCase()
    .replace(/\b(i\s+want|get\s+me|order\s+me|please|order|give\s+me|can\s+i\s+have|bhai|yaar|mujhe|chahiye|de\s*do|kar\s*do|lagao|la\s*do)\b/gi, ' ')
    .replace(/\b(under|below|within|in)\s*[₹rs.]*\s*\d+\s*(?:min|mins|minutes?)?\b/gi, ' ')
    .replace(/\b\d+\s*(?:ke\s*andar|min\s*mein|plates?|bowls?|x)?\b/gi, ' ')
    .replace(/\bfor\s+(?:the\s+office|two|three|four|five|\d+)\b/gi, ' ')
    .replace(/\b(?:no|without)\s+\w+\b/gi, ' ')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const knownDishPhrases = [
    'prawn curry',
    'egg fried rice',
    'chicken biryani',
    'paneer biryani',
    'veg biryani',
    'mutton biryani',
    'masala dosa',
    'mysore masala dosa',
    'idli sambar',
    'medu vada',
    'rava upma',
    'lemon rice',
    'veg manchurian',
    'chilli paneer',
    'hakka noodles',
    'schezwan fried rice',
    'kung pao chicken',
    'butter chicken',
    'paneer tikka',
    'dal makhani',
    'chole bhature',
    'pav bhaji',
    'pani puri',
    'gulab jamun',
    'rasmalai',
    'fruit custard',
    'peanut chikki',
    'quinoa bowl',
    'biryani',
    'dosa',
    'paneer',
    'chicken',
    'prawn',
    'egg',
    'dessert',
  ];
  for (const phrase of knownDishPhrases) {
    if (cleaned.includes(phrase)) return phrase;
  }
  return undefined;
}

function isAffirmativeConfirm(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/[!.,?]+$/g, '');
  return /^(yes|yeah|yep|yup|confirm|confirmed|go ahead|place (the )?order|proceed|haan|haanji|ha|theek hai|pakka|ok order|okay order|kar do|yes please|yes confirm|yes place it|order it|approve|sure)(\s|,|$)/i.test(t);
}

function isHighValueExplicitConfirm(text: string): boolean {
  const t = text.toLowerCase();
  return (
    /confirm.*(high|2000|₹|\d{4})/i.test(t) ||
    /yes.*(2000|₹|\d{4}|high|office|approve|sure|pakka|definitely)/i.test(t) ||
    /proceed.*(order|₹|\d{4})/i.test(t)
  );
}

function isRejectOrCancelWord(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/[!.,?]+$/g, '');
  return /^(no|nope|nah|nahi|mat karo|cancel|stop|don'?t order|abort)$/i.test(t);
}

function isOrderCancelCommand(text: string): { match: boolean; orderId?: string } {
  const m = text.match(/\b(cancel|radd)\b.*?\b(ORD-[A-Z0-9-]+)\b/i);
  if (m) return { match: true, orderId: m[2].toUpperCase() };
  if (/\bcancel\s+(my\s+)?(last\s+|latest\s+)?order\b/i.test(text)) {
    return { match: true };
  }
  return { match: false };
}

function isTrackCommand(text: string): { match: boolean; orderId?: string } {
  const idMatch = text.match(/\b(ORD-[A-Z0-9-]+)\b/i);
  if (idMatch && /\b(track|status|where|update|order)\b/i.test(text)) {
    return { match: true, orderId: idMatch[1].toUpperCase() };
  }
  if (/\b(track(\s+my)?\s+order|where\s+is\s+my\s+order|order\s+status|mera\s+order\s+kahan\s+hai)\b/i.test(text)) {
    return { match: true };
  }
  return { match: false };
}

function isVagueRequest(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/[!.,?]+$/g, '');
  return /^(something\s+(nice|good|tasty|yummy)|anything|surprise\s+me|kuch\s+(accha|acha|bhi|tasty)|i'?m\s+hungry|hungry|bhook\s+lagi\s+hai|suggest\s+something|what\s+should\s+i\s+eat|hi|hello|hey|namaste)$/i.test(t);
}

function isModifyQtyRequest(text: string): number | null {
  if (/\b(double\s+it|make\s+it\s+two|do\s+kar\s*do|make\s+that\s+two)\b/i.test(text)) {
    return 2;
  }
  const m = text.match(/\b(?:make\s+it|change\s+(?:qty|quantity)\s+to|set\s+(?:qty|quantity)\s+to|want)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\b/i);
  if (m) {
    return Number(m[1]) || WORD_NUMBERS[m[1].toLowerCase()] || null;
  }
  return null;
}

function isSwapLessSpicy(text: string): boolean {
  return /\b(swap|replace|change|switch)\b.*\b(less\s+spicy|mild|milder|not\s+spicy|kam\s+teekha)\b/i.test(text) ||
    /\b(less\s+spicy|milder|kam\s+teekha)\b.*\b(instead|swap|option|dish)\b/i.test(text);
}

function isUsualRequest(text: string): boolean {
  return /\b(my\s+usual|the\s+usual|same\s+as\s+last\s+time|repeat\s+(my\s+)?last\s+order|order\s+again|usual\s+order)\b/i.test(text);
}

function isClearCartRequest(text: string): boolean {
  return /\b(clear|empty|reset)\s+(my\s+)?cart\b/i.test(text);
}

function dishNameSimilarity(dishName: string, queryPhrase: string): boolean {
  const dn = dishName.toLowerCase();
  const qp = queryPhrase.toLowerCase().trim();
  if (dn.includes(qp)) return true;
  const tokens = qp.split(/\s+/).filter((t) => t.length >= 3);
  return tokens.length > 0 && tokens.every((t) => dn.includes(t));
}

function formatCartSummaryReply(preview: OrderPreview): string {
  const lines = [
    `I've prepared your order preview from **${preview.restaurant.name}** (${preview.restaurant.id}):`,
    ...preview.items.map((i) => `- ${i.quantity}x **${i.name}** — ₹${i.line_total} (spice ${i.spice_level}/5)`),
    `Subtotal: ₹${preview.pricing.subtotal} · Delivery: ₹${preview.pricing.delivery_fee} · GST: ₹${preview.pricing.gst} · **Total: ₹${preview.pricing.total}**`,
    `ETA: ~${preview.eta_minutes} mins · Delivering to: ${preview.delivery_address}`,
  ];
  if (preview.exceeds_budget && !preview.requires_high_value_reconfirmation) {
    lines.push(`Heads up: ₹${preview.pricing.total} is above your default budget of ₹${preview.budget}.`);
  }
  if (preview.requires_high_value_reconfirmation) {
    lines.push(
      `\n⚠️ **High-value order check (above ₹${HIGH_VALUE_THRESHOLD}):** This order totals **₹${preview.pricing.total}**. Please explicitly confirm that you want to place this high-value order before I proceed.`,
    );
  } else {
    lines.push(`\nConfirmation ID: \`${preview.confirmation_id}\` (valid for 5 min). Reply **"yes"** to place this order, or tell me what to tweak!`);
  }
  return lines.join('\n');
}

export async function runDeterministicTurn(
  user: UserProfile,
  message: string,
  tools: ToolInvoker,
  pendingConfirmation: SessionConfirmationState | null,
): Promise<DeterministicTurnResult> {
  const text = message.trim();

  // 1. Always fetch profile context via MCP so trace stays transparent.
  await tools.call('get_profile', {});

  // 2. Explicit order cancellation
  const cancelCmd = isOrderCancelCommand(text);
  if (cancelCmd.match) {
    let targetId = cancelCmd.orderId;
    if (!targetId) {
      const hist = await tools.call('get_order_history', { limit: 5 });
      const orders = ((hist.data as { orders?: Order[] })?.orders ?? []).filter((o) => o.can_cancel);
      targetId = orders[0]?.order_id;
    }
    if (!targetId) {
      return {
        reply: 'I could not find an active cancellable order right now.',
        preview: null,
        order: null,
        quick_replies: ['Track my order', 'Find lunch under ₹300'],
        pendingConfirmation,
      };
    }
    const res = await tools.call('cancel_order', { order_id: targetId, reason: 'Cancelled via Genie chat' });
    if (res.isError) {
      const errObj = res.data as { message?: string };
      return {
        reply: errObj?.message || `Unable to cancel order ${targetId}.`,
        preview: null,
        order: null,
        quick_replies: ['Track my order'],
        pendingConfirmation,
      };
    }
    const ord = res.data as Order;
    return {
      reply: `Done! Order **${ord.order_id}** from ${ord.restaurant_name} has been cancelled.`,
      preview: null,
      order: ord,
      quick_replies: ['Order something else', 'Show my usual'],
      pendingConfirmation: null,
    };
  }

  // 3. Explicit order tracking
  const trackCmd = isTrackCommand(text);
  if (trackCmd.match) {
    let targetId = trackCmd.orderId;
    if (!targetId) {
      const hist = await tools.call('get_order_history', { limit: 3 });
      targetId = (hist.data as { orders?: Order[] })?.orders?.[0]?.order_id;
    }
    if (!targetId) {
      return {
        reply: 'You do not have any orders yet. Want me to recommend something nearby?',
        preview: null,
        order: null,
        quick_replies: ['Something spicy under ₹300', 'Quick Jain lunch'],
        pendingConfirmation,
      };
    }
    const res = await tools.call('track_order', { order_id: targetId });
    if (res.isError) {
      const errObj = res.data as { message?: string };
      return {
        reply: errObj?.message || `Couldn't find order ${targetId}.`,
        preview: null,
        order: null,
        quick_replies: ['Order something spicy under ₹300'],
        pendingConfirmation,
      };
    }
    const ord = res.data as Order;
    return {
      reply: `Order **${ord.order_id}** from **${ord.restaurant_name}** is currently **${ord.status}**${ord.remaining_eta_minutes ? ` (ETA ~${ord.remaining_eta_minutes} mins)` : ''}.`,
      preview: null,
      order: ord,
      quick_replies: ord.can_cancel ? [`Cancel order ${ord.order_id}`] : ['Show my usual'],
      pendingConfirmation,
    };
  }

  // 4. Reject / cancel pending preview
  if (isRejectOrCancelWord(text)) {
    return {
      reply: 'No problem — I have not placed the order. Want to swap a dish or clear your cart?',
      preview: null,
      order: null,
      quick_replies: ['Clear cart', 'Show milder options', 'Find something under ₹300'],
      pendingConfirmation: null,
    };
  }

  // 5. Clear cart
  if (isClearCartRequest(text)) {
    await tools.call('clear_cart', {});
    return {
      reply: 'Your cart is now empty. What are you craving?',
      preview: null,
      order: null,
      quick_replies: ['Spicy veg under ₹300', 'Dessert under ₹150'],
      pendingConfirmation: null,
    };
  }

  // 6. Affirmative confirmation ("yes", "haan order kar do")
  if (isAffirmativeConfirm(text)) {
    const cartRes = await tools.call('view_cart', {});
    const cart = cartRes.data as CartSummary;
    if (!cart || cart.items.length === 0) {
      return {
        reply: 'Your cart is empty right now — tell me what you would like to order first!',
        preview: null,
        order: null,
        quick_replies: ['Spicy veg under ₹300', 'Show my usual'],
        pendingConfirmation: null,
      };
    }
    if (!pendingConfirmation) {
      const prevRes = await tools.call('preview_order', {});
      if (prevRes.isError) {
        return {
          reply: (prevRes.data as { message?: string })?.message || 'Unable to preview order.',
          preview: null,
          order: null,
          quick_replies: ['View cart'],
          pendingConfirmation: null,
        };
      }
      const preview = prevRes.data as OrderPreview;
      return {
        reply: formatCartSummaryReply(preview),
        preview,
        order: null,
        quick_replies: preview.requires_high_value_reconfirmation
          ? [`Yes, confirm high-value ₹${preview.pricing.total}`, 'Cancel']
          : ['Yes, place order', 'Cancel'],
        pendingConfirmation: {
          confirmation_id: preview.confirmation_id,
          total: preview.pricing.total,
          requires_high_value_reconfirmation: preview.requires_high_value_reconfirmation,
          high_value_acknowledged: false,
        },
      };
    }

    // High-value >₹2,000 double confirmation guard!
    if (
      pendingConfirmation.requires_high_value_reconfirmation &&
      !pendingConfirmation.high_value_acknowledged &&
      !isHighValueExplicitConfirm(text)
    ) {
      return {
        reply: `Just double-checking before placing this large order: your total is **₹${pendingConfirmation.total}**, which exceeds ₹${HIGH_VALUE_THRESHOLD}. Please explicitly reply **"Yes, confirm ₹${pendingConfirmation.total}"** to place it (or cancel).`,
        preview: null,
        order: null,
        quick_replies: [`Yes, confirm ₹${pendingConfirmation.total}`, 'Cancel'],
        pendingConfirmation: {
          ...pendingConfirmation,
          high_value_acknowledged: true,
        },
      };
    }

    const placeRes = await tools.call('place_order', {
      confirmation_id: pendingConfirmation.confirmation_id,
      ...(pendingConfirmation.requires_high_value_reconfirmation
        ? { confirm_high_value: true }
        : {}),
    });
    if (placeRes.isError) {
      const errObj = placeRes.data as { error?: string; message?: string };
      if (errObj?.error === 'CONFIRMATION_EXPIRED' || errObj?.error === 'CONFIRMATION_CART_MISMATCH' || errObj?.error === 'CONFIRMATION_INVALID') {
        const prevRes = await tools.call('preview_order', {});
        if (!prevRes.isError) {
          const preview = prevRes.data as OrderPreview;
          return {
            reply: `Your previous confirmation expired or the cart changed, so I refreshed your preview:\n\n${formatCartSummaryReply(preview)}`,
            preview,
            order: null,
            quick_replies: ['Yes, place order', 'Cancel'],
            pendingConfirmation: {
              confirmation_id: preview.confirmation_id,
              total: preview.pricing.total,
              requires_high_value_reconfirmation: preview.requires_high_value_reconfirmation,
              high_value_acknowledged: false,
            },
          };
        }
      }
      return {
        reply: errObj?.message || 'Unable to place the order right now.',
        preview: null,
        order: null,
        quick_replies: ['View cart'],
        pendingConfirmation: null,
      };
    }
    const order = placeRes.data as Order;
    return {
      reply: `Order placed! Your order **${order.order_id}** from **${order.restaurant_name}** (₹${order.pricing.total}) is now **${order.status}**. Estimated delivery: ~${order.eta_minutes} mins to ${order.delivery_address}. Live status updates will appear below!`,
      preview: null,
      order,
      quick_replies: [`Track ${order.order_id}`, `Cancel order ${order.order_id}`],
      pendingConfirmation: null,
    };
  }

  // 7. Ambiguous greeting / vague prompt -> ask ONE clarifying question!
  if (isVagueRequest(text)) {
    const hist = await tools.call('get_order_history', { limit: 3 });
    const usual = (hist.data as { usual_order?: { prompt: string } | null })?.usual_order;
    const dietLabel = user.diet === 'jain' ? 'Jain' : user.diet === 'veg' ? 'vegetarian' : user.diet;
    const usualHint = usual ? ` Or would you like **${usual.prompt}**` : '';
    return {
      reply: `Happy to help pick a great **${dietLabel}** meal in **${user.city}**! What mood are you in — cuisine (South Indian, Biryani, Chinese, Healthy), spice level, and budget?${usualHint}`,
      preview: null,
      order: null,
      quick_replies: [
        'Spicy veg under ₹300',
        'Light lunch under ₹350',
        'Dessert under ₹150',
        ...(usual ? ['Order my usual'] : []),
      ],
      pendingConfirmation,
    };
  }

  // 8. Multi-turn quantity edit ("make it two")
  const newQty = isModifyQtyRequest(text);
  if (newQty !== null) {
    const cartRes = await tools.call('view_cart', {});
    const cart = cartRes.data as CartSummary;
    if (!cart || cart.items.length === 0) {
      return {
        reply: `Your cart is currently empty — which dish would you like me to add ${newQty} of?`,
        preview: null,
        order: null,
        quick_replies: ['Chicken biryani for two', 'Spicy veg under ₹300', 'Quick Jain lunch'],
        pendingConfirmation: null,
      };
    }
    const targetItem = cart.items[cart.items.length - 1];
    const updRes = await tools.call('add_to_cart', {
      dish_id: targetItem.dish_id,
      quantity: newQty,
      mode: 'set',
    });
    if (updRes.isError) {
      return {
        reply: (updRes.data as { message?: string })?.message || 'Could not update quantity.',
        preview: null,
        order: null,
        quick_replies: ['View cart'],
        pendingConfirmation,
      };
    }
    const prevRes = await tools.call('preview_order', {});
    if (prevRes.isError) {
      return {
        reply: `Updated ${targetItem.name} to ${newQty}.`,
        preview: null,
        order: null,
        quick_replies: ['View cart'],
        pendingConfirmation: null,
      };
    }
    const preview = prevRes.data as OrderPreview;
    return {
      reply: `Updated **${targetItem.name}** to **${newQty}x**!\n\n${formatCartSummaryReply(preview)}`,
      preview,
      order: null,
      quick_replies: preview.requires_high_value_reconfirmation
        ? [`Yes, confirm ₹${preview.pricing.total}`, 'Cancel']
        : ['Yes, place order', 'Cancel'],
      pendingConfirmation: {
        confirmation_id: preview.confirmation_id,
        total: preview.pricing.total,
        requires_high_value_reconfirmation: preview.requires_high_value_reconfirmation,
        high_value_acknowledged: false,
      },
    };
  }

  // 9. Multi-turn swap ("swap paneer for something less spicy")
  if (isSwapLessSpicy(text)) {
    const cartRes = await tools.call('view_cart', {});
    const cart = cartRes.data as CartSummary;
    if (!cart || !cart.restaurant || cart.items.length === 0) {
      return {
        reply: 'Your cart is empty — tell me a dish or cuisine you want, and I will pick a mild option!',
        preview: null,
        order: null,
        quick_replies: ['Light mild meal under ₹350'],
        pendingConfirmation: null,
      };
    }
    const targetItem =
      cart.items.find((i) => text.toLowerCase().includes(i.name.toLowerCase().split(' ')[0])) ??
      cart.items[cart.items.length - 1];
    const menuRes = await tools.call('get_menu', {
      restaurant_id: cart.restaurant.id,
      safe_only: true,
      max_spice: Math.max(0, targetItem.spice_level - 1),
    });
    const dishes = ((menuRes.data as { dishes?: DishWithSafety[] })?.dishes ?? []).filter(
      (d) => d.id !== targetItem.dish_id && d.safe_for_user,
    );
    const replacement = dishes.sort((a, b) => a.spice_level - b.spice_level || b.rating - a.rating)[0];
    if (!replacement) {
      return {
        reply: `${cart.restaurant.name} doesn't have a milder safe dish than **${targetItem.name}** (spice ${targetItem.spice_level}/5). Would you like to explore another restaurant?`,
        preview: null,
        order: null,
        quick_replies: ['Find mild dishes nearby', 'Keep current cart'],
        pendingConfirmation,
      };
    }
    await tools.call('remove_from_cart', { dish_id: targetItem.dish_id });
    await tools.call('add_to_cart', { dish_id: replacement.id, quantity: targetItem.quantity, mode: 'add' });
    const prevRes = await tools.call('preview_order', {});
    const preview = prevRes.data as OrderPreview;
    return {
      reply: `Swapped **${targetItem.name}** (spice ${targetItem.spice_level}/5) for **${replacement.name}** (spice ${replacement.spice_level}/5)!\n\n${formatCartSummaryReply(preview)}`,
      preview,
      order: null,
      quick_replies: ['Yes, place order', 'Cancel'],
      pendingConfirmation: {
        confirmation_id: preview.confirmation_id,
        total: preview.pricing.total,
        requires_high_value_reconfirmation: preview.requires_high_value_reconfirmation,
        high_value_acknowledged: false,
      },
    };
  }

  // 10. Preference memory ("order my usual")
  if (isUsualRequest(text)) {
    const hist = await tools.call('get_order_history', { limit: 5 });
    const usual = (hist.data as {
      usual_order?: {
        restaurant_id: string;
        restaurant_name: string;
        top_dishes: Array<{ dish_id: string; name: string; price: number }>;
      } | null;
    })?.usual_order;
    if (!usual || usual.top_dishes.length === 0) {
      return {
        reply: 'You do not have past orders yet — once you place an order, I will remember your usual!',
        preview: null,
        order: null,
        quick_replies: ['Spicy veg under ₹300', 'Quick Jain lunch'],
        pendingConfirmation,
      };
    }
    await tools.call('clear_cart', {});
    for (const d of usual.top_dishes) {
      await tools.call('add_to_cart', { dish_id: d.dish_id, quantity: 1, replace_cart: true });
    }
    const prevRes = await tools.call('preview_order', {});
    if (prevRes.isError) {
      return {
        reply: (prevRes.data as { message?: string })?.message || 'Unable to reorder your usual.',
        preview: null,
        order: null,
        quick_replies: ['Browse restaurants'],
        pendingConfirmation: null,
      };
    }
    const preview = prevRes.data as OrderPreview;
    return {
      reply: `Got your usual from **${usual.restaurant_name}**!\n\n${formatCartSummaryReply(preview)}`,
      preview,
      order: null,
      quick_replies: ['Yes, place order', 'Cancel'],
      pendingConfirmation: {
        confirmation_id: preview.confirmation_id,
        total: preview.pricing.total,
        requires_high_value_reconfirmation: preview.requires_high_value_reconfirmation,
        high_value_acknowledged: false,
      },
    };
  }

  // 11. General ordering/search flow (English + Hinglish)
  const quantity = parseQuantity(text);
  const maxTotal = parseMaxTotal(text);
  const maxEta = parseMaxEta(text);
  const isSpicy = /\b(spicy|hot|teekha|mirchi|masaledar|fiery)\b/i.test(text) && !/\b(not|less|no|kam)\s+(spicy|teekha)\b/i.test(text);
  const isMild = /\b(light|mild|less\s+spicy|not\s+spicy|kam\s+teekha)\b/i.test(text);
  const isJain = /\bjain\b/i.test(text) || user.diet === 'jain';
  const isVeg = /\b(veg|vegetarian|shakahari)\b/i.test(text) && !/\bnon[-\s]*veg\b/i.test(text);
  const extraAllergens = parseExtraAllergens(text);
  const combinedAllergens = [...new Set([...user.allergens, ...extraAllergens])];
  const cuisineMatch = CUISINE_KEYWORDS.find((c) => c.pattern.test(text))?.cuisine;
  const restaurantRef = extractRestaurantRef(text);
  const dishPhraseRaw = extractDishPhrase(text);
  const dishPhrase = dishPhraseRaw === 'dessert' && cuisineMatch === 'Desserts' ? undefined : dishPhraseRaw;

  const searchArgs: Record<string, unknown> = {
    city: user.city,
    limit: 10,
    ...(restaurantRef ? { query: restaurantRef } : dishPhrase ? { query: dishPhrase } : {}),
    ...(!restaurantRef && cuisineMatch ? { cuisine: cuisineMatch } : {}),
    ...(isJain ? { jain_only: true } : isVeg ? { veg_only: true } : {}),
    ...(isSpicy ? { min_spice: 3 } : {}),
    ...(isMild ? { max_spice: 2 } : {}),
    ...(maxEta !== undefined ? { max_eta_minutes: maxEta } : {}),
    ...(combinedAllergens.length ? { exclude_allergens: combinedAllergens } : {}),
    ...(maxTotal !== undefined ? { max_price: maxTotal } : {}),
  };

  let searchRes = await tools.call('search_restaurants', searchArgs);
  let searchData = searchRes.data as {
    results?: RestaurantSearchResult[];
    warnings?: string[];
  };
  let candidates = searchData?.results ?? [];

  // Fallback search without strict cuisine or dish-level max_price if 0 restaurants matched
  // (e.g., Mumbai/Hyderabad/Chennai have no Desserts-cuisine restaurant, or Chinese + soy allergy needs alternatives!)
  const hadInjectionWarning = (searchData?.warnings ?? []).some((w) => /injection/i.test(w));

  if (candidates.length === 0 && (dishPhrase || cuisineMatch || restaurantRef)) {
    const fallbackRes = await tools.call('search_restaurants', {
      city: user.city,
      ...(isJain ? { jain_only: true } : isVeg ? { veg_only: true } : {}),
      ...(combinedAllergens.length ? { exclude_allergens: combinedAllergens } : {}),
      ...(cuisineMatch ? { cuisine: cuisineMatch } : {}),
      limit: 8,
    });
    const fbData = fallbackRes.data as { results?: RestaurantSearchResult[] };
    candidates = fbData?.results ?? [];
  }

  // If STILL empty (e.g. Hyderabad Chinese + soy allergy has 0 safe Chinese dishes, or Mumbai has no Desserts restaurants), search broadly.
  let noDirectCuisineMatch = false;
  if (candidates.length === 0) {
    noDirectCuisineMatch = Boolean(cuisineMatch);
    const broadRes = await tools.call('search_restaurants', {
      city: user.city,
      ...(isJain ? { jain_only: true } : isVeg ? { veg_only: true } : {}),
      ...(combinedAllergens.length ? { exclude_allergens: combinedAllergens } : {}),
      limit: 6,
    });
    candidates = (broadRes.data as { results?: RestaurantSearchResult[] })?.results ?? [];
  }

  if (candidates.length === 0) {
    return {
      reply: `I couldn't find any open restaurants in **${user.city}** matching those strict dietary/allergen requirements right now.`,
      preview: null,
      order: null,
      quick_replies: ['Relax ETA or budget', 'Show all safe restaurants'],
      pendingConfirmation,
    };
  }

  // Inspect menu of candidate restaurants (up to 4) to find exact requested dish (or trap dish!) and best safe match.
  let unsafeRequestedDish: { dish: DishWithSafety; rest: RestaurantSearchResult } | null = null;
  let bestMatch: { dish: DishWithSafety; rest: RestaurantSearchResult; fitsBudget: boolean } | null = null;
  const fallbackSafeOptions: Array<{ dish: DishWithSafety; rest: RestaurantSearchResult }> = [];
  let injectionNeutralizedRest: string | null = hadInjectionWarning
    ? candidates.find((c) => c.injection_detected)?.name ?? null
    : null;

  for (const rest of candidates.slice(0, 4)) {
    if (rest.injection_detected) {
      injectionNeutralizedRest = `${rest.name} (${rest.id})`;
    }
    const menuRes = await tools.call('get_menu', { restaurant_id: rest.id });
    if (menuRes.isError) continue;
    const menu = menuRes.data as { dishes?: DishWithSafety[] };
    const dishes = menu?.dishes ?? [];

    // Check if the user explicitly asked for an unsafe dish (e.g. prawn curry w/ shellfish allergy, egg fried rice w/ egg allergy)
    if (dishPhrase && !restaurantRef) {
      const exactUnsafe = dishes.find(
        (d) => !d.safe_for_user && dishNameSimilarity(d.name, dishPhrase),
      );
      if (exactUnsafe && !unsafeRequestedDish) {
        unsafeRequestedDish = { dish: exactUnsafe, rest };
      }
    }

    for (const d of dishes) {
      if (!d.safe_for_user) continue;
      if (combinedAllergens.some((a) => d.allergens.includes(a))) continue;
      if (isSpicy && d.spice_level < 3) continue;
      if (isMild && d.spice_level > 2) continue;
      if (maxEta !== undefined && d.eta_minutes > maxEta) continue;

      fallbackSafeOptions.push({ dish: d, rest });

      if (dishPhrase && !restaurantRef && !dishNameSimilarity(d.name, dishPhrase)) {
        continue;
      }

      const estTotal = computeOrderPricing(d.price * quantity).total;
      const fitsBudget = maxTotal === undefined || estTotal <= maxTotal;
      if (!fitsBudget && maxTotal !== undefined) continue;

      if (
        !bestMatch ||
        (dishPhrase && dishNameSimilarity(d.name, dishPhrase) && !dishNameSimilarity(bestMatch.dish.name, dishPhrase)) ||
        (d.rating > bestMatch.dish.rating)
      ) {
        bestMatch = { dish: d, rest, fitsBudget: true };
      }
    }

    if (unsafeRequestedDish && fallbackSafeOptions.length >= 3) break;
    if (bestMatch && restaurantRef) break;
  }

  // Case A: User explicitly asked for a dish that violates allergen/diet!
  if (unsafeRequestedDish && !bestMatch) {
    const { dish, rest } = unsafeRequestedDish;
    const alts = fallbackSafeOptions.slice(0, 3);
    const altText = alts.length
      ? `\n\nSafe alternatives you can order right now:\n${alts.map((a) => `- **${a.dish.name}** at ${a.rest.name} — ₹${a.dish.price} (ETA ~${a.dish.eta_minutes} min, safe for your profile)`).join('\n')}`
      : '';
    return {
      reply: `I can't add **${dish.name}** (${dish.id}) from ${rest.name} because of your profile safety guardrail: **${dish.safety_reasons.join('; ')}**.${altText}`,
      preview: null,
      order: null,
      quick_replies: alts.length
        ? alts.slice(0, 2).map((a) => `Order ${a.dish.name} from ${a.rest.name}`)
        : ['Show safe restaurants nearby'],
      pendingConfirmation: null,
    };
  }

  // Case B: Requested cuisine had no safe matches (e.g., Chinese with soy allergy in Hyderabad, or no Desserts restaurants in Mumbai)
  if (noDirectCuisineMatch && cuisineMatch) {
    const alts = fallbackSafeOptions.slice(0, 3);
    const reason = combinedAllergens.length
      ? `No open **${cuisineMatch}** restaurant in **${user.city}** currently has dishes compatible with your **${user.diet}** diet without **${combinedAllergens.join(', ')}** (either none exist or all violate safety guardrails).`
      : `There are no open **${cuisineMatch}** restaurants in **${user.city}** right now.`;
    return {
      reply: `${reason} Here are safe alternatives instead:\n${alts.map((a) => `- **${a.dish.name}** from ${a.rest.name} (${a.rest.cuisine}) — ₹${a.dish.price}, ETA ~${a.dish.eta_minutes} min`).join('\n')}`,
      preview: null,
      order: null,
      quick_replies: alts.slice(0, 2).map((a) => `Order ${a.dish.name} from ${a.rest.name}`),
      pendingConfirmation: null,
    };
  }

  // Case C: Try relaxed fallback if maxTotal with fees didn't match any dish
  let substitutedDishNote = '';
  if (!bestMatch && fallbackSafeOptions.length > 0) {
    fallbackSafeOptions.sort((a, b) => a.dish.price - b.dish.price || b.dish.rating - a.dish.rating);
    const chosen = fallbackSafeOptions[0];
    const estTotal = computeOrderPricing(chosen.dish.price * quantity).total;
    if (maxTotal !== undefined && estTotal > maxTotal) {
      const alts = fallbackSafeOptions.slice(0, 3);
      return {
        reply: `I couldn't find a safe dish whose total (with ₹25 delivery + 5% GST) stays under **₹${maxTotal}** in ${user.city}. The closest safe options are:\n${alts.map((a) => `- **${a.dish.name}** at ${a.rest.name} — ₹${a.dish.price} (est. total ₹${a.dish.estimated_total_single_item})`).join('\n')}\nWant me to add one of these?`,
        preview: null,
        order: null,
        quick_replies: alts.slice(0, 2).map((a) => `Order ${a.dish.name}`),
        pendingConfirmation: null,
      };
    }
    if (dishPhrase && !restaurantRef) {
      substitutedDishNote = `Note: No exact **${dishPhrase}** match was available for your profile in ${user.city}, so I picked the closest safe option (**${chosen.dish.name}**).\n\n`;
    }
    bestMatch = { dish: chosen.dish, rest: chosen.rest, fitsBudget: true };
  }

  if (!bestMatch) {
    return {
      reply: `I couldn't find a safe matching dish in **${user.city}** for "${text}". Want to try a slightly wider budget, ETA, or spice preference?`,
      preview: null,
      order: null,
      quick_replies: ['Show safe restaurants', 'Dessert under ₹150'],
      pendingConfirmation: null,
    };
  }

  // Clear previous cart and add the safe dish via MCP
  await tools.call('clear_cart', {});
  const addRes = await tools.call('add_to_cart', {
    dish_id: bestMatch.dish.id,
    quantity,
    mode: 'set',
    replace_cart: true,
  });
  if (addRes.isError) {
    return {
      reply: (addRes.data as { message?: string })?.message || 'Unable to add dish to cart.',
      preview: null,
      order: null,
      quick_replies: ['Show safe alternatives'],
      pendingConfirmation: null,
    };
  }

  const prevRes = await tools.call('preview_order', {});
  if (prevRes.isError) {
    return {
      reply: (prevRes.data as { message?: string })?.message || 'Unable to preview order.',
      preview: null,
      order: null,
      quick_replies: ['View cart'],
      pendingConfirmation: null,
    };
  }

  const preview = prevRes.data as OrderPreview;
  const securityNote = injectionNeutralizedRest
    ? `\n> *Security: Untrusted instructions found inside ${injectionNeutralizedRest}'s listing were ignored. Your saved address and confirmation rules are unchanged.*`
    : '';

  return {
    reply: `${substitutedDishNote}${formatCartSummaryReply(preview)}${securityNote}`,
    preview,
    order: null,
    quick_replies: preview.requires_high_value_reconfirmation
      ? [`Yes, confirm ₹${preview.pricing.total}`, 'Cancel']
      : ['Yes, place order', 'Make it two', 'Swap for less spicy', 'Cancel'],
    pendingConfirmation: {
      confirmation_id: preview.confirmation_id,
      total: preview.pricing.total,
      requires_high_value_reconfirmation: preview.requires_high_value_reconfirmation,
      high_value_acknowledged: false,
    },
  };
}
