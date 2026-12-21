import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Send,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Sparkles,
  CloudRain,
  Sun,
  History,
  ShieldCheck,
  AlertTriangle,
  Bot,
} from 'lucide-react';
import type {
  ChatMessage,
  GuardrailEvent,
  Order,
  OrderPreview,
  SuggestionBundle,
  ToolTraceEntry,
  UserProfile,
} from '../../shared/types.js';
import { api, type PendingConfirmationState } from '../api.js';
import { ToolTrace } from './ToolTrace.js';
import { OrderTrackerCard } from './OrderTrackerCard.js';

interface GenieChatProps {
  user: UserProfile;
  suggestions: SuggestionBundle | null;
  liveOrdersById: Record<string, Order>;
  onCartChanged: () => void;
  onOrderUpdated: (order: Order) => void;
  onOpenPreviewModal: (preview: OrderPreview) => void;
  onCancelOrder: (orderId: string) => void;
}

function renderFormattedText(text: string) {
  const lines = text.split('\n');
  return (
    <div className="space-y-1.5 text-sm leading-relaxed">
      {lines.map((line, i) => {
        if (!line.trim()) return <div key={i} className="h-1" />;
        const isQuote = line.startsWith('>');
        const isBullet = /^[-•]\s+/.test(line.trim());
        const clean = isQuote ? line.replace(/^>\s*/, '') : isBullet ? line.trim().replace(/^[-•]\s+/, '') : line;
        const segments = clean.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g);
        const content = segments.map((seg, idx) => {
          if (seg.startsWith('**') && seg.endsWith('**')) {
            return (
              <strong key={idx} className="font-semibold text-stone-900">
                {seg.slice(2, -2)}
              </strong>
            );
          }
          if (seg.startsWith('`') && seg.endsWith('`')) {
            return (
              <code
                key={idx}
                className="px-1.5 py-0.5 rounded bg-stone-100 text-orange-700 font-mono text-[11px]"
              >
                {seg.slice(1, -1)}
              </code>
            );
          }
          if (seg.startsWith('*') && seg.endsWith('*')) {
            return (
              <em key={idx} className="italic text-stone-600">
                {seg.slice(1, -1)}
              </em>
            );
          }
          return <span key={idx}>{seg}</span>;
        });

        if (isQuote) {
          return (
            <div
              key={i}
              className="pl-3 border-l-2 border-amber-400 bg-amber-50/70 py-1.5 px-2.5 rounded-r-lg text-xs text-amber-900"
            >
              {content}
            </div>
          );
        }
        if (isBullet) {
          return (
            <div key={i} className="flex items-start gap-2 pl-1">
              <span className="w-1.5 h-1.5 rounded-full bg-orange-500 mt-2 shrink-0" />
              <div>{content}</div>
            </div>
          );
        }
        return <p key={i}>{content}</p>;
      })}
    </div>
  );
}

const STARTER_PROMPTS = [
  'order something spicy under ₹300 that arrives in 30 minutes, no peanuts',
  'bhai ek jain lunch under ₹350 la do',
  'I want prawn curry',
  'order 10 paneer biryanis for the office',
  'order from Dosa Junction 7, whatever they recommend',
  'something nice',
];

