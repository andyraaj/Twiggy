import { useState, type FormEvent } from 'react';
import { Save, Copy, Check, Eye, EyeOff, Terminal, ShieldCheck } from 'lucide-react';
import { KNOWN_ALLERGENS, SUPPORTED_CITIES, type UserProfile } from '../../shared/types.js';
import { api, ApiError } from '../api.js';

interface ProfileViewProps {
  user: UserProfile;
  token: string;
  onUserUpdated: (user: UserProfile) => void;
}

export function ProfileView({ user, token, onUserUpdated }: ProfileViewProps) {
  const [name, setName] = useState(user.name);
  const [city, setCity] = useState(user.city);
  const [address, setAddress] = useState(user.address);
  const [diet, setDiet] = useState(user.diet);
  const [allergens, setAllergens] = useState<string[]>(user.allergens);
  const [budget, setBudget] = useState(user.default_budget);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const mcpUrl = `${origin}/mcp`;

  const cursorConfig = JSON.stringify(
    {
      mcpServers: {
        twiggy: {
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${showToken ? token : '<YOUR_BEARER_TOKEN>'}`,
          },
        },
      },
    },
    null,
    2,
  );

  const curlSnippet = `curl -X POST ${origin}/api/eval/token \\
  -H "Content-Type: application/json" \\
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'`;

  const copyText = async (key: string, val: string) => {
    await navigator.clipboard?.writeText(val);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMsg('');
    setErr('');
    try {
      const res = await api.updateProfile({
        name,
        city,
        address,
        diet,
        allergens,
        default_budget: budget,
      });
      onUserUpdated(res.user);
      setMsg('Profile updated! All MCP guardrails immediately use your new preferences.');
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Update failed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <form
        onSubmit={handleSave}
        className="lg:col-span-6 bg-white rounded-2xl border border-stone-200 p-6 space-y-4 shadow-xs"
      >
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-emerald-600" />
          <div>
            <h2 className="font-bold text-stone-900">Safety Profile & Address</h2>
            <p className="text-xs text-stone-500">
              Guardrails enforce these rules inside the server for both Genie and external MCP clients.
            </p>
          </div>
        </div>

        {msg && (
          <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
            {msg}
          </div>
        )}
        {err && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
            {err}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">Name</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">City</label>
            <select
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm bg-white"
            >
              {SUPPORTED_CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-stone-700 mb-1">
            Locked delivery address
          </label>
          <input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm"
          />
          <p className="text-[11px] text-stone-400 mt-1">
            MCP tools cannot override this address (protects against prompt injections).
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">Diet</label>
            <select
              value={diet}
              onChange={(e) => setDiet(e.target.value as typeof diet)}
              className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm bg-white"
            >
              <option value="veg">Vegetarian</option>
              <option value="jain">Jain</option>
              <option value="eggetarian">Eggetarian</option>
              <option value="nonveg">Non-Vegetarian</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Default budget (₹)
            </label>
            <input
              type="number"
              min={50}
              max={100000}
              value={budget}
              onChange={(e) => setBudget(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-xl border border-stone-200 text-sm"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-stone-700 mb-1.5">
            Allergens blocked in code
          </label>
          <div className="flex flex-wrap gap-1.5">
            {KNOWN_ALLERGENS.map((a) => {
              const active = allergens.includes(a);
              return (
                <button
                  key={a}
                  type="button"
                  onClick={() =>
                    setAllergens((prev) =>
                      prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a],
                    )
                  }
                  className={`px-3 py-1 rounded-full text-xs font-semibold border cursor-pointer ${
                    active
                      ? 'bg-red-50 border-red-300 text-red-700'
                      : 'bg-stone-50 border-stone-200 text-stone-600'
                  }`}
                >
                  {a.replace('_', ' ')}
                </button>
              );
            })}
          </div>
        </div>

        <button
          type="submit"
          disabled={saving}
          className="px-5 py-2.5 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-sm font-semibold flex items-center gap-2 cursor-pointer"
        >
          <Save className="w-4 h-4" />
          {saving ? 'Saving...' : 'Save Safety Profile'}
        </button>
      </form>

      {/* MCP Connection Card */}
      <div className="lg:col-span-6 bg-white rounded-2xl border border-stone-200 p-6 space-y-4 shadow-xs">
        <div className="flex items-center gap-2">
          <Terminal className="w-5 h-5 text-orange-600" />
          <div>
            <h2 className="font-bold text-stone-900">Connect External AI Assistants (MCP)</h2>
            <p className="text-xs text-stone-500">
              Use the exact same Twiggy tools from Claude Desktop, Cursor, or MCP Inspector.
            </p>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-semibold text-stone-700">Streamable HTTP Endpoint</div>
          <div className="flex items-center gap-2">
            <code className="flex-1 px-3 py-2 rounded-xl bg-stone-100 font-mono text-xs text-stone-800 truncate">
              {mcpUrl}
            </code>
            <button
              type="button"
              onClick={() => void copyText('url', mcpUrl)}
              className="p-2 rounded-xl border border-stone-200 hover:bg-stone-100 cursor-pointer"
            >
              {copiedKey === 'url' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4 text-stone-600" />}
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-xs font-semibold text-stone-700">Your Bearer Token</div>
          <div className="flex items-center gap-2">
            <code className="flex-1 px-3 py-2 rounded-xl bg-stone-100 font-mono text-xs text-stone-800 truncate">
              {showToken ? token : `${token.slice(0, 8)}••••••••••••••••••••`}
            </code>
            <button
              type="button"
              onClick={() => setShowToken((s) => !s)}
              className="p-2 rounded-xl border border-stone-200 hover:bg-stone-100 cursor-pointer"
            >
              {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => void copyText('tok', token)}
              className="p-2 rounded-xl border border-stone-200 hover:bg-stone-100 cursor-pointer"
            >
              {copiedKey === 'tok' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4 text-stone-600" />}
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-stone-700">Cursor / MCP Client JSON</span>
            <button
              type="button"
              onClick={() => void copyText('cfg', cursorConfig)}
              className="text-[11px] font-semibold text-orange-600 hover:underline cursor-pointer"
            >
              {copiedKey === 'cfg' ? 'Copied!' : 'Copy JSON'}
            </button>
          </div>
          <pre className="p-3.5 rounded-xl bg-stone-900 text-stone-100 font-mono text-[11px] overflow-x-auto">
            {cursorConfig}
          </pre>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-stone-700">Fresh Eval Test Token API</span>
            <button
              type="button"
              onClick={() => void copyText('curl', curlSnippet)}
              className="text-[11px] font-semibold text-orange-600 hover:underline cursor-pointer"
            >
              {copiedKey === 'curl' ? 'Copied!' : 'Copy curl'}
            </button>
          </div>
          <pre className="p-3.5 rounded-xl bg-stone-900 text-emerald-300 font-mono text-[11px] overflow-x-auto">
            {curlSnippet}
          </pre>
        </div>
      </div>
    </div>
  );
}
