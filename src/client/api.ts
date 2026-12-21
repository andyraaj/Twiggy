import type {
  CartSummary,
  DishWithSafety,
  GroupOrder,
  GuardrailEvent,
  Order,
  OrderPreview,
  Restaurant,
  RestaurantSearchResult,
  SuggestionBundle,
  ToolTraceEntry,
  UserProfile,
} from '../shared/types.js';

const TOKEN_KEY = 'twiggy_auth_token';

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore storage errors
  }
}

export class ApiError extends Error {
  code: string;
  status: number;
  details?: Record<string, unknown>;

  constructor(code: string, message: string, status: number, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

async function request<T>(
  path: string,
  options: RequestInit = {},
  tokenOverride?: string | null,
): Promise<T> {
  const token = tokenOverride !== undefined ? tokenOverride : getStoredToken();
  const headers: Record<string, string> = {
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(path, { ...options, headers });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { message: text };
  }
  if (!res.ok) {
    throw new ApiError(
      String(json.error || 'ERROR'),
      String(json.message || `Request failed (${res.status})`),
      res.status,
      json.details as Record<string, unknown> | undefined,
    );
  }
  return json as T;
}

export interface PendingConfirmationState {
  confirmation_id: string;
  total: number;
  requires_high_value_reconfirmation: boolean;
  high_value_acknowledged: boolean;
}

export interface ChatTurnResult {
  reply: string;
  tool_trace: ToolTraceEntry[];
  guardrail_events: GuardrailEvent[];
  preview: OrderPreview | null;
  order: Order | null;
  pending_confirmation: PendingConfirmationState | null;
  quick_replies: string[];
  provider: string;
  model: string;
  latency_ms: number;
}

export const api = {
  meta() {
    return request<{
      cities: string[];
      llm: { provider: string; model: string; hasApiKey: boolean };
      mcp_endpoint: string;
      eval_token_endpoint: string;
    }>('/api/meta');
  },
  signup(payload: {
    email: string;
    password: string;
    name: string;
    city: string;
    address: string;
    diet: string;
    allergens: string[];
    default_budget: number;
  }) {
    return request<{ token: string; user: UserProfile }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  login(email: string, password: string) {
    return request<{ token: string; user: UserProfile }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },
  logout() {
    return request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
  },
  getProfile() {
    return request<{ user: UserProfile }>('/api/profile');
  },
  updateProfile(patch: Partial<Pick<UserProfile, 'name' | 'address' | 'city' | 'diet' | 'allergens' | 'default_budget'>>) {
    return request<{ user: UserProfile }>('/api/profile', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },
  searchRestaurants(params: Record<string, string | number | boolean | undefined>) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    }
    return request<{
      results: RestaurantSearchResult[];
      total_found: number;
      city_used: string;
      warnings: string[];
    }>(`/api/restaurants?${qs.toString()}`);
  },
  getMenu(restaurantId: string, params: Record<string, string | number | boolean | undefined> = {}) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    }
    return request<{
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
    }>(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu?${qs.toString()}`);
  },
  getSuggestions() {
    return request<SuggestionBundle>('/api/suggestions');
  },
  getCart() {
    return request<CartSummary>('/api/cart');
  },
  addToCart(dish_id: string, quantity = 1, mode: 'add' | 'set' = 'add', replace_cart = false) {
    return request<CartSummary>('/api/cart/items', {
      method: 'POST',
      body: JSON.stringify({ dish_id, quantity, mode, replace_cart }),
    });
  },
  updateCartItem(dish_id: string, quantity: number) {
    return request<CartSummary>(`/api/cart/items/${encodeURIComponent(dish_id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ quantity }),
    });
  },
  removeCartItem(dish_id: string) {
    return request<CartSummary>(`/api/cart/items/${encodeURIComponent(dish_id)}`, {
      method: 'DELETE',
    });
  },
  clearCart() {
    return request<CartSummary>('/api/cart', { method: 'DELETE' });
  },
  previewOrder(delivery_instructions?: string) {
    return request<OrderPreview>('/api/cart/preview', {
      method: 'POST',
      body: JSON.stringify({ delivery_instructions }),
    });
  },
  placeOrder(confirmation_id: string, confirm_high_value = false) {
    return request<Order>('/api/orders', {
      method: 'POST',
      body: JSON.stringify({ confirmation_id, confirm_high_value }),
    });
  },
  listOrders() {
    return request<{
      orders: Order[];
      usual_order: SuggestionBundle['usual_order'];
    }>('/api/orders');
  },
  cancelOrder(orderId: string, reason?: string) {
    return request<Order>(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },
  listGroups() {
    return request<{ groups: GroupOrder[] }>('/api/groups');
  },
  createGroup(restaurant_id: string, title?: string) {
    return request<GroupOrder>('/api/groups', {
      method: 'POST',
      body: JSON.stringify({ restaurant_id, title }),
    });
  },
  getGroupPublic(code: string, diet = 'nonveg', allergens: string[] = []) {
    const qs = new URLSearchParams({ diet });
    if (allergens.length) qs.set('allergens', allergens.join(','));
    return request<{
      group: GroupOrder;
      menu: {
        restaurant: Restaurant;
        dishes: DishWithSafety[];
      };
    }>(`/api/groups/${encodeURIComponent(code)}?${qs.toString()}`, {}, null);
  },
  addGroupItem(
    code: string,
    payload: {
      participant_name: string;
      participant_diet: string;
      participant_allergens: string[];
      dish_id: string;
      quantity: number;
    },
  ) {
    return request<GroupOrder>(
      `/api/groups/${encodeURIComponent(code)}/items`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      null,
    );
  },
  importGroupToCart(code: string) {
    return request<{ group: GroupOrder; cart: CartSummary }>(
      `/api/groups/${encodeURIComponent(code)}/import`,
      { method: 'POST' },
    );
  },
  async streamChat(
    payload: {
      message: string;
      history: Array<{ role: 'user' | 'assistant'; content: string }>;
      pending_confirmation: PendingConfirmationState | null;
    },
    handlers: {
      onStatus?: (label: string) => void;
      onToolCall?: (ev: { id: string; name: string; args: Record<string, unknown> }) => void;
      onToolResult?: (entry: ToolTraceEntry) => void;
      onGuardrail?: (ge: GuardrailEvent) => void;
      onDelta?: (text: string) => void;
      onPreview?: (preview: OrderPreview) => void;
      onOrder?: (order: Order) => void;
      onDone?: (result: ChatTurnResult) => void;
      onError?: (message: string) => void;
    },
  ): Promise<void> {
    const token = getStoredToken();
    const res = await fetch('/api/chat?stream=true', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok || !res.body) {
      handlers.onError?.(`Chat request failed (${res.status})`);
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() ?? '';

      for (const block of chunks) {
        const lines = block.split('\n');
        let eventName = 'message';
        let dataLine = '';
        for (const l of lines) {
          if (l.startsWith('event:')) eventName = l.slice(6).trim();
          else if (l.startsWith('data:')) dataLine += l.slice(5).trim();
        }
        if (!dataLine) continue;
        try {
          const data = JSON.parse(dataLine);
          if (eventName === 'status') handlers.onStatus?.(data.label);
          else if (eventName === 'tool_call') handlers.onToolCall?.(data);
          else if (eventName === 'tool_result') handlers.onToolResult?.(data);
          else if (eventName === 'guardrail') handlers.onGuardrail?.(data);
          else if (eventName === 'delta') handlers.onDelta?.(data.text);
          else if (eventName === 'preview') handlers.onPreview?.(data);
          else if (eventName === 'order') handlers.onOrder?.(data);
          else if (eventName === 'done') handlers.onDone?.(data);
          else if (eventName === 'error') handlers.onError?.(data.message);
        } catch {
          // ignore malformed event chunk
        }
      }
    }
  },
};