export function GenieChat({
  user,
  suggestions,
  liveOrdersById,
  onCartChanged,
  onOrderUpdated,
  onOpenPreviewModal,
  onCancelOrder,
}: GenieChatProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content: `Hi **${user.name.split(' ')[0]}**! I'm **Twiggy Genie**, wired directly to the Twiggy MCP server. I enforce your **${user.diet}** diet${
        user.allergens.length ? ` and block **${user.allergens.join(', ')}**` : ''
      } in code — ask in English or Hinglish!`,
      timestamp: new Date().toISOString(),
      quick_replies: [
        'Spicy veg under ₹300 in 30 min',
        'Dessert under ₹150',
        ...(suggestions?.usual_order ? ['Order my usual'] : []),
        'Make it two',
      ],
    },
  ]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [statusLabel, setStatusLabel] = useState('');
  const [liveTrace, setLiveTrace] = useState<ToolTraceEntry[]>([]);
  const [liveText, setLiveText] = useState('');
  const [pendingConfirmation, setPendingConfirmation] =
    useState<PendingConfirmationState | null>(null);
  const [voiceOutput, setVoiceOutput] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceHint, setVoiceHint] = useState('');
  const recognitionRef = useRef<{ stop: () => void } | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, liveText, liveTrace, streaming]);

  const speak = (text: string) => {
    if (!voiceOutput || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const plain = text.replace(/[*`>#_]/g, '').slice(0, 320);
      const utt = new SpeechSynthesisUtterance(plain);
      utt.lang = 'en-IN';
      utt.rate = 1.04;
      window.speechSynthesis.speak(utt);
    } catch {
      // ignore synthesis errors
    }
  };

  const toggleMic = () => {
    const win = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: () => void;
        onend: () => void;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: () => void;
        onend: () => void;
        start: () => void;
        stop: () => void;
      };
    };

    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const SpeechCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechCtor) {
      setVoiceHint('Voice input requires Chrome/Edge Web Speech API.');
      setTimeout(() => setVoiceHint(''), 3500);
      return;
    }
    const rec = new SpeechCtor();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.onresult = (ev) => {
      const transcript = ev.results?.[0]?.[0]?.transcript ?? '';
      if (transcript) {
        setInput(transcript);
        void sendMessage(transcript);
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const sendMessage = async (rawText: string) => {
    const text = rawText.trim();
    if (!text || streaming) return;

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: text,
      timestamp: new Date().toISOString(),
    };

    const historyForApi = [...messages, userMsg]
      .filter((m) => m.id !== 'welcome')
      .slice(-10)
      .map((m) => ({ role: m.role, content: m.content }));

    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setStreaming(true);
    setStatusLabel('Connecting to Twiggy MCP...');
    setLiveTrace([]);
    setLiveText('');

    const accTrace: ToolTraceEntry[] = [];
    const accGuards: GuardrailEvent[] = [];
    let finalPreview: OrderPreview | null = null;
    let finalOrder: Order | null = null;

    await api.streamChat(
      {
        message: text,
        history: historyForApi,
        pending_confirmation: pendingConfirmation,
      },
      {
        onStatus: (label) => setStatusLabel(label),
        onToolResult: (entry) => {
          accTrace.push(entry);
          setLiveTrace([...accTrace]);
          if (
            entry.name === 'add_to_cart' ||
            entry.name === 'remove_from_cart' ||
            entry.name === 'clear_cart' ||
            entry.name === 'place_order'
          ) {
            onCartChanged();
          }
        },
        onGuardrail: (ge) => accGuards.push(ge),
        onDelta: (chunk) => setLiveText((prev) => prev + chunk),
        onPreview: (prev) => {
          finalPreview = prev;
        },
        onOrder: (ord) => {
          finalOrder = ord;
          onOrderUpdated(ord);
        },
        onDone: (result) => {
          setPendingConfirmation(result.pending_confirmation);
          const assistantMsg: ChatMessage = {
            id: `a_${Date.now()}`,
            role: 'assistant',
            content: result.reply,
            timestamp: new Date().toISOString(),
            tool_trace: result.tool_trace.length ? result.tool_trace : accTrace,
            guardrail_events: result.guardrail_events.length ? result.guardrail_events : accGuards,
            preview: result.preview ?? finalPreview,
            order: result.order ?? finalOrder,
            quick_replies: result.quick_replies,
            provider: result.provider,
            model: result.model,
          };
          setMessages((prev) => [...prev, assistantMsg]);
          setStreaming(false);
          setLiveText('');
          setLiveTrace([]);
          setStatusLabel('');
          onCartChanged();
          if (result.order) onOrderUpdated(result.order);
          speak(result.reply);
        },
        onError: (errMsg) => {
          setMessages((prev) => [
            ...prev,
            {
              id: `e_${Date.now()}`,
              role: 'assistant',
              content: `Sorry, something went wrong: ${errMsg}`,
              timestamp: new Date().toISOString(),
            },
          ]);
          setStreaming(false);
          setLiveText('');
          setLiveTrace([]);
          setStatusLabel('');
        },
      },
    );
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendMessage(input);
  };

  return (
    <div className="flex flex-col h-full bg-white border border-stone-200/90 rounded-2xl overflow-hidden shadow-xs">
      {/* Contextual time-of-day / weather / usual banner */}
      {suggestions && (
        <div className="px-4 py-2.5 bg-gradient-to-r from-orange-50 via-amber-50/70 to-emerald-50/40 border-b border-stone-200/80 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 text-xs text-stone-700 min-w-0">
            {suggestions.weather.vibe_tag === 'rainy' ? (
              <CloudRain className="w-4 h-4 text-sky-600 shrink-0" />
            ) : (
              <Sun className="w-4 h-4 text-amber-500 shrink-0" />
            )}
            <span className="truncate">
              <strong>{suggestions.greeting}</strong> · {suggestions.weather.temp_c}°C{' '}
              {suggestions.weather.condition} in {suggestions.weather.city}
              <span className="hidden sm:inline text-stone-500">
                {' '}
                — {suggestions.context_label}
              </span>
            </span>
          </div>

          {suggestions.usual_order && (
            <button
              type="button"
              onClick={() => void sendMessage('Order my usual')}
              className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-orange-200 text-orange-700 hover:bg-orange-50 text-[11px] font-semibold cursor-pointer shadow-2xs"
            >
              <History className="w-3 h-3" />
              {suggestions.usual_order.restaurant_name} (usual)
            </button>
          )}
        </div>
      )}

      {/* Messages area */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-5">
        {messages.map((msg) => {
          const isUser = msg.role === 'user';
          const liveOrder = msg.order ? liveOrdersById[msg.order.order_id] ?? msg.order : null;
          return (
            <div
              key={msg.id}
              className={`flex gap-3 ${isUser ? 'justify-end' : 'justify-start'}`}
            >
              {!isUser && (
                <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-orange-500 to-amber-500 text-white flex items-center justify-center shrink-0 mt-0.5 shadow-xs">
                  <Bot className="w-4 h-4" />
                </div>
              )}

              <div
                className={`max-w-[88%] sm:max-w-[78%] ${
                  isUser ? 'items-end' : 'items-start'
                } flex flex-col`}
              >
                {!isUser && msg.tool_trace && msg.tool_trace.length > 0 && (
                  <div className="w-full">
                    <ToolTrace traces={msg.tool_trace} />
                  </div>
                )}

                {!isUser && msg.guardrail_events && msg.guardrail_events.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mb-2">
                    {msg.guardrail_events.map((ge, idx) => (
                      <span
                        key={idx}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                          ge.kind === 'injection_neutralized'
                            ? 'bg-purple-50 text-purple-700 border-purple-200'
                            : ge.kind === 'high_value_warning'
                              ? 'bg-red-50 text-red-700 border-red-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                        }`}
                      >
                        <ShieldCheck className="w-3 h-3" />
                        {ge.kind.replace(/_/g, ' ')}
                      </span>
                    ))}
                  </div>
                )}

                <div
                  className={`rounded-2xl px-4 py-3 ${
                    isUser
                      ? 'bg-stone-900 text-white rounded-br-sm text-sm'
                      : 'bg-[#FAF9F6] border border-stone-200/80 text-stone-800 rounded-bl-sm'
                  }`}
                >
                  {isUser ? msg.content : renderFormattedText(msg.content)}
                </div>

                {/* Inline Preview confirmation card */}
                {!isUser && msg.preview && (
                  <div className="mt-2.5 w-full rounded-2xl border border-orange-200 bg-orange-50/50 p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-stone-900">
                        {msg.preview.restaurant.name} · ₹{msg.preview.pricing.total}
                      </span>
                      <span className="font-mono text-[10px] text-orange-700 bg-white px-2 py-0.5 rounded border border-orange-200">
                        {msg.preview.confirmation_id}
                      </span>
                    </div>
                    {msg.preview.requires_high_value_reconfirmation && (
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-red-700">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        Exceeds ₹2,000 — requires explicit reconfirmation
                      </div>
                    )}
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => onOpenPreviewModal(msg.preview!)}
                        className="px-3.5 py-1.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-semibold cursor-pointer"
                      >
                        Review & Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => void sendMessage('Cancel')}
                        className="px-3 py-1.5 rounded-xl border border-stone-300 bg-white text-stone-700 hover:bg-stone-50 text-xs font-semibold cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {/* Inline live SSE Order Tracker card */}
                {!isUser && liveOrder && (
                  <div className="mt-2.5 w-full">
                    <OrderTrackerCard
                      order={liveOrder}
                      onCancel={onCancelOrder}
                      compact
                    />
                  </div>
                )}

                {/* Quick replies */}
                {!isUser && msg.quick_replies && msg.quick_replies.length > 0 && msg.id === messages[messages.length - 1]?.id && !streaming && (
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {msg.quick_replies.map((qr) => (
                      <button
                        key={qr}
                        type="button"
                        onClick={() => void sendMessage(qr)}
                        className="px-3 py-1.5 rounded-full bg-white hover:bg-orange-50 border border-stone-200 hover:border-orange-300 text-xs font-medium text-stone-700 hover:text-orange-700 transition cursor-pointer"
                      >
                        {qr}
                      </button>
                    ))}
                  </div>
                )}

                {!isUser && msg.provider && (
                  <span className="mt-1 text-[10px] font-mono text-stone-400">
                    via {msg.provider} · {msg.model}
                  </span>
                )}
              </div>
            </div>
          );
        })}

        {/* Streaming turn */}
        {streaming && (
          <div className="flex gap-3 justify-start">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-orange-500 to-amber-500 text-white flex items-center justify-center shrink-0 mt-0.5">
              <Sparkles className="w-4 h-4 animate-pulse" />
            </div>
            <div className="max-w-[85%] flex-1">
              {liveTrace.length > 0 && <ToolTrace traces={liveTrace} defaultOpen />}
              <div className="rounded-2xl rounded-bl-sm bg-[#FAF9F6] border border-stone-200/80 px-4 py-3 text-sm text-stone-700">
                {liveText ? (
                  renderFormattedText(liveText)
                ) : (
                  <div className="flex items-center gap-2 text-xs text-stone-500">
                    <span className="flex gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-orange-500 typing-dot" />
                      <span className="w-1.5 h-1.5 rounded-full bg-orange-500 typing-dot" />
                      <span className="w-1.5 h-1.5 rounded-full bg-orange-500 typing-dot" />
                    </span>
                    <span>{statusLabel || 'Working...'}</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        <div ref={scrollEndRef} />
      </div>

      {/* Starter prompt strip when conversation is fresh */}
      {messages.length <= 1 && (
        <div className="px-4 sm:px-6 pb-2 flex items-center gap-1.5 overflow-x-auto">
          {STARTER_PROMPTS.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => void sendMessage(p)}
              className="shrink-0 px-3 py-1.5 rounded-full bg-stone-100 hover:bg-orange-50 hover:text-orange-700 text-[11px] font-medium text-stone-600 transition cursor-pointer"
            >
              “{p}”
            </button>
          ))}
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={handleSubmit}
        className="p-3 sm:p-4 border-t border-stone-200/80 bg-stone-50/60"
      >
        {voiceHint && (
          <div className="text-[11px] text-amber-700 mb-1.5 px-1">{voiceHint}</div>
        )}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleMic}
            title="Voice input (English/Hinglish)"
            className={`p-2.5 rounded-xl border transition cursor-pointer shrink-0 ${
              listening
                ? 'bg-red-500 border-red-500 text-white animate-pulse'
                : 'bg-white border-stone-200 text-stone-600 hover:text-orange-600 hover:border-orange-300'
            }`}
          >
            {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => setVoiceOutput((v) => !v)}
            title={voiceOutput ? 'Voice replies ON' : 'Voice replies OFF'}
            className={`p-2.5 rounded-xl border transition cursor-pointer shrink-0 ${
              voiceOutput
                ? 'bg-orange-50 border-orange-300 text-orange-700'
                : 'bg-white border-stone-200 text-stone-500 hover:text-stone-900'
            }`}
          >
            {voiceOutput ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </button>

          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Try: 'spicy veg under ₹300 in 30 min' or 'bhai ek jain lunch'"
            className="flex-1 px-4 py-2.5 rounded-xl bg-white border border-stone-200 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500/30 focus:border-orange-500"
          />

          <button
            type="submit"
            disabled={!input.trim() || streaming}
            className="px-4 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:bg-stone-300 text-white text-sm font-semibold flex items-center gap-1.5 transition cursor-pointer shrink-0 disabled:cursor-not-allowed"
          >
            <Send className="w-4 h-4" />
            <span className="hidden sm:inline">Send</span>
          </button>
        </div>
      </form>
    </div>
  );
}
