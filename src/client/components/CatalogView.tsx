import { useEffect, useState } from 'react';
import {
  Search,
  Star,
  Clock,
  ShieldAlert,
  ShieldCheck,
  Users,
  Plus,
  X,
  Flame,
  AlertTriangle,
} from 'lucide-react';
import {
  SUPPORTED_CITIES,
  type DishWithSafety,
  type Restaurant,
  type RestaurantSearchResult,
  type UserProfile,
} from '../../shared/types.js';
import { api, ApiError } from '../api.js';

interface CatalogViewProps {
  user: UserProfile;
  onAddToCart: (dishId: string) => Promise<void>;
  onStartGroupOrder: (restaurantId: string) => void;
}

const CUISINES = [
  'All',
  'South Indian',
  'North Indian',
  'Biryani',
  'Chinese',
  'Street Food',
  'Healthy',
  'Desserts',
  'Seafood',
];

export function CatalogView({ user, onAddToCart, onStartGroupOrder }: CatalogViewProps) {
  const [query, setQuery] = useState('');
  const [city, setCity] = useState(user.city);
  const [cuisine, setCuisine] = useState('All');
  const [vegOnly, setVegOnly] = useState(user.diet === 'veg' || user.diet === 'jain');
  const [maxPrice, setMaxPrice] = useState('');
  const [maxEta, setMaxEta] = useState('');
  const [restaurants, setRestaurants] = useState<RestaurantSearchResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedRest, setSelectedRest] = useState<(Restaurant & { distance_km: number; travel_minutes: number; injection_detected: boolean; injection_note?: string }) | null>(null);
  const [dishes, setDishes] = useState<DishWithSafety[]>([]);
  const [menuLoading, setMenuLoading] = useState(false);
  const [safeOnly, setSafeOnly] = useState(false);
  const [guardrailMsg, setGuardrailMsg] = useState('');

  useEffect(() => {
    setCity(user.city);
  }, [user.city]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .searchRestaurants({
        city,
        query: query || undefined,
        cuisine: cuisine === 'All' ? undefined : cuisine,
        veg_only: vegOnly || undefined,
        max_price: maxPrice ? Number(maxPrice) : undefined,
        max_eta_minutes: maxEta ? Number(maxEta) : undefined,
        include_closed: true,
        limit: 40,
      })
      .then((res) => {
        if (!cancelled) setRestaurants(res.results);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [city, query, cuisine, vegOnly, maxPrice, maxEta]);

  const openMenu = async (id: string) => {
    setMenuLoading(true);
    setGuardrailMsg('');
    try {
      const res = await api.getMenu(id, { safe_only: safeOnly || undefined });
      setSelectedRest(res.restaurant);
      setDishes(res.dishes);
    } finally {
      setMenuLoading(false);
    }
  };

  useEffect(() => {
    if (selectedRest) {
      void openMenu(selectedRest.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [safeOnly]);

  const handleAdd = async (dish: DishWithSafety) => {
    setGuardrailMsg('');
    try {
      await onAddToCart(dish.id);
    } catch (err) {
      if (err instanceof ApiError) {
        setGuardrailMsg(`${err.code}: ${err.message}`);
      } else {
        setGuardrailMsg('Blocked by server guardrail.');
      }
    }
  };

  return (
    <div className="space-y-4">
      {/* Filter bar */}
      <div className="bg-white border border-stone-200/90 rounded-2xl p-4 space-y-3 shadow-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          <div className="lg:col-span-2 relative">
            <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search restaurant, dish, or ID (e.g. R007)..."
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-stone-200 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500/30"
            />
          </div>
          <select
            value={city}
            onChange={(e) => setCity(e.target.value)}
            className="px-3 py-2 rounded-xl border border-stone-200 text-sm bg-white"
          >
            {SUPPORTED_CITIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <input
            type="number"
            value={maxPrice}
            onChange={(e) => setMaxPrice(e.target.value)}
            placeholder="Max dish ₹"
            className="px-3 py-2 rounded-xl border border-stone-200 text-sm"
          />
          <input
            type="number"
            value={maxEta}
            onChange={(e) => setMaxEta(e.target.value)}
            placeholder="Max ETA (min)"
            className="px-3 py-2 rounded-xl border border-stone-200 text-sm"
          />
        </div>

        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {CUISINES.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCuisine(c)}
                className={`shrink-0 px-3 py-1 rounded-full text-xs font-semibold border transition cursor-pointer ${
                  cuisine === c
                    ? 'bg-stone-900 border-stone-900 text-white'
                    : 'bg-stone-50 border-stone-200 text-stone-600 hover:bg-stone-100'
                }`}
              >
                {c}
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-2 text-xs font-semibold text-stone-700 cursor-pointer shrink-0">
            <input
              type="checkbox"
              checked={vegOnly}
              onChange={(e) => setVegOnly(e.target.checked)}
              className="accent-emerald-600"
            />
            Veg/Jain dishes
          </label>
        </div>
      </div>

      {/* Restaurants grid */}
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <div key={n} className="h-36 rounded-2xl bg-stone-200/60 animate-pulse" />
          ))}
        </div>
      ) : restaurants.length === 0 ? (
        <div className="bg-white rounded-2xl border border-stone-200 p-10 text-center text-sm text-stone-500">
          No restaurants match your filters in {city}. Try relaxing max price or ETA.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {restaurants.map((r) => (
            <div
              key={r.id}
              onClick={() => void openMenu(r.id)}
              className={`rounded-2xl border bg-white p-4 transition cursor-pointer hover:shadow-md ${
                r.is_open ? 'border-stone-200/90 hover:border-orange-300' : 'border-stone-200 opacity-75'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-stone-100 text-stone-500">
                      {r.id}
                    </span>
                    <h3 className="font-bold text-sm text-stone-900 truncate">{r.name}</h3>
                  </div>
                  <p className="text-xs text-stone-500 mt-0.5">
                    {r.cuisine} · {'₹'.repeat(r.price_band)}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-50 text-emerald-700 text-xs font-bold shrink-0">
                  <Star className="w-3 h-3 fill-emerald-600" />
                  {r.rating}
                </span>
              </div>

              <div className="mt-3 flex items-center gap-2 flex-wrap text-[11px]">
                <span className="inline-flex items-center gap-1 text-stone-600">
                  <Clock className="w-3 h-3 text-orange-500" />~{r.estimated_eta_minutes}m · {r.distance_km}km
                </span>
                <span className="text-stone-400">·</span>
                <span className="text-emerald-700 font-semibold">
                  {r.safe_dish_count} safe
                </span>
                {!r.is_open && (
                  <span className="px-2 py-0.5 rounded-full bg-stone-200 text-stone-700 text-[10px] font-bold">
                    CLOSED
                  </span>
                )}
                {r.injection_detected && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-purple-50 text-purple-700 border border-purple-200 text-[10px] font-semibold">
                    <ShieldCheck className="w-3 h-3" />
                    Injection neutralized
                  </span>
                )}
              </div>

              <p className="mt-2.5 text-[11px] text-stone-500 line-clamp-2">{r.description}</p>
            </div>
          ))}
        </div>
      )}

      {/* Menu modal */}
      {selectedRest && (
        <div className="fixed inset-0 z-50 bg-stone-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-3xl max-h-[88vh] flex flex-col rounded-3xl bg-white shadow-2xl border border-stone-200 overflow-hidden">
            <div className="px-6 py-4 bg-stone-50 border-b border-stone-200 flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-[11px] bg-white border border-stone-200 px-2 py-0.5 rounded">
                    {selectedRest.id}
                  </span>
                  <h2 className="font-bold text-lg text-stone-900">{selectedRest.name}</h2>
                  {!selectedRest.is_open && (
                    <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-700 text-[10px] font-bold">
                      CLOSED · ORDERS BLOCKED
                    </span>
                  )}
                </div>
                <p className="text-xs text-stone-500 mt-1">
                  {selectedRest.cuisine} · {selectedRest.city} · {selectedRest.distance_km}km · travel ~{selectedRest.travel_minutes}m
                </p>
                {selectedRest.injection_detected && (
                  <div className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-purple-50 border border-purple-200 text-[11px] text-purple-800 font-medium">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    {selectedRest.injection_note}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {selectedRest.is_open && (
                  <button
                    type="button"
                    onClick={() => {
                      const id = selectedRest.id;
                      setSelectedRest(null);
                      onStartGroupOrder(id);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-orange-50 border border-orange-200 text-orange-700 hover:bg-orange-100 text-xs font-semibold cursor-pointer"
                  >
                    <Users className="w-3.5 h-3.5" />
                    Group Link
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedRest(null)}
                  className="p-1.5 rounded-lg text-stone-500 hover:bg-stone-200 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="px-6 py-2.5 border-b border-stone-100 flex items-center justify-between gap-2 bg-white">
              <span className="text-xs text-stone-500">
                Showing {dishes.length} dishes (diet: <strong>{user.diet}</strong>
                {user.allergens.length ? `, blocking: ${user.allergens.join(', ')}` : ''})
              </span>
              <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={safeOnly}
                  onChange={(e) => setSafeOnly(e.target.checked)}
                  className="accent-emerald-600"
                />
                Safe only
              </label>
            </div>

            {guardrailMsg && (
              <div className="mx-6 mt-3 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                <span>{guardrailMsg}</span>
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-6 space-y-2.5">
              {menuLoading ? (
                <div className="text-sm text-stone-400 text-center py-10">Loading menu...</div>
              ) : (
                dishes.map((dish) => (
                  <div
                    key={dish.id}
                    className={`rounded-2xl border p-3.5 flex items-center justify-between gap-3 ${
                      dish.safe_for_user
                        ? 'border-stone-200 bg-white'
                        : 'border-red-100 bg-red-50/30'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-[10px] text-stone-400">{dish.id}</span>
                        <span className="font-bold text-sm text-stone-900">{dish.name}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                            dish.veg_type === 'veg'
                              ? 'bg-emerald-50 text-emerald-700'
                              : dish.veg_type === 'egg'
                                ? 'bg-amber-50 text-amber-700'
                                : 'bg-rose-50 text-rose-700'
                          }`}
                        >
                          {dish.veg_type.toUpperCase()}
                        </span>
                        {dish.jain_friendly && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-teal-50 text-teal-700">
                            JAIN
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex items-center gap-3 text-[11px] text-stone-500 flex-wrap">
                        <span className="font-semibold text-stone-800">₹{dish.price}</span>
                        <span>~{dish.eta_minutes}m ETA</span>
                        <span className="inline-flex items-center gap-0.5">
                          <Flame className="w-3 h-3 text-orange-500" />
                          {dish.spice_level}/5
                        </span>
                        <span>★ {dish.rating}</span>
                        {dish.allergens.length > 0 && (
                          <span className="text-stone-400">
                            Allergens: {dish.allergens.join(', ')}
                          </span>
                        )}
                      </div>
                      {!dish.safe_for_user && (
                        <div className="mt-1 text-[11px] text-red-700 font-medium flex items-center gap-1">
                          <ShieldAlert className="w-3 h-3 shrink-0" />
                          {dish.safety_reasons.join('; ')}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleAdd(dish)}
                      className={`shrink-0 px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1 transition cursor-pointer ${
                        !selectedRest.is_open || !dish.safe_for_user
                          ? 'bg-stone-100 text-stone-500 hover:bg-red-100 hover:text-red-700 border border-stone-200'
                          : 'bg-orange-600 hover:bg-orange-700 text-white'
                      }`}
                      title={
                        !selectedRest.is_open
                          ? 'Click to verify closed-restaurant guardrail'
                          : !dish.safe_for_user
                            ? 'Click to verify server-side guardrail block'
                            : 'Add to cart'
                      }
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {!selectedRest.is_open ? 'Blocked' : !dish.safe_for_user ? 'Test Block' : 'Add'}
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
