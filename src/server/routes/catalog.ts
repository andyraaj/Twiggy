import { Router } from 'express';
import type { CommerceService } from '../services/commerce.js';
import { buildSuggestions } from '../services/suggestions.js';
import { requireAuth, type AuthenticatedRequest } from '../auth/middleware.js';
import { SUPPORTED_CITIES } from '../../shared/types.js';
import { getActiveLlmInfo } from '../config.js';

function numParam(v: unknown): number | undefined {
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function boolParam(v: unknown): boolean | undefined {
  if (v === undefined || v === '') return undefined;
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  return undefined;
}

export function createCatalogRouter(commerce: CommerceService): Router {
  const router = Router();
  const auth = requireAuth(commerce);

  router.get('/meta', (_req, res) => {
    res.json({
      cities: SUPPORTED_CITIES,
      llm: getActiveLlmInfo(),
      mcp_endpoint: '/mcp',
      eval_token_endpoint: '/api/eval/token',
    });
  });

  router.get('/restaurants', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const allergensParam =
        typeof req.query.exclude_allergens === 'string' && req.query.exclude_allergens.trim()
          ? req.query.exclude_allergens.split(',').map((s) => s.trim())
          : undefined;

      const data = await commerce.searchRestaurants(req.user!, {
        query: typeof req.query.query === 'string' ? req.query.query : undefined,
        city: typeof req.query.city === 'string' ? req.query.city : undefined,
        cuisine: typeof req.query.cuisine === 'string' ? req.query.cuisine : undefined,
        diet: typeof req.query.diet === 'string' ? (req.query.diet as 'veg' | 'jain' | 'eggetarian' | 'nonveg') : undefined,
        veg_only: boolParam(req.query.veg_only),
        jain_only: boolParam(req.query.jain_only),
        max_price: numParam(req.query.max_price),
        min_rating: numParam(req.query.min_rating),
        max_eta_minutes: numParam(req.query.max_eta_minutes),
        min_spice: numParam(req.query.min_spice),
        max_spice: numParam(req.query.max_spice),
        exclude_allergens: allergensParam,
        include_closed: boolParam(req.query.include_closed) ?? true,
        limit: numParam(req.query.limit) ?? 30,
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/restaurants/:id/menu', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const data = await commerce.getMenu(req.user!, {
        restaurant_id: String(req.params.id),
        query: typeof req.query.query === 'string' ? req.query.query : undefined,
        veg_only: boolParam(req.query.veg_only),
        jain_only: boolParam(req.query.jain_only),
        max_price: numParam(req.query.max_price),
        min_spice: numParam(req.query.min_spice),
        max_spice: numParam(req.query.max_spice),
        max_eta_minutes: numParam(req.query.max_eta_minutes),
        safe_only: boolParam(req.query.safe_only),
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.get('/suggestions', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const bundle = await buildSuggestions(commerce, req.user!);
      res.json(bundle);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
