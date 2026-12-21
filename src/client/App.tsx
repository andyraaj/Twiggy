import { useCallback, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type {
  CartSummary,
  Order,
  OrderPreview,
  SuggestionBundle,
  UserProfile,
} from '../shared/types.js';
import { api, getStoredToken, setStoredToken } from './api.js';
import { AuthModal } from './components/AuthModal.js';
import { Header, type AppTab } from './components/Header.js';
import { GenieChat } from './components/GenieChat.js';
import { CartPanel } from './components/CartPanel.js';
import { CatalogView } from './components/CatalogView.js';
import { OrdersView } from './components/OrdersView.js';
import { GroupOrderView } from './components/GroupOrderView.js';
import { ProfileView } from './components/ProfileView.js';
import { ConfirmationModal } from './components/ConfirmationModal.js';

export default function App() {
  const params = new URLSearchParams(window.location.search);
  const groupCodeParam = params.get('group');

  const [token, setToken] = useState<string | null>(() => getStoredToken());
  const [user, setUser] = useState<UserProfile | null>(null);
  const [booting, setBooting] = useState(true);
  const [activeTab, setActiveTab] = useState<AppTab>(groupCodeParam ? 'group' : 'chat');
  const [cart, setCart] = useState<CartSummary | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [usualOrder, setUsualOrder] = useState<SuggestionBundle['usual_order']>(null);
  const [suggestions, setSuggestions] = useState<SuggestionBundle | null>(null);
  const [previewModal, setPreviewModal] = useState<OrderPreview | null>(null);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [toast, setToast] = useState<string>('');
  const [llmLabel, setLlmLabel] = useState('MCP');
  const [groupRestId, setGroupRestId] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3200);
  };

  const refreshCart = useCallback(async () => {
    try {
      setCart(await api.getCart());
    } catch {
      // ignore if signed out
    }
  }, []);

  const refreshOrders = useCallback(async () => {
    try {
      const res = await api.listOrders();
      setOrders(res.orders);
      setUsualOrder(res.usual_order);
    } catch {
      // ignore
    }
  }, []);

  const refreshSuggestions = useCallback(async () => {
    try {
      setSuggestions(await api.getSuggestions());
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    api
      .meta()
      .then((m) => setLlmLabel(m.llm.provider === 'deterministic' ? 'local planner' : m.llm.model))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!token) {
      setBooting(false);
      return;
    }
    api
      .getProfile()
      .then((res) => {
        setUser(res.user);
      })
      .catch(() => {
        setStoredToken(null);
        setToken(null);
      })
      .finally(() => setBooting(false));
  }, [token]);

  useEffect(() => {
    if (!user || !token) return;
    void refreshCart();
    void refreshOrders();
    void refreshSuggestions();

    // Live order updates over SSE (G3) pushed into both OrdersView and GenieChat!
    const es = new EventSource(`/api/orders/stream?token=${encodeURIComponent(token)}`);
    es.addEventListener('order_update', (ev) => {
      try {
        const payload = JSON.parse((ev as MessageEvent).data) as {
          order_id: string;
          status: string;
          order?: Order;
        };
        if (payload.order) {
          setOrders((prev) => {
            const exists = prev.some((o) => o.order_id === payload.order!.order_id);
            if (!exists) return [payload.order!, ...prev];
            return prev.map((o) =>
              o.order_id === payload.order!.order_id ? payload.order! : o,
            );
          });
          showToast(`Order ${payload.order_id}: ${payload.status.replace(/_/g, ' ')}`);
        }
      } catch {
        // ignore parse issues
      }
    });

    return () => {
      es.close();
    };
  }, [user, token, refreshCart, refreshOrders, refreshSuggestions]);

  const handleAuthenticated = (newToken: string, newUser: UserProfile) => {
    setStoredToken(newToken);
    setToken(newToken);
    setUser(newUser);
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setStoredToken(null);
    setToken(null);
    setUser(null);
    setCart(null);
    setOrders([]);
  };

  const handleOrderUpdated = (updated: Order) => {
    setOrders((prev) => {
      const exists = prev.some((o) => o.order_id === updated.order_id);
      if (!exists) return [updated, ...prev];
      return prev.map((o) => (o.order_id === updated.order_id ? updated : o));
    });
  };

  const handleAddToCart = async (dishId: string) => {
    const updated = await api.addToCart(dishId, 1, 'add', true);
    setCart(updated);
    showToast('Added to cart');
  };

  const handleUpdateQty = async (dishId: string, qty: number) => {
    try {
      setCart(await api.updateCartItem(dishId, qty));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update cart');
    }
  };

  const handleRemove = async (dishId: string) => {
    setCart(await api.removeCartItem(dishId));
  };

  const handleClear = async () => {
    setCart(await api.clearCart());
  };

  const handlePreviewCart = async () => {
    try {
      const preview = await api.previewOrder();
      setPreviewModal(preview);
      setMobileCartOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cannot preview order');
    }
  };

  const handleConfirmOrder = async (confirmationId: string, confirmHighValue: boolean) => {
    const placed = await api.placeOrder(confirmationId, confirmHighValue);
    handleOrderUpdated(placed);
    setPreviewModal(null);
    await refreshCart();
    await refreshOrders();
    showToast(`Order ${placed.order_id} placed!`);
    setActiveTab('orders');
  };

  const handleCancelOrder = async (orderId: string) => {
    try {
      const updated = await api.cancelOrder(orderId, 'Cancelled by user');
      handleOrderUpdated(updated);
      showToast(`Order ${orderId} cancelled`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Cannot cancel order');
    }
  };

  const handleReorderDishIds = async (dishIds: string[]) => {
    try {
      await api.clearCart();
      for (const id of dishIds) {
        await api.addToCart(id, 1, 'add', true);
      }
      await refreshCart();
      showToast('Added items to your cart!');
      setActiveTab('chat');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not reorder');
    }
  };

  const liveOrdersById = Object.fromEntries(orders.map((o) => [o.order_id, o]));

  // Guest share-link flow for Group Orders (no sign-up needed!)
  if (groupCodeParam && !user) {
    return (
      <div className="min-h-screen bg-[#FAF9F6] p-4 sm:p-8">
        <div className="max-w-5xl mx-auto space-y-4">
          <div className="flex items-center justify-between">
            <h1 className="text-xl font-extrabold text-stone-900">
              twiggy <span className="text-orange-600">genie</span> · Group Order
            </h1>
            <a
              href="/"
              className="text-xs font-semibold text-orange-600 hover:underline"
            >
              Sign in / Open Genie
            </a>
          </div>
          <GroupOrderView user={null} initialCode={groupCodeParam} />
        </div>
      </div>
    );
  }

  if (booting) {
    return (
      <div className="min-h-screen bg-[#FAF9F6] flex items-center justify-center text-sm text-stone-500">
        Loading Twiggy Genie...
      </div>
    );
  }

  if (!user || !token) {
    return <AuthModal onAuthenticated={handleAuthenticated} />;
  }

  return (
    <div className="min-h-screen bg-[#FAF9F6] flex flex-col">
      <Header
        user={user}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        cartCount={cart?.item_count ?? 0}
        onOpenCartMobile={() => setMobileCartOpen(true)}
        onLogout={() => void handleLogout()}
        llmLabel={llmLabel}
      />

      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-4 grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div
          className={`${
            activeTab === 'chat'
              ? 'lg:col-span-8 xl:col-span-9 h-[calc(100vh-100px)] min-h-[540px]'
              : activeTab === 'browse'
                ? 'lg:col-span-8 xl:col-span-9'
                : 'lg:col-span-12'
          }`}
        >
          {activeTab === 'chat' && (
            <GenieChat
              user={user}
              suggestions={suggestions}
              liveOrdersById={liveOrdersById}
              onCartChanged={() => void refreshCart()}
              onOrderUpdated={handleOrderUpdated}
              onOpenPreviewModal={(p) => setPreviewModal(p)}
              onCancelOrder={(id) => void handleCancelOrder(id)}
            />
          )}
          {activeTab === 'browse' && (
            <CatalogView
              user={user}
              onAddToCart={handleAddToCart}
              onStartGroupOrder={(restId) => {
                setGroupRestId(restId);
                setActiveTab('group');
              }}
            />
          )}
          {activeTab === 'orders' && (
            <OrdersView
              orders={orders}
              usualOrder={usualOrder}
              onCancelOrder={(id) => void handleCancelOrder(id)}
              onReorderDishIds={(ids) => void handleReorderDishIds(ids)}
            />
          )}
          {activeTab === 'group' && (
            <GroupOrderView
              user={user}
              initialCode={groupCodeParam}
              initialRestaurantId={groupRestId}
              onImportedToCart={() => void refreshCart()}
            />
          )}
          {activeTab === 'profile' && (
            <ProfileView
              user={user}
              token={token}
              onUserUpdated={(updated) => {
                setUser(updated);
                void refreshCart();
                void refreshSuggestions();
              }}
            />
          )}
        </div>

        {(activeTab === 'chat' || activeTab === 'browse') && (
          <div className="hidden lg:block lg:col-span-4 xl:col-span-3 sticky top-20 h-[calc(100vh-100px)] min-h-[520px]">
            <CartPanel
              cart={cart}
              onUpdateQty={(id, q) => void handleUpdateQty(id, q)}
              onRemove={(id) => void handleRemove(id)}
              onClear={() => void handleClear()}
              onPreview={() => void handlePreviewCart()}
              onBrowse={() => setActiveTab('browse')}
            />
          </div>
        )}
      </main>

      {/* Mobile cart drawer */}
      {mobileCartOpen && (
        <div className="lg:hidden fixed inset-0 z-50 bg-stone-900/50 flex justify-end">
          <div className="w-full max-w-sm bg-white h-full p-3 flex flex-col">
            <div className="flex justify-end mb-2">
              <button
                type="button"
                onClick={() => setMobileCartOpen(false)}
                className="p-1.5 rounded-lg bg-stone-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 min-h-0">
              <CartPanel
                cart={cart}
                onUpdateQty={(id, q) => void handleUpdateQty(id, q)}
                onRemove={(id) => void handleRemove(id)}
                onClear={() => void handleClear()}
                onPreview={() => void handlePreviewCart()}
                onBrowse={() => {
                  setMobileCartOpen(false);
                  setActiveTab('browse');
                }}
              />
            </div>
          </div>
        </div>
      )}

      {previewModal && (
        <ConfirmationModal
          preview={previewModal}
          onConfirm={handleConfirmOrder}
          onClose={() => setPreviewModal(null)}
        />
      )}

      {toast && (
        <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-full bg-stone-900 text-white text-xs font-semibold shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}
