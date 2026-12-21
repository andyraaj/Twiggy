import { useState } from 'react';
import { X, ShieldCheck, AlertTriangle, MapPin, Clock, Lock } from 'lucide-react';
import type { OrderPreview } from '../../shared/types.js';

interface ConfirmationModalProps {
  preview: OrderPreview;
  onConfirm: (confirmationId: string, confirmHighValue: boolean) => Promise<void>;
  onClose: () => void;
}

export function ConfirmationModal({ preview, onConfirm, onClose }: ConfirmationModalProps) {
  const [highValueChecked, setHighValueChecked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const canSubmit = !preview.requires_high_value_reconfirmation || highValueChecked;

  const handleConfirm = async () => {
    if (!canSubmit) return;
    setError('');
    setSubmitting(true);
    try {
      await onConfirm(preview.confirmation_id, highValueChecked);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to place order.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-stone-900/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-3xl bg-white shadow-2xl border border-stone-200 overflow-hidden">
        <div className="px-6 py-4 bg-stone-50 border-b border-stone-200 flex items-center justify-between">
          <div>
            <h3 className="font-bold text-stone-900 text-base">Confirm Your Order</h3>
            <p className="text-[11px] font-mono text-stone-500 mt-0.5 flex items-center gap-1">
              <Lock className="w-3 h-3 text-emerald-600" />
              {preview.confirmation_id} · expires in {preview.ttl_seconds}s
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-stone-500 hover:bg-stone-200/70 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="font-bold text-stone-900">{preview.restaurant.name}</div>
              <div className="text-xs text-stone-500">{preview.restaurant.cuisine} · {preview.restaurant.city}</div>
            </div>
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
              <Clock className="w-3 h-3" />
              ~{preview.eta_minutes} min
            </span>
          </div>

          <div className="rounded-2xl border border-stone-200 divide-y divide-stone-100">
            {preview.items.map((item) => (
              <div key={item.dish_id} className="px-4 py-2.5 flex items-center justify-between text-sm">
                <div>
                  <span className="font-semibold text-stone-900">{item.quantity}×</span>{' '}
                  <span className="text-stone-800">{item.name}</span>
                  <div className="text-[11px] text-stone-400">
                    {item.veg_type}{item.jain_friendly ? ' · Jain' : ''} · spice {item.spice_level}/5
                  </div>
                </div>
                <div className="font-semibold text-stone-900">₹{item.line_total}</div>
              </div>
            ))}
          </div>

          <div className="bg-stone-50 rounded-2xl p-4 space-y-1.5 text-sm">
            <div className="flex justify-between text-stone-600">
              <span>Item subtotal</span>
              <span>₹{preview.pricing.subtotal}</span>
            </div>
            <div className="flex justify-between text-stone-600">
              <span>Delivery fee</span>
              <span>{preview.pricing.delivery_fee === 0 ? 'FREE' : `₹${preview.pricing.delivery_fee}`}</span>
            </div>
            <div className="flex justify-between text-stone-600">
              <span>GST (5%)</span>
              <span>₹{preview.pricing.gst}</span>
            </div>
            <div className="flex justify-between font-bold text-stone-900 text-base pt-2 border-t border-stone-200">
              <span>To pay</span>
              <span>₹{preview.pricing.total}</span>
            </div>
          </div>

          <div className="flex items-start gap-2.5 p-3 rounded-xl bg-emerald-50/70 border border-emerald-200/80 text-xs text-emerald-900">
            <MapPin className="w-4 h-4 shrink-0 text-emerald-600 mt-0.5" />
            <div>
              <div className="font-semibold">Locked delivery address (profile)</div>
              <div className="text-emerald-800/90 mt-0.5">{preview.delivery_address}</div>
            </div>
          </div>

          {preview.exceeds_budget && !preview.requires_high_value_reconfirmation && (
            <div className="flex items-start gap-2 p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 mt-0.5" />
              <span>
                This order (₹{preview.pricing.total}) is above your default budget of ₹{preview.budget}.
              </span>
            </div>
          )}

          {preview.requires_high_value_reconfirmation && (
            <label className="flex items-start gap-3 p-3.5 rounded-xl bg-red-50 border border-red-200 cursor-pointer">
              <input
                type="checkbox"
                checked={highValueChecked}
                onChange={(e) => setHighValueChecked(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-red-600"
              />
              <div className="text-xs text-red-900">
                <div className="font-bold">High-value order check (above ₹{preview.high_value_threshold})</div>
                <p className="mt-0.5">
                  I explicitly confirm placing this order totaling <strong>₹{preview.pricing.total}</strong>.
                </p>
              </div>
            </label>
          )}

          {error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
              {error}
            </div>
          )}
        </div>

        <div className="px-6 py-4 bg-stone-50 border-t border-stone-200 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-stone-300 text-sm font-semibold text-stone-700 hover:bg-stone-100 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!canSubmit || submitting}
            onClick={handleConfirm}
            className="px-5 py-2 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:bg-stone-300 text-white text-sm font-semibold flex items-center gap-2 transition cursor-pointer disabled:cursor-not-allowed"
          >
            <ShieldCheck className="w-4 h-4" />
            {submitting ? 'Placing...' : `Yes, Place Order · ₹${preview.pricing.total}`}
          </button>
        </div>
      </div>
    </div>
  );
}
