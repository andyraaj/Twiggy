import 'dotenv/config';
import path from 'node:path';

export type LlmProvider = 'gemini' | 'groq' | 'openrouter' | 'openai' | 'deterministic';

function detectProvider(): LlmProvider {
  const explicit = (process.env.LLM_PROVIDER || '').trim().toLowerCase();
  if (
    explicit === 'gemini' ||
    explicit === 'groq' ||
    explicit === 'openrouter' ||
    explicit === 'openai' ||
    explicit === 'deterministic'
  ) {
    return explicit;
  }
  if (process.env.GEMINI_API_KEY) return 'gemini';
  if (process.env.GROQ_API_KEY) return 'groq';
  if (process.env.OPENROUTER_API_KEY) return 'openrouter';
  if (process.env.OPENAI_API_KEY) return 'openai';
  return 'deterministic';
}

export const config = {
  port: Number(process.env.PORT || 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, ''),
  databaseUrl: (process.env.DATABASE_URL || '').trim(),
  sqlitePath: path.resolve(process.env.SQLITE_PATH || './data/twiggy.sqlite'),
  datasetDir: path.resolve(process.env.DATASET_DIR || './data/raw/twiggy_genie_v1'),
  orderStepMs: Math.max(500, Number(process.env.ORDER_STEP_MS || 6000)),
  confirmationTtlSeconds: Math.max(10, Number(process.env.CONFIRMATION_TTL_SECONDS || 300)),
  enableLiveWeather: (process.env.ENABLE_LIVE_WEATHER || 'true').toLowerCase() !== 'false',
  corsOrigins: (process.env.CORS_ORIGINS || '*').trim(),
  llm: {
    provider: detectProvider(),
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    groqApiKey: process.env.GROQ_API_KEY || '',
    groqModel: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
    openrouterApiKey: process.env.OPENROUTER_API_KEY || '',
    openrouterModel: process.env.OPENROUTER_MODEL || 'google/gemini-2.5-flash',
    openaiApiKey: process.env.OPENAI_API_KEY || '',
    openaiBaseUrl: (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
  },
};

export function getActiveLlmInfo(): { provider: LlmProvider; model: string; hasApiKey: boolean } {
  const { provider } = config.llm;
  if (provider === 'gemini' && config.llm.geminiApiKey) {
    return { provider, model: config.llm.geminiModel, hasApiKey: true };
  }
  if (provider === 'groq' && config.llm.groqApiKey) {
    return { provider, model: config.llm.groqModel, hasApiKey: true };
  }
  if (provider === 'openrouter' && config.llm.openrouterApiKey) {
    return { provider, model: config.llm.openrouterModel, hasApiKey: true };
  }
  if (provider === 'openai' && config.llm.openaiApiKey) {
    return { provider, model: config.llm.openaiModel, hasApiKey: true };
  }
  return { provider: 'deterministic', model: 'twiggy-local-planner-v1', hasApiKey: false };
}
