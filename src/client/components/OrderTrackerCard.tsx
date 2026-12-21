import { CheckCircle2, Clock, XCircle, Bike, ChefHat, ClipboardCheck, Receipt } from 'lucide-react';
import { ORDER_LIFECYCLE, type Order } from '../../shared/types.js';

interface OrderTrackerCardProps {
  order: Order;
  onCancel?: (orderId: string) => void;
  compact?: boolean;
}

const STEP_META = [
  { status: 'PLACED', label: 'Placed', icon: Receipt },
  { status: 'ACCEPTED', label: 'Accepted', icon: ClipboardCheck },
  { status: 'PREPARING', label: 'Preparing', icon: ChefHat },
  { status: 'OUT_FOR_DELIVERY', label: 'On the way', icon: Bike },
  { status: 'DELIVERED', label: 'Delivered', icon: CheckCircle2 },
] as const;

export function OrderTrackerCard({ order, onCancel, compact = false }: OrderTrackerCardProps) {
  const isCancelled = order.status === 'CANCELLED';
  const currentIdx = isCancelled ? -1 : ORDER_LIFECYCLE.indexOf(order.status);

  return (
    <div className="rounded-2xl border border-stone-200 bg-white overflow-hidden shadow-xs">
      <div className="px-4 py-3 bg-stone-50/80 border-b border-stone-100 flex items-center justify-between gap-2 flex-wrap">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs font-bold text-stone-900">
              {order.order_id}
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                isCancelled
                  ? 'bg-red-100 text-red-700'
                  : order.status === 'DELIVERED'
                    ? 'bg-emerald-100 text-emerald-700'
                    : 'bg-orange-100 text-orange-700'
              }`}
            >
              {order.status.replace(/_/g, ' ')}
            </span>
          </div>
          <div className="text-[11px] text-stone-500 mt-0.5">
            {order.restaurant_name} · ₹{order.pricing.total}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {!isCancelled && order.status !== 'DELIVERED' && (
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full">
              <Clock className="w-3 h-3" />
              ~{order.remaining_eta_minutes}m
            </span>
          )}
          {order.can_cancel && onCancel && (
            <button
              type="button"
              onClick={() => onCancel(order.order_id)}
              className="px-2.5 py-1 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 text-[11px] font-semibold cursor-pointer"
            >
              Cancel
            </button>
          )}
        </div>
      </div>

      <div className="p-4">
        {isCancelled ? (
          <div className="flex items-center gap-2 text-xs text-red-700 bg-red-50 border border-red-100 rounded-xl p-3">
            <XCircle className="w-4 h-4 shrink-0" />
            <span>Cancelled{order.cancel_reason ? `: ${order.cancel_reason}` : ''}</span>
          </div>
        ) : (
          <div className="relative flex items-center justify-between">
            <div className="absolute left-3 right-3 top-3.5 h-0.5 bg-stone-200 z-0" />
            <div
              className="absolute left-3 top-3.5 h-0.5 bg-orange-500 z-0 transition-all duration-500"
              style={{
                width: `${Math.max(0, (currentIdx / (STEP_META.length - 1)) * 100)}%`,
                maxWidth: 'calc(100% - 24px)',
              }}
            />
            {STEP_META.map((step, idx) => {
              const done = idx <= currentIdx;
              const active = idx === currentIdx;
              const Icon = step.icon;
              return (
                <div key={step.status} className="relative z-10 flex flex-col items-center gap-1.5">
                  <div
                    className={`w-7 h-7 rounded-full flex items-center justify-center border-2 transition-all ${
                      done
                        ? active
                          ? 'bg-orange-600 border-orange-600 text-white shadow-md shadow-orange-500/30 scale-105'
                          : 'bg-emerald-500 border-emerald-500 text-white'
                        : 'bg-white border-stone-200 text-stone-400'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                  </div>
                  <span
                    className={`text-[10px] font-semibold ${
                      active ? 'text-orange-700' : done ? 'text-stone-700' : 'text-stone-400'
                    }`}
                  >
                    {step.label}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {!compact && order.events && order.events.length > 0 && (
          <div className="mt-4 pt-3 border-t border-stone-100 space-y-1.5">
            {order.events.slice(-4).map((ev, i) => (
              <div key={i} className="flex items-start justify-between gap-2 text-[11px]">
                <span className="text-stone-700">
                  <strong className="font-mono text-[10px] text-stone-500 mr-1.5">
                    {ev.status}
                  </strong>
                  {ev.message}
                </span>
                <span className="text-[10px] font-mono text-stone-400 shrink-0">
                  {new Date(ev.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
