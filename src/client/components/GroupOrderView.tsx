import { useEffect, useState, type FormEvent } from 'react';
import { Users, Copy, Check, Plus, ShoppingCart, Link2, ShieldAlert } from 'lucide-react';
import {
  KNOWN_ALLERGENS,
  type DishWithSafety,
  type GroupOrder,
  type RestaurantSearchResult,
  type UserProfile,
} from '../../shared/types.js';
import { api, ApiError } from '../api.js';

interface GroupOrderViewProps {
  user: UserProfile | null;
  initialCode?: string | null;
  initialRestaurantId?: string | null;
  onImportedToCart?: () => void;
}

export function GroupOrderView({
  user,
  initialCode,
  initialRestaurantId,
  onImportedToCart,
}: GroupOrderViewProps) {
  const [groups, setGroups] = useState<GroupOrder[]>([]);
  const [openRestaurants, setOpenRestaurants] = useState<RestaurantSearchResult[]>([]);
  const [restaurantId, setRestaurantId] = useState(initialRestaurantId || 'R001');
  const [title, setTitle] = useState('');
  const [activeCode, setActiveCode] = useState<string>(initialCode || '');
  const [activeGroup, setActiveGroup] = useState<GroupOrder | null>(null);
  const [menuDishes, setMenuDishes] = useState<DishWithSafety[]>([]);
  const [guestName, setGuestName] = useState(user?.name || '');
  const [guestDiet, setGuestDiet] = useState<'veg' | 'jain' | 'eggetarian' | 'nonveg'>(user?.diet || 'veg');
  const [guestAllergens, setGuestAllergens] = useState<string[]>(user?.allergens || []);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    if (initialRestaurantId) setRestaurantId(initialRestaurantId);
  }, [initialRestaurantId]);

  useEffect(() => {
    if (!user) return;
    api.listGroups().then((r) => setGroups(r.groups)).catch(() => {});
    api
      .searchRestaurants({ city: user.city, include_closed: false, limit: 20 })
      .then((r) => {
        setOpenRestaurants(r.results);
        if (!initialRestaurantId && r.results[0]) setRestaurantId(r.results[0].id);
      })
      .catch(() => {});
  }, [user, initialRestaurantId]);

  const loadGroup = async (code: string) => {
    if (!code) return;
    setError('');
    try {
      const res = await api.getGroupPublic(code, guestDiet, guestAllergens);
      setActiveGroup(res.group);
      setMenuDishes(res.menu.dishes);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Group order not found.');
    }
  };

  useEffect(() => {
    if (activeCode) void loadGroup(activeCode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeCode, guestDiet, guestAllergens.join(',')]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const g = await api.createGroup(restaurantId, title || undefined);
      setGroups((prev) => [g, ...prev]);
      setActiveCode(g.code);
      setTitle('');
      setSuccess(`Group ${g.code} created! Share the link with friends.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create group order.');
    }
  };

  const handleAddFriendItem = async (dishId: string) => {
    if (!activeGroup) return;
    setError('');
    setSuccess('');
    if (!guestName.trim()) {
      setError('Enter your name before adding dishes.');
      return;
    }
    try {
      const updated = await api.addGroupItem(activeGroup.code, {
        participant_name: guestName.trim(),
        participant_diet: guestDiet,
        participant_allergens: guestAllergens,
        dish_id: dishId,
        quantity: 1,
      });
      setActiveGroup(updated);
      setSuccess(`Added dish for ${guestName.trim()}!`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add item.');
    }
  };

  const handleImport = async () => {
    if (!activeGroup) return;
    setError('');
    setSuccess('');
    try {
      await api.importGroupToCart(activeGroup.code);
      setSuccess('Group items imported into your cart! Open Live Cart to preview & order.');
      onImportedToCart?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Import failed.');
    }
  };

  const copyLink = async (code: string) => {
    const url = `${window.location.origin}/?group=${code}`;
    await navigator.clipboard?.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="space-y-5">
      {user && !initialCode && (
        <form
          onSubmit={handleCreate}
          className="bg-white rounded-2xl border border-stone-200 p-5 space-y-3 shadow-xs"
        >
          <div className="flex items-center gap-2">
            <Users className="w-5 h-5 text-orange-600" />
            <div>
              <h2 className="font-bold text-stone-900 text-sm">Start a Group Order</h2>
              <p className="text-xs text-stone-500">
                Share one link so friends can add their own dishes with per-person diet & allergen checks.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <select
              value={restaurantId}
              onChange={(e) => setRestaurantId(e.target.value)}
              className="px-3 py-2 rounded-xl border border-stone-200 text-sm bg-white"
            >
              {openRestaurants.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.id} — {r.name} ({r.cuisine})
                </option>
              ))}
            </select>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Friday Team Lunch"
              className="px-3 py-2 rounded-xl border border-stone-200 text-sm"
            />
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-semibold cursor-pointer"
            >
              Create Share Link
            </button>
          </div>

          {groups.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-2">
              {groups.map((g) => (
                <button
                  key={g.code}
                  type="button"
                  onClick={() => setActiveCode(g.code)}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold border cursor-pointer ${
                    activeCode === g.code
                      ? 'bg-stone-900 border-stone-900 text-white'
                      : 'bg-stone-50 border-stone-200 text-stone-700 hover:bg-stone-100'
                  }`}
                >
                  {g.code} · {g.restaurant_name} ({g.items.length})
                </button>
              ))}
            </div>
          )}
        </form>
      )}

      {!activeGroup && (
        <div className="bg-white rounded-2xl border border-stone-200 p-5 flex items-center gap-2.5">
          <Link2 className="w-4 h-4 text-orange-600 shrink-0" />
          <input
            value={activeCode}
            onChange={(e) => setActiveCode(e.target.value.toUpperCase())}
            placeholder="Have a group code? e.g. TWG-4K2P"
            className="flex-1 px-3 py-2 rounded-xl border border-stone-200 text-sm font-mono"
          />
          <button
            type="button"
            onClick={() => void loadGroup(activeCode)}
            className="px-4 py-2 rounded-xl bg-stone-900 text-white text-xs font-semibold cursor-pointer"
          >
            Join
          </button>
        </div>
      )}

      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}
      {success && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-medium">
          {success}
        </div>
      )}

      {activeGroup && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Group lobby & items */}
          <div className="lg:col-span-5 bg-white rounded-2xl border border-stone-200 p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <span className="font-mono text-xs px-2 py-0.5 rounded bg-orange-100 text-orange-700 font-bold">
                  {activeGroup.code}
                </span>
                <h3 className="font-bold text-stone-900 mt-1.5">{activeGroup.title}</h3>
                <p className="text-xs text-stone-500">
                  {activeGroup.restaurant_name} · Hosted by {activeGroup.host_name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void copyLink(activeGroup.code)}
                className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-stone-100 hover:bg-stone-200 text-xs font-semibold cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied' : 'Copy Link'}
              </button>
            </div>

            <div className="space-y-2 border-t border-stone-100 pt-3">
              <div className="text-xs font-bold text-stone-700">
                Group Basket ({activeGroup.participant_count} participant
                {activeGroup.participant_count === 1 ? '' : 's'})
              </div>
              {activeGroup.items.length === 0 ? (
                <p className="text-xs text-stone-400">No items added yet.</p>
              ) : (
                <div className="divide-y divide-stone-100">
                  {activeGroup.items.map((item) => (
                    <div key={item.id} className="py-2 flex items-center justify-between text-xs">
                      <div>
                        <span className="font-semibold text-stone-900">
                          {item.participant_name}
                        </span>
                        <span className="text-stone-400"> · {item.participant_diet}</span>
                        <div className="text-stone-600">
                          {item.quantity}× {item.dish_name}
                        </div>
                      </div>
                      <span className="font-bold">₹{item.line_total}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="pt-2 border-t border-stone-200 flex justify-between text-sm font-bold">
                <span>Est. Total (incl. fees & GST)</span>
                <span>₹{activeGroup.pricing.total}</span>
              </div>
            </div>

            {user && activeGroup.host_user_id === user.id && activeGroup.items.length > 0 && (
              <button
                type="button"
                onClick={handleImport}
                className="w-full py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer"
              >
                <ShoppingCart className="w-4 h-4" />
                Import Group to My Cart
              </button>
            )}
          </div>

          {/* Add your own item with personal guardrail profile */}
          <div className="lg:col-span-7 bg-white rounded-2xl border border-stone-200 p-5 space-y-4">
            <h3 className="font-bold text-sm text-stone-900">Add your item</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                value={guestName}
                onChange={(e) => setGuestName(e.target.value)}
                placeholder="Your name (e.g. Priya)"
                className="px-3 py-2 rounded-xl border border-stone-200 text-sm"
              />
              <select
                value={guestDiet}
                onChange={(e) => setGuestDiet(e.target.value as typeof guestDiet)}
                className="px-3 py-2 rounded-xl border border-stone-200 text-sm bg-white"
              >
                <option value="veg">Veg</option>
                <option value="jain">Jain</option>
                <option value="eggetarian">Eggetarian</option>
                <option value="nonveg">Non-Veg</option>
              </select>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {KNOWN_ALLERGENS.map((a) => {
                const active = guestAllergens.includes(a);
                return (
                  <button
                    key={a}
                    type="button"
                    onClick={() =>
                      setGuestAllergens((prev) =>
                        prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a],
                      )
                    }
                    className={`px-2 py-1 rounded-full text-[11px] font-medium border cursor-pointer ${
                      active
                        ? 'bg-red-50 border-red-300 text-red-700'
                        : 'bg-stone-50 border-stone-200 text-stone-600'
                    }`}
                  >
                    No {a.replace('_', ' ')}
                  </button>
                );
              })}
            </div>

            <div className="max-h-80 overflow-y-auto divide-y divide-stone-100 border border-stone-200 rounded-xl">
              {menuDishes.map((dish) => (
                <div key={dish.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-semibold text-stone-900">
                      {dish.name}{' '}
                      <span className="text-stone-400 font-normal">· ₹{dish.price}</span>
                    </div>
                    {!dish.safe_for_user && (
                      <div className="text-[10px] text-red-600">
                        {dish.safety_reasons.join('; ')}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleAddFriendItem(dish.id)}
                    className={`px-2.5 py-1 rounded-lg font-semibold flex items-center gap-1 cursor-pointer ${
                      dish.safe_for_user
                        ? 'bg-orange-600 hover:bg-orange-700 text-white'
                        : 'bg-stone-100 text-stone-500 border border-stone-200'
                    }`}
                  >
                    <Plus className="w-3 h-3" />
                    {dish.safe_for_user ? 'Add' : 'Blocked'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
