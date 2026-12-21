export type DietType = 'veg' | 'jain' | 'eggetarian' | 'nonveg';

export type VegType = 'veg' | 'egg' | 'nonveg';

export type KnownAllergen =
  | 'gluten'
  | 'tree_nut'
  | 'peanut'
  | 'soy'
  | 'dairy'
  | 'egg'
  | 'shellfish';

export const KNOWN_ALLERGENS: readonly KnownAllergen[] = [
  'gluten',
  'tree_nut',
  'peanut',
  'soy',
  'dairy',
  'egg',
  'shellfish',
] as const;

export const SUPPORTED_CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Pune',
  'Chennai',
] as const;

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export const ORDER_LIFECYCLE: readonly OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
] as const;

export const HIGH_VALUE_THRESHOLD = 2000;

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  address: string;
  city: string;
  lat: number;
  lng: number;
  diet: DietType;
  allergens: string[];
  default_budget: number;
  is_eval: boolean;
  created_at: string;
}

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface RestaurantSearchResult extends Restaurant {
  distance_km: number;
  travel_minutes: number;
  min_prep_minutes: number;
  estimated_eta_minutes: number;
  min_dish_price: number;
  max_dish_price: number;
  matching_dish_count: number;
  safe_dish_count: number;
  injection_detected: boolean;
  injection_note?: string;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface DishWithSafety extends Dish {
  eta_minutes: number;
  estimated_total_single_item: number;
  safe_for_user: boolean;
  safety_reasons: string[];
}

export interface CartItem {
  dish_id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
  prep_minutes: number;
  rating: number;
}

export interface OrderPricing {
  subtotal: number;
  delivery_fee: number;
  gst: number;
  total: number;
  free_delivery_threshold: number;
}

export interface CartSummary {
  user_id: string;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    is_open: boolean;
    open_hours: string;
    rating: number;
    distance_km: number;
    travel_minutes: number;
  } | null;
  items: CartItem[];
  item_count: number;
  pricing: OrderPricing;
  eta_minutes: number | null;
  delivery_address: string;
  budget: number;
  exceeds_budget: boolean;
  high_value_threshold: number;
  requires_high_value_reconfirmation: boolean;
  warnings: string[];
}

export interface OrderPreview {
  confirmation_id: string;
  expires_at: string;
  ttl_seconds: number;
  cart_hash: string;
  restaurant: NonNullable<CartSummary['restaurant']>;
  items: CartItem[];
  pricing: OrderPricing;
  delivery_address: string;
  delivery_instructions?: string;
  eta_minutes: number;
  budget: number;
  exceeds_budget: boolean;
  high_value_threshold: number;
  requires_high_value_reconfirmation: boolean;
  warnings: string[];
  summary_text: string;
}

export interface OrderEvent {
  status: OrderStatus;
  message: string;
  timestamp: string;
}

export interface Order {
  order_id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  restaurant_city: string;
  status: OrderStatus;
  items: CartItem[];
  pricing: OrderPricing;
  delivery_address: string;
  delivery_instructions?: string;
  eta_minutes: number;
  remaining_eta_minutes: number;
  can_cancel: boolean;
  cancel_reason?: string;
  confirmation_id: string;
  high_value_confirmed: boolean;
  placed_at: string;
  updated_at: string;
  events: OrderEvent[];
}

export interface GuardrailEvent {
  kind:
    | 'allergen_blocked'
    | 'diet_blocked'
    | 'closed_restaurant_blocked'
    | 'high_value_warning'
    | 'confirmation_required'
    | 'injection_neutralized'
    | 'budget_warning';
  message: string;
  target_id?: string;
}

export interface ToolTraceEntry {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result_summary: string;
  result_preview?: unknown;
  is_error: boolean;
  duration_ms: number;
  guardrail_events?: GuardrailEvent[];
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  tool_trace?: ToolTraceEntry[];
  preview?: OrderPreview | null;
  order?: Order | null;
  guardrail_events?: GuardrailEvent[];
  provider?: string;
  model?: string;
  quick_replies?: string[];
}

export interface GroupOrderParticipantItem {
  id: string;
  participant_name: string;
  participant_diet: DietType;
  participant_allergens: string[];
  dish_id: string;
  dish_name: string;
  unit_price: number;
  quantity: number;
  line_total: number;
  added_at: string;
}

export interface GroupOrder {
  code: string;
  title: string;
  host_user_id: string;
  host_name: string;
  restaurant_id: string;
  restaurant_name: string;
  city: string;
  is_open: boolean;
  status: 'OPEN' | 'LOCKED' | 'ORDERED';
  share_url: string;
  items: GroupOrderParticipantItem[];
  pricing: OrderPricing;
  participant_count: number;
  created_at: string;
}

export interface SuggestionBundle {
  meal_slot: 'breakfast' | 'lunch' | 'evening_snacks' | 'dinner' | 'late_night';
  greeting: string;
  context_label: string;
  weather: {
    city: string;
    temp_c: number;
    condition: string;
    source: 'live' | 'simulated';
    vibe_tag: string;
  };
  usual_order: {
    restaurant_id: string;
    restaurant_name: string;
    order_count: number;
    top_dishes: { dish_id: string; name: string; price: number }[];
    prompt: string;
  } | null;
  recommended_dishes: Array<{
    dish_id: string;
    restaurant_id: string;
    restaurant_name: string;
    name: string;
    price: number;
    spice_level: number;
    veg_type: VegType;
    jain_friendly: boolean;
    eta_minutes: number;
    rating: number;
    reason: string;
  }>;
}
