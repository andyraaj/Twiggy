import { config, getActiveLlmInfo, type LlmProvider } from '../config.js';

export interface LlmToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LlmToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export type LlmMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: LlmToolCall[] }
  | { role: 'tool'; tool_call_id: string; name: string; content: string };

export interface LlmResponse {
  text: string;
  tool_calls: LlmToolCall[];
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  provider: LlmProvider;
  model: string;
}

// Rough published per-1M-token estimates for transparent eval cost reporting.
function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number {
  const m = model.toLowerCase();
  let inRate = 0.15;
  let outRate = 0.6;
  if (m.includes('gemini-2.5-flash') || m.includes('gemini-2.0-flash')) {
    inRate = 0.15;
    outRate = 0.6;
  } else if (m.includes('gemini-2.5-pro')) {
    inRate = 1.25;
    outRate = 10.0;
  } else if (m.includes('llama-3.3-70b')) {
    inRate = 0.59;
    outRate = 0.79;
  } else if (m.includes('gpt-4o-mini')) {
    inRate = 0.15;
    outRate = 0.6;
  } else if (m.includes('gpt-4o')) {
    inRate = 2.5;
    outRate = 10.0;
  }
  return Number(((inputTokens * inRate + outputTokens * outRate) / 1_000_000).toFixed(6));
}

function cleanJsonSchemaForGemini(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(cleanJsonSchemaForGemini);
  const obj = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === '$schema' || k === 'additionalProperties' || k === 'default') continue;
    out[k] = cleanJsonSchemaForGemini(v);
  }
  return out;
}

async function callGemini(
  messages: LlmMessage[],
  tools: LlmToolDef[],
  apiKey: string,
  model: string,
): Promise<LlmResponse> {
  const systemMsg = messages.find((m) => m.role === 'system');
  const contents: Array<Record<string, unknown>> = [];

  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: m.content }] });
    } else if (m.role === 'assistant') {
      const parts: Array<Record<string, unknown>> = [];
      if (m.content) parts.push({ text: m.content });
      for (const tc of m.tool_calls ?? []) {
        parts.push({ functionCall: { name: tc.name, args: tc.args } });
      }
      contents.push({ role: 'model', parts });
    } else if (m.role === 'tool') {
      let parsed: Record<string, unknown>;
      try {
        const raw = JSON.parse(m.content) as unknown;
        parsed = raw && typeof raw === 'object' && !Array.isArray(raw)
          ? (raw as Record<string, unknown>)
          : { result: raw };
      } catch {
        parsed = { result: m.content };
      }
      contents.push({
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: m.name,
              response: parsed,
            },
          },
        ],
      });
    }
  }

  const body = {
    ...(systemMsg
      ? { systemInstruction: { parts: [{ text: systemMsg.content }] } }
      : {}),
    contents,
    tools: [
      {
        functionDeclarations: tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: cleanJsonSchemaForGemini(t.parameters),
        })),
      },
    ],
    generationConfig: {
      temperature: 0.2,
    },
  };

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 300)}`);
  }
  const data = (await res.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          text?: string;
          functionCall?: { name: string; args?: Record<string, unknown> };
        }>;
      };
    }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
    };
  };

  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const text = parts
    .filter((p) => typeof p.text === 'string')
    .map((p) => p.text)
    .join('')
    .trim();
  const tool_calls: LlmToolCall[] = parts
    .filter((p) => p.functionCall)
    .map((p, idx) => ({
      id: `gem_${Date.now()}_${idx}`,
      name: p.functionCall!.name,
      args: p.functionCall!.args ?? {},
    }));

  const input_tokens = Number(data.usageMetadata?.promptTokenCount ?? 0);
  const output_tokens = Number(data.usageMetadata?.candidatesTokenCount ?? 0);
  return {
    text,
    tool_calls,
    input_tokens,
    output_tokens,
    cost_usd: estimateCostUsd(model, input_tokens, output_tokens),
    provider: 'gemini',
    model,
  };
}

async function callOpenAiCompatible(
  messages: LlmMessage[],
  tools: LlmToolDef[],
  opts: {
    baseUrl: string;
    apiKey: string;
    model: string;
    provider: LlmProvider;
    extraHeaders?: Record<string, string>;
  },
): Promise<LlmResponse> {
  const formattedMessages = messages.map((m) => {
    if (m.role === 'assistant' && m.tool_calls?.length) {
      return {
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.tool_calls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.args ?? {}),
          },
        })),
      };
    }
    if (m.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: m.tool_call_id,
        content: m.content,
      };
    }
    return { role: m.role, content: m.content };
  });

  const res = await fetch(`${opts.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${opts.apiKey}`,
      ...(opts.extraHeaders ?? {}),
    },
    body: JSON.stringify({
      model: opts.model,
      messages: formattedMessages,
      tools: tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      })),
      tool_choice: 'auto',
      temperature: 0.2,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`${opts.provider} API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{
      message?: {
        content?: string | null;
        tool_calls?: Array<{
          id?: string;
          function?: { name: string; arguments?: string };
        }>;
      };
    }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };

  const msg = data.choices?.[0]?.message;
  const text = (msg?.content ?? '').trim();
  const tool_calls: LlmToolCall[] = (msg?.tool_calls ?? []).map((tc, idx) => {
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(tc.function?.arguments || '{}') as Record<string, unknown>;
    } catch {
      args = {};
    }
    return {
      id: tc.id || `tc_${Date.now()}_${idx}`,
      name: tc.function?.name || '',
      args,
    };
  });

  const input_tokens = Number(data.usage?.prompt_tokens ?? 0);
  const output_tokens = Number(data.usage?.completion_tokens ?? 0);
  return {
    text,
    tool_calls,
    input_tokens,
    output_tokens,
    cost_usd: estimateCostUsd(opts.model, input_tokens, output_tokens),
    provider: opts.provider,
    model: opts.model,
  };
}

export async function callConfiguredLlm(
  messages: LlmMessage[],
  tools: LlmToolDef[],
): Promise<LlmResponse> {
  const info = getActiveLlmInfo();
  if (info.provider === 'gemini') {
    return callGemini(messages, tools, config.llm.geminiApiKey, config.llm.geminiModel);
  }
  if (info.provider === 'groq') {
    return callOpenAiCompatible(messages, tools, {
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: config.llm.groqApiKey,
      model: config.llm.groqModel,
      provider: 'groq',
    });
  }
  if (info.provider === 'openrouter') {
    return callOpenAiCompatible(messages, tools, {
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: config.llm.openrouterApiKey,
      model: config.llm.openrouterModel,
      provider: 'openrouter',
      extraHeaders: {
        'HTTP-Referer': config.publicBaseUrl,
        'X-Title': 'Twiggy Genie',
      },
    });
  }
  if (info.provider === 'openai') {
    return callOpenAiCompatible(messages, tools, {
      baseUrl: config.llm.openaiBaseUrl,
      apiKey: config.llm.openaiApiKey,
      model: config.llm.openaiModel,
      provider: 'openai',
    });
  }
  throw new Error('No external LLM API key configured.');
}
