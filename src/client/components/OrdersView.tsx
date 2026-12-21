import { Package, RotateCcw, Sparkles } from 'lucide-react';
import type { Order, SuggestionBundle } from '../../shared/types.js';
import { OrderTrackerCard } from './OrderTrackerCard.js';

interface OrdersViewProps {
  orders: Order[];
  usualOrder: SuggestionBundle['usual_order'];
  onCancelOrder: (orderId: string) => void;
  onReorderDishIds: (dishIds: string[]) => void;
}

export function OrdersView({
  orders,
  usualOrder,
  onCancelOrder,
  onReorderDishIds,
}: OrdersViewProps) {
  const activeOrders = orders.filter(
    (o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED',
  );
  const pastOrders = orders.filter(
    (o) => o.status === 'DELIVERED' || o.status === 'CANCELLED',
  );

  return (
    <div className="space-y-5">
      {usualOrder && (
        <div className="rounded-2xl bg-gradient-to-r from-orange-500 to-amber-500 text-white p-5 flex items-center justify-between gap-4 flex-wrap shadow-sm">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-orange-100">
              <Sparkles className="w-3.5 h-3.5" />
              Preference Memory
            </div>
            <h3 className="text-lg font-extrabold mt-1">{usualOrder.prompt}</h3>
            <p className="text-xs text-orange-100 mt-0.5">
              Ordered {usualOrder.order_count} time{usualOrder.order_count === 1 ? '' : 's'} previously
            </p>
          </div>
          <button
            type="button"
            onClick={() => onReorderDishIds(usualOrder.top_dishes.map((d) => d.dish_id))}
            className="px-4 py-2 rounded-xl bg-white text-orange-700 hover:bg-orange-50 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Add Usual to Cart
          </button>
        </div>
      )}

      {activeOrders.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-bold text-stone-900 flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            Live Orders ({activeOrders.length})
          </h2>
          <div className="space-y-3">
            {activeOrders.map((order) => (
              <OrderTrackerCard
                key={order.order_id}
                order={order}
                onCancel={onCancelOrder}
              />
            ))}
          </div>
        </section>
      )}

      <section className="space-y-3">
        <h2 className="text-sm font-bold text-stone-900 flex items-center gap-2">
          <Package className="w-4 h-4 text-orange-600" />
          Order History ({pastOrders.length})
        </h2>
        {pastOrders.length === 0 && activeOrders.length === 0 ? (
          <div className="bg-white rounded-2xl border border-stone-200 p-10 text-center text-sm text-stone-500">
            No orders yet. Ask Genie to order something tasty!
          </div>
        ) : (
          <div className="space-y-3">
            {pastOrders.map((order) => (
              <div
                key={order.order_id}
                className="rounded-2xl border border-stone-200 bg-white p-4 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-bold text-stone-800">
                        {order.order_id}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          order.status === 'DELIVERED'
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-red-50 text-red-700'
                        }`}
                      >
                        {order.status}
                      </span>
                    </div>
                    <div className="text-sm font-semibold text-stone-900 mt-1">
                      {order.restaurant_name} · ₹{order.pricing.total}
                    </div>
                    <div className="text-xs text-stone-500 mt-0.5">
                      {order.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onReorderDishIds(order.items.map((i) => i.dish_id))}
                    className="shrink-0 px-3 py-1.5 rounded-xl bg-stone-100 hover:bg-orange-50 hover:text-orange-700 text-xs font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reorder
                  </button>
                </div>
                <div className="text-[11px] text-stone-400">
                  {new Date(order.placed_at).toLocaleString()} · {order.delivery_address}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
