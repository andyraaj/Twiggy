import { useState } from 'react';
import { ChevronDown, ChevronRight, Wrench, ShieldCheck, AlertTriangle, XCircle } from 'lucide-react';
import type { ToolTraceEntry } from '../../shared/types.js';

interface ToolTraceProps {
  traces: ToolTraceEntry[];
  defaultOpen?: boolean;
}

export function ToolTrace({ traces, defaultOpen = false }: ToolTraceProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  if (!traces || traces.length === 0) return null;

  const guardrailCount = traces.reduce(
    (s, t) => s + (t.guardrail_events?.length ?? 0),
    0,
  );
  const totalMs = traces.reduce((s, t) => s + (t.duration_ms ?? 0), 0);

  return (
    <div className="mb-2.5 rounded-xl border border-stone-200/80 bg-stone-50/90 overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-stone-100/70 transition cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          <Wrench className="w-3.5 h-3.5 text-orange-600 shrink-0" />
          <span className="text-[11px] font-semibold text-stone-700 truncate">
            {traces.length} MCP tool call{traces.length === 1 ? '' : 's'}
          </span>
          <span className="text-[10px] font-mono text-stone-400">{totalMs}ms</span>
          {guardrailCount > 0 && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-800 text-[10px] font-semibold">
              <ShieldCheck className="w-3 h-3" />
              {guardrailCount} guard{guardrailCount === 1 ? '' : 's'}
            </span>
          )}
        </div>
        {open ? (
          <ChevronDown className="w-3.5 h-3.5 text-stone-400 shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-stone-400 shrink-0" />
        )}
      </button>

      {open && (
        <div className="border-t border-stone-200/80 divide-y divide-stone-200/60 bg-white">
          {traces.map((t) => {
            const isExp = expandedId === t.id;
            return (
              <div key={t.id} className="text-xs">
                <button
                  type="button"
                  onClick={() => setExpandedId(isExp ? null : t.id)}
                  className="w-full px-3 py-2 flex items-start justify-between gap-2 hover:bg-stone-50 text-left cursor-pointer"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {t.is_error ? (
                        <XCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                      ) : (
                        <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                      )}
                      <code className="font-mono font-semibold text-[11px] text-stone-900">
                        {t.name}
                      </code>
                      <span className="text-[10px] font-mono text-stone-400">
                        {t.duration_ms}ms
                      </span>
                    </div>
                    <p className="text-[11px] text-stone-600 mt-0.5 truncate">
                      {t.result_summary}
                    </p>
                    {t.guardrail_events?.map((ge, idx) => (
                      <div
                        key={idx}
                        className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-medium"
                      >
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>{ge.message}</span>
                      </div>
                    ))}
                  </div>
                  <span className="text-[10px] font-mono text-stone-400 shrink-0 mt-0.5">
                    {isExp ? 'hide' : 'json'}
                  </span>
                </button>
                {isExp && (
                  <div className="px-3 pb-2.5 bg-stone-900 text-stone-100 font-mono text-[10px] overflow-x-auto max-h-48 overflow-y-auto">
                    <div className="pt-2 text-amber-300">args:</div>
                    <pre className="whitespace-pre-wrap break-all">
                      {JSON.stringify(t.args, null, 2)}
                    </pre>
                    {t.result_preview !== undefined && (
                      <>
                        <div className="pt-2 text-emerald-300">result:</div>
                        <pre className="whitespace-pre-wrap break-all">
                          {JSON.stringify(t.result_preview, null, 2).slice(0, 1800)}
                        </pre>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
