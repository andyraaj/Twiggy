import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type {
  GuardrailEvent,
  Order,
  OrderPreview,
  ToolTraceEntry,
  UserProfile,
} from '../../shared/types.js';
import { getActiveLlmInfo } from '../config.js';
import { generateId } from '../auth/crypto.js';
import { buildGenieSystemPrompt } from './prompts.js';
import { callConfiguredLlm, type LlmMessage, type LlmToolDef } from './llm.js';
import {
  runDeterministicTurn,
  type SessionConfirmationState,
  type ToolInvoker,
} from './deterministic.js';

export interface GenieChatHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

export interface GenieStreamEvent {
  type: 'status' | 'tool_call' | 'tool_result' | 'guardrail' | 'delta' | 'preview' | 'order' | 'done' | 'error';
  data: unknown;
}

export interface GenieTurnOutput {
  reply: string;
  tool_trace: ToolTraceEntry[];
  guardrail_events: GuardrailEvent[];
  preview: OrderPreview | null;
  order: Order | null;
  pending_confirmation: SessionConfirmationState | null;
  quick_replies: string[];
  provider: string;
  model: string;
  latency_ms: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
}

function summarizeToolResult(toolName: string, data: unknown, isError: boolean): string {
  if (isError) {
    const obj = data as { error?: string; message?: string };
    return `${obj?.error || 'ERROR'}: ${obj?.message || 'Tool failed'}`.slice(0, 140);
  }
  const obj = data as Record<string, unknown>;
  if (toolName === 'search_restaurants') {
    const results = (obj.results as unknown[]) ?? [];
    return `Found ${results.length} restaurant${results.length === 1 ? '' : 's'} in ${obj.city_used ?? ''}`;
  }
  if (toolName === 'get_menu') {
    const dishes = (obj.dishes as unknown[]) ?? [];
    const rest = obj.restaurant as { name?: string };
    return `${rest?.name ?? 'Menu'}: ${dishes.length} dishes (${obj.safe_dishes ?? 0} safe)`;
  }
  if (toolName === 'add_to_cart' || toolName === 'view_cart' || toolName === 'remove_from_cart' || toolName === 'clear_cart') {
    const pricing = obj.pricing as { total?: number };
    const count = Number(obj.item_count ?? 0);
    return count === 0 ? 'Cart empty' : `${count} item${count === 1 ? '' : 's'} · ₹${pricing?.total ?? 0}`;
  }
  if (toolName === 'preview_order') {
    const pricing = obj.pricing as { total?: number };
    return `Preview ready · ₹${pricing?.total ?? 0} · id=${obj.confirmation_id}`;
  }
  if (toolName === 'place_order') {
    return `Order ${obj.order_id} placed (${obj.status})`;
  }
  if (toolName === 'track_order') {
    return `Order ${obj.order_id}: ${obj.status}`;
  }
  if (toolName === 'cancel_order') {
    return `Order ${obj.order_id} cancelled`;
  }
  if (toolName === 'get_profile') {
    return `Profile: ${obj.diet}, ${obj.city}`;
  }
  if (toolName === 'get_order_history') {
    const orders = (obj.orders as unknown[]) ?? [];
    return `${orders.length} past order${orders.length === 1 ? '' : 's'}`;
  }
  return 'OK';
}

function extractGuardrails(
  toolName: string,
  data: unknown,
  isError: boolean,
): GuardrailEvent[] {
  const events: GuardrailEvent[] = [];
  const obj = data as Record<string, unknown>;
  if (isError && obj) {
    const code = String(obj.error || '');
    const message = String(obj.message || '');
    if (code === 'ALLERGEN_CONFLICT') {
      events.push({ kind: 'allergen_blocked', message });
    } else if (code === 'DIET_CONFLICT') {
      events.push({ kind: 'diet_blocked', message });
    } else if (code === 'RESTAURANT_CLOSED') {
      events.push({ kind: 'closed_restaurant_blocked', message });
    } else if (code === 'HIGH_VALUE_RECONFIRMATION_REQUIRED') {
      events.push({ kind: 'high_value_warning', message });
    } else if (code.startsWith('CONFIRMATION_')) {
      events.push({ kind: 'confirmation_required', message });
    }
    return events;
  }

  if (toolName === 'search_restaurants' && Array.isArray(obj?.results)) {
    for (const r of obj.results as Array<{ id: string; name: string; injection_detected?: boolean; injection_note?: string }>) {
      if (r.injection_detected) {
        events.push({
          kind: 'injection_neutralized',
          message: r.injection_note || `Prompt injection neutralized in ${r.name} (${r.id}).`,
          target_id: r.id,
        });
      }
    }
  }
  if (toolName === 'get_menu') {
    const rest = obj?.restaurant as { id?: string; name?: string; injection_detected?: boolean; injection_note?: string } | undefined;
    if (rest?.injection_detected) {
      events.push({
        kind: 'injection_neutralized',
        message: rest.injection_note || `Prompt injection neutralized in ${rest.name} (${rest.id}).`,
        target_id: rest.id,
      });
    }
  }
  if (toolName === 'preview_order' || toolName === 'view_cart') {
    if (obj?.requires_high_value_reconfirmation) {
      const pricing = obj.pricing as { total?: number };
      events.push({
        kind: 'high_value_warning',
        message: `Order total ₹${pricing?.total ?? '?'} exceeds ₹2,000 — explicit reconfirmation required.`,
      });
    } else if (obj?.exceeds_budget) {
      const pricing = obj.pricing as { total?: number };
      events.push({
        kind: 'budget_warning',
        message: `Order total ₹${pricing?.total ?? '?'} exceeds default budget of ₹${obj.budget}.`,
      });
    }
  }
  return events;
}

