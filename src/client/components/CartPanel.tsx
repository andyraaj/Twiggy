import {
  ShoppingBag,
  Plus,
  Minus,
  Trash2,
  Clock,
  AlertTriangle,
  Lock,
  Sparkles,
} from 'lucide-react';
import type { CartSummary } from '../../shared/types.js';

interface CartPanelProps {
  cart: CartSummary | null;
  loading?: boolean;
  onUpdateQty: (dishId: string, qty: number) => void;
  onRemove: (dishId: string) => void;
  onClear: () => void;
  onPreview: () => void;
  onBrowse?: () => void;
}

export function CartPanel({
  cart,
  loading,
  onUpdateQty,
  onRemove,
  onClear,
  onPreview,
  onBrowse,
}: CartPanelProps) {
  const isEmpty = !cart || cart.items.length === 0;
  const freeThreshold = cart?.pricing.free_delivery_threshold ?? 499;
  const remainingForFree = cart ? Math.max(0, freeThreshold - cart.pricing.subtotal) : freeThreshold;
  const budgetPct = cart && cart.budget > 0 ? Math.min(100, Math.round((cart.pricing.total / cart.budget) * 100)) : 0;

  return (
    <aside className="flex flex-col h-full bg-white border border-stone-200/90 rounded-2xl overflow-hidden shadow-xs">
      <div className="px-4 py-3.5 border-b border-stone-200/80 flex items-center justify-between bg-stone-50/60">
        <div className="flex items-center gap-2">
          <ShoppingBag className="w-4 h-4 text-orange-600" />
          <h2 className="font-bold text-sm text-stone-900">Live Cart</h2>
          {!isEmpty && (
            <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-orange-100 text-orange-700">
              {cart.item_count}
            </span>
          )}
        </div>
        {!isEmpty && (
          <button
            type="button"
            onClick={onClear}
            className="text-[11px] font-medium text-stone-500 hover:text-red-600 cursor-pointer"
          >
            Clear
          </button>
        )}
      </div>

      {isEmpty ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
          <div className="w-12 h-12 rounded-2xl bg-orange-50 flex items-center justify-center mb-3">
            <ShoppingBag className="w-5 h-5 text-orange-400" />
          </div>
          <p className="text-sm font-semibold text-stone-800">Your cart is empty</p>
          <p className="text-xs text-stone-500 mt-1 max-w-[220px]">
            Ask Genie what you’re craving or add safe dishes from Browse.
          </p>
          {onBrowse && (
            <button
              type="button"
              onClick={onBrowse}
              className="mt-4 px-3.5 py-1.5 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-800 text-xs font-semibold cursor-pointer"
            >
              Browse restaurants
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Restaurant summary */}
          {cart.restaurant && (
            <div className="px-4 py-3 border-b border-stone-100 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-bold text-sm text-stone-900 truncate">
                  {cart.restaurant.name}
                </div>
                <div className="text-[11px] text-stone-500 truncate">
                  {cart.restaurant.cuisine} · {cart.restaurant.distance_km} km away
                </div>
              </div>
              {cart.eta_minutes && (
                <span className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700">
                  <Clock className="w-3 h-3" />
                  {cart.eta_minutes}m
                </span>
              )}
            </div>
          )}

          {/* Free delivery nudge */}
          {remainingForFree > 0 ? (
            <div className="px-4 py-2 bg-orange-50/70 border-b border-orange-100 text-[11px] text-orange-800 flex items-center gap-1.5">
              <Sparkles className="w-3 h-3 text-orange-500 shrink-0" />
              Add ₹{remainingForFree} more for <strong>free delivery</strong>
            </div>
          ) : (
            <div className="px-4 py-2 bg-emerald-50/80 border-b border-emerald-100 text-[11px] text-emerald-800 font-medium">
              Free delivery unlocked!
            </div>
          )}

          {/* Items */}
          <div className="flex-1 overflow-y-auto divide-y divide-stone-100">
            {cart.items.map((item) => {
              const dotColor =
                item.veg_type === 'veg'
                  ? 'border-emerald-600 bg-emerald-600'
                  : item.veg_type === 'egg'
                    ? 'border-amber-500 bg-amber-500'
                    : 'border-rose-600 bg-rose-600';
              return (
                <div key={item.dish_id} className="px-4 py-3 flex items-start gap-2.5">
                  <span
                    className={`mt-1 w-3 h-3 rounded-xs border flex items-center justify-center shrink-0 ${
                      item.veg_type === 'veg'
                        ? 'border-emerald-600'
                        : item.veg_type === 'egg'
                          ? 'border-amber-500'
                          : 'border-rose-600'
                    }`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-semibold text-stone-900 leading-snug">
                      {item.name}
                    </div>
                    <div className="text-[10px] text-stone-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
                      <span>₹{item.unit_price}</span>
                      {item.jain_friendly && (
                        <span className="text-teal-700 font-semibold">Jain</span>
                      )}
                      {item.spice_level > 0 && (
                        <span>{'🌶'.repeat(Math.min(3, Math.ceil(item.spice_level / 2)))} {item.spice_level}/5</span>
                      )}
                    </div>
                    <div className="mt-2 flex items-center justify-between">
                      <div className="inline-flex items-center rounded-lg border border-stone-200 bg-stone-50">
                        <button
                          type="button"
                          onClick={() => onUpdateQty(item.dish_id, item.quantity - 1)}
                          className="p-1 text-stone-600 hover:text-stone-900 cursor-pointer"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <span className="px-2 text-xs font-bold text-stone-900 min-w-[20px] text-center">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => onUpdateQty(item.dish_id, item.quantity + 1)}
                          className="p-1 text-stone-600 hover:text-stone-900 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-stone-900">
                          ₹{item.line_total}
                        </span>
                        <button
                          type="button"
                          onClick={() => onRemove(item.dish_id)}
                          className="text-stone-300 hover:text-red-500 cursor-pointer"
                          title="Remove"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Warnings + Bill */}
          <div className="border-t border-stone-200 bg-stone-50/70 p-4 space-y-3">
            {/* Budget meter */}
            <div>
              <div className="flex items-center justify-between text-[11px] mb-1">
                <span className="text-stone-500">Default budget</span>
                <span
                  className={`font-semibold ${
                    cart.requires_high_value_reconfirmation
                      ? 'text-red-600'
                      : cart.exceeds_budget
                        ? 'text-amber-700'
                        : 'text-emerald-700'
                  }`}
                >
                  ₹{cart.pricing.total} / ₹{cart.budget}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-stone-200 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${
                    cart.requires_high_value_reconfirmation
                      ? 'bg-red-500'
                      : cart.exceeds_budget
                        ? 'bg-amber-500'
                        : 'bg-emerald-500'
                  }`}
                  style={{ width: `${budgetPct}%` }}
                />
              </div>
            </div>

            {cart.requires_high_value_reconfirmation && (
              <div className="flex items-start gap-2 p-2.5 rounded-xl bg-red-50 border border-red-200 text-[11px] text-red-800">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-red-600" />
                <span>
                  Above ₹{cart.high_value_threshold}: extra reconfirmation required before placing.
                </span>
              </div>
            )}

            <div className="space-y-1 text-xs text-stone-600">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span>₹{cart.pricing.subtotal}</span>
              </div>
              <div className="flex justify-between">
                <span>Delivery</span>
                <span>{cart.pricing.delivery_fee === 0 ? 'FREE' : `₹${cart.pricing.delivery_fee}`}</span>
              </div>
              <div className="flex justify-between">
                <span>GST (5%)</span>
                <span>₹{cart.pricing.gst}</span>
              </div>
              <div className="flex justify-between font-bold text-stone-900 text-sm pt-1.5 border-t border-stone-200">
                <span>Total</span>
                <span>₹{cart.pricing.total}</span>
              </div>
            </div>

            <div className="text-[10px] text-stone-500 flex items-center gap-1 truncate">
              <Lock className="w-3 h-3 text-emerald-600 shrink-0" />
              <span className="truncate">{cart.delivery_address}</span>
            </div>

            <button
              type="button"
              disabled={loading || (cart.restaurant !== null && !cart.restaurant.is_open)}
              onClick={onPreview}
              className="w-full py-2.5 px-4 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:bg-stone-300 text-white text-sm font-semibold shadow-sm transition cursor-pointer disabled:cursor-not-allowed"
            >
              Preview & Confirm Order
            </button>
          </div>
        </>
      )}
    </aside>
  );
}
