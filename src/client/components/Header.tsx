import {
  MessageSquare,
  Store,
  Package,
  Users,
  UserCog,
  LogOut,
  ShoppingBag,
  ShieldAlert,
  MapPin,
  Utensils,
} from 'lucide-react';
import type { UserProfile } from '../../shared/types.js';

export type AppTab = 'chat' | 'browse' | 'orders' | 'group' | 'profile';

interface HeaderProps {
  user: UserProfile;
  activeTab: AppTab;
  onTabChange: (tab: AppTab) => void;
  cartCount: number;
  onOpenCartMobile: () => void;
  onLogout: () => void;
  llmLabel: string;
}

const DIET_STYLE: Record<string, { label: string; cls: string }> = {
  veg: { label: 'Veg', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  jain: { label: 'Jain', cls: 'bg-teal-50 text-teal-700 border-teal-200' },
  eggetarian: { label: 'Egg', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  nonveg: { label: 'Non-Veg', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
};

export function Header({
  user,
  activeTab,
  onTabChange,
  cartCount,
  onOpenCartMobile,
  onLogout,
  llmLabel,
}: HeaderProps) {
  const dietMeta = DIET_STYLE[user.diet] ?? DIET_STYLE.veg;
  const navItems: Array<{ id: AppTab; label: string; icon: typeof MessageSquare }> = [
    { id: 'chat', label: 'Genie', icon: MessageSquare },
    { id: 'browse', label: 'Browse', icon: Store },
    { id: 'orders', label: 'Orders', icon: Package },
    { id: 'group', label: 'Group', icon: Users },
    { id: 'profile', label: 'Profile & MCP', icon: UserCog },
  ];

  return (
    <header className="sticky top-0 z-30 bg-white/90 backdrop-blur-md border-b border-stone-200/80">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
        {/* Logo */}
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => onTabChange('chat')}
            className="flex items-center gap-2.5 shrink-0 cursor-pointer"
          >
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-orange-500 to-amber-500 flex items-center justify-center shadow-sm shadow-orange-500/20">
              <Utensils className="w-4.5 h-4.5 text-white" />
            </div>
            <div className="text-left leading-none">
              <div className="font-extrabold text-stone-900 tracking-tight text-base">
                twiggy <span className="text-orange-600">genie</span>
              </div>
              <div className="text-[10px] font-mono text-stone-400 mt-0.5 hidden sm:block">
                MCP · {llmLabel}
              </div>
            </div>
          </button>

          {/* Nav pills */}
          <nav className="hidden md:flex items-center gap-1 ml-4 bg-stone-100/80 p-1 rounded-xl">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onTabChange(item.id)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    active
                      ? 'bg-white text-stone-900 shadow-sm'
                      : 'text-stone-600 hover:text-stone-900'
                  }`}
                >
                  <item.icon className={`w-3.5 h-3.5 ${active ? 'text-orange-600' : ''}`} />
                  {item.label}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Safety chips + actions */}
        <div className="flex items-center gap-2">
          <div className="hidden xl:flex items-center gap-1.5 mr-1">
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-stone-100 text-stone-700">
              <MapPin className="w-3 h-3 text-orange-500" />
              {user.city}
            </span>
            <span
              className={`inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold border ${dietMeta.cls}`}
            >
              {dietMeta.label}
            </span>
            {user.allergens.length > 0 && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-red-50 text-red-700 border border-red-200">
                <ShieldAlert className="w-3 h-3" />
                No {user.allergens.join(', ')}
              </span>
            )}
            <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
              ₹{user.default_budget}
            </span>
          </div>

          <button
            type="button"
            onClick={onOpenCartMobile}
            className="lg:hidden relative inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-orange-50 border border-orange-200 text-orange-700 text-xs font-semibold cursor-pointer"
          >
            <ShoppingBag className="w-4 h-4" />
            <span>{cartCount}</span>
          </button>

          <button
            type="button"
            onClick={onLogout}
            title="Sign out"
            className="p-2 rounded-xl text-stone-500 hover:text-stone-900 hover:bg-stone-100 transition cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Mobile bottom nav strip */}
      <div className="md:hidden flex items-center gap-1 px-3 pb-2 overflow-x-auto">
        {navItems.map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onTabChange(item.id)}
              className={`shrink-0 flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold ${
                active ? 'bg-stone-900 text-white' : 'bg-stone-100 text-stone-600'
              }`}
            >
              <item.icon className="w-3 h-3" />
              {item.label}
            </button>
          );
        })}
      </div>
    </header>
  );
}