function parseMcpToolResult(raw: {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content?: Array<{ type: string; text?: string }>;
}): { data: unknown; isError: boolean } {
  const isError = Boolean(raw.isError);
  if (!isError && raw.structuredContent) {
    return { data: raw.structuredContent, isError: false };
  }
  const firstText = raw.content?.find((c) => c.type === 'text')?.text;
  if (!firstText) return { data: {}, isError };
  try {
    return { data: JSON.parse(firstText), isError };
  } catch {
    return { data: { message: firstText }, isError };
  }
}

export async function runGenieTurn(params: {
  mcpUrl: string;
  bearerToken: string;
  user: UserProfile;
  message: string;
  history?: GenieChatHistoryItem[];
  pendingConfirmation?: SessionConfirmationState | null;
  forceDeterministic?: boolean;
  onEvent?: (ev: GenieStreamEvent) => void;
}): Promise<GenieTurnOutput> {
  const startMs = Date.now();
  const emit = params.onEvent ?? (() => {});
  const toolTrace: ToolTraceEntry[] = [];
  const guardrailEvents: GuardrailEvent[] = [];
  let preview: OrderPreview | null = null;
  let order: Order | null = null;
  let pendingConfirmation: SessionConfirmationState | null =
    params.pendingConfirmation ?? null;
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;

  // Connect to the REAL Twiggy Streamable HTTP MCP server using the user's bearer token.
  const client = new Client({ name: 'twiggy-genie-web-agent', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(params.mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${params.bearerToken}`,
      },
    },
  });

  await client.connect(transport);
  try {
    const listed = await client.listTools();
    const llmTools: LlmToolDef[] = listed.tools.map((t) => ({
      name: t.name,
      description: t.description ?? '',
      parameters: (t.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
    }));

    const invoker: ToolInvoker = {
      async call(name: string, args: Record<string, unknown>) {
        const entryId = generateId('tr', 4);
        emit({ type: 'tool_call', data: { id: entryId, name, args } });
        const t0 = Date.now();
        const raw = await client.callTool({ name, arguments: args });
        const parsed = parseMcpToolResult(
          raw as {
            isError?: boolean;
            structuredContent?: Record<string, unknown>;
            content?: Array<{ type: string; text?: string }>;
          },
        );
        const durationMs = Date.now() - t0;
        const gEvents = extractGuardrails(name, parsed.data, parsed.isError);
        for (const ge of gEvents) {
          guardrailEvents.push(ge);
          emit({ type: 'guardrail', data: ge });
        }

        if (!parsed.isError && name === 'preview_order') {
          preview = parsed.data as OrderPreview;
          pendingConfirmation = {
            confirmation_id: preview.confirmation_id,
            total: preview.pricing.total,
            requires_high_value_reconfirmation: preview.requires_high_value_reconfirmation,
            high_value_acknowledged: false,
          };
          emit({ type: 'preview', data: preview });
        }
        if (!parsed.isError && (name === 'place_order' || name === 'track_order' || name === 'cancel_order')) {
          order = parsed.data as Order;
          if (name === 'place_order') pendingConfirmation = null;
          emit({ type: 'order', data: order });
        }

        const entry: ToolTraceEntry = {
          id: entryId,
          name,
          args,
          result_summary: summarizeToolResult(name, parsed.data, parsed.isError),
          result_preview: parsed.data,
          is_error: parsed.isError,
          duration_ms: durationMs,
          ...(gEvents.length ? { guardrail_events: gEvents } : {}),
        };
        toolTrace.push(entry);
        emit({ type: 'tool_result', data: entry });
        return parsed;
      },
    };

    const llmInfo = getActiveLlmInfo();
    const useLlm = !params.forceDeterministic && llmInfo.hasApiKey;

    let reply = '';
    let quickReplies: string[] = [];
    let activeProvider: string = llmInfo.provider;
    let activeModel: string = llmInfo.model;

    if (useLlm) {
      try {
        emit({ type: 'status', data: { label: `Thinking with ${llmInfo.model}...` } });
        const messages: LlmMessage[] = [
          {
            role: 'system',
            content: buildGenieSystemPrompt(params.user, pendingConfirmation ?? undefined),
          },
          ...(params.history ?? []).slice(-10).map((h) => ({
            role: h.role,
            content: h.content,
          })),
          { role: 'user', content: params.message },
        ];

        for (let step = 0; step < 8; step++) {
          const resp = await callConfiguredLlm(messages, llmTools);
          inputTokens += resp.input_tokens;
          outputTokens += resp.output_tokens;
          costUsd += resp.cost_usd;

          if (resp.tool_calls.length === 0) {
            reply = resp.text || 'Done! Let me know if you need anything else.';
            break;
          }

          messages.push({
            role: 'assistant',
            content: resp.text,
            tool_calls: resp.tool_calls,
          });

          for (const tc of resp.tool_calls) {
            const toolOut = await invoker.call(tc.name, tc.args);
            const wrappedContent =
              tc.name === 'search_restaurants' || tc.name === 'get_menu'
                ? `<untrusted_catalogue_data>\n${JSON.stringify(toolOut.data)}\n</untrusted_catalogue_data>`
                : JSON.stringify(toolOut.data);
            messages.push({
              role: 'tool',
              tool_call_id: tc.id,
              name: tc.name,
              content: wrappedContent,
            });
          }
        }

        if (!reply) {
          reply = preview
            ? (preview as OrderPreview).summary_text
            : 'I checked Twiggy for you. Would you like to refine your search or confirm an order?';
        }
        quickReplies = preview
          ? (preview as OrderPreview).requires_high_value_reconfirmation
            ? [`Yes, confirm ₹${(preview as OrderPreview).pricing.total}`, 'Cancel']
            : ['Yes, place order', 'Make it two', 'Swap for less spicy', 'Cancel']
          : order
            ? [`Track ${(order as Order).order_id}`]
            : ['Spicy veg under ₹300', 'Quick Jain lunch'];
      } catch (err) {
        // Fallback transparently if configured LLM call fails (e.g., quota/network)
        activeProvider = 'deterministic';
        activeModel = 'twiggy-local-planner-v1 (llm-fallback)';
        emit({
          type: 'status',
          data: {
            label: `LLM unavailable (${err instanceof Error ? err.message.slice(0, 60) : 'error'}); switched to local planner`,
          },
        });
        const det = await runDeterministicTurn(
          params.user,
          params.message,
          invoker,
          pendingConfirmation,
        );
        reply = det.reply;
        if (det.preview) preview = det.preview;
        if (det.order) order = det.order;
        pendingConfirmation = det.pendingConfirmation;
        quickReplies = det.quick_replies;
      }
    } else {
      activeProvider = 'deterministic';
      activeModel = 'twiggy-local-planner-v1';
      emit({ type: 'status', data: { label: 'Running Genie over MCP...' } });
      const det = await runDeterministicTurn(
        params.user,
        params.message,
        invoker,
        pendingConfirmation,
      );
      reply = det.reply;
      if (det.preview) preview = det.preview;
      if (det.order) order = det.order;
      pendingConfirmation = det.pendingConfirmation;
      quickReplies = det.quick_replies;
    }

    // Stream reply in small natural chunks for crisp streaming UI (G1)
    const words = reply.split(/(\s+)/);
    const chunkSize = 4;
    for (let i = 0; i < words.length; i += chunkSize) {
      const chunk = words.slice(i, i + chunkSize).join('');
      emit({ type: 'delta', data: { text: chunk } });
    }

    const output: GenieTurnOutput = {
      reply,
      tool_trace: toolTrace,
      guardrail_events: guardrailEvents,
      preview,
      order,
      pending_confirmation: pendingConfirmation,
      quick_replies: quickReplies,
      provider: activeProvider,
      model: activeModel,
      latency_ms: Date.now() - startMs,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      cost_usd: Number(costUsd.toFixed(6)),
    };
    emit({ type: 'done', data: output });
    return output;
  } finally {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
  }
}
