import { Router } from 'express';
import { z } from 'zod';
import type { CommerceService } from '../services/commerce.js';
import { requireAuth, type AuthenticatedRequest } from '../auth/middleware.js';

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  name: z.string().min(1).max(80),
  city: z.string().optional(),
  address: z.string().optional(),
  diet: z.string().optional(),
  allergens: z.array(z.string()).optional(),
  default_budget: z.number().positive().optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const evalTokenSchema = z.object({
  diet: z.string().optional(),
  allergens: z.array(z.string()).optional(),
  city: z.string().optional(),
  budget: z.number().positive().optional(),
  default_budget: z.number().positive().optional(),
  address: z.string().optional(),
  name: z.string().optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
});

export function createAuthRouter(commerce: CommerceService): Router {
  const router = Router();
  const auth = requireAuth(commerce);

  router.post('/auth/signup', async (req, res, next) => {
    try {
      const parsed = signupSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'Invalid signup payload.',
          issues: parsed.error.flatten(),
        });
        return;
      }
      const result = await commerce.signup(parsed.data);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/login', async (req, res, next) => {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'Please provide a valid email and password.',
        });
        return;
      }
      const result = await commerce.login(parsed.data.email, parsed.data.password);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/logout', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.authToken) {
        await commerce.revokeToken(req.authToken);
      }
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // Required automated-evaluation contract:
  // POST /api/eval/token -> {"diet": "veg"|"jain"|"eggetarian"|"nonveg", "allergens": [...], "city": "...", "budget": 500}
  // returns {"token": "...", "user": {...}}
  router.post('/eval/token', async (req, res, next) => {
    try {
      const parsed = evalTokenSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'Invalid eval profile payload.',
          issues: parsed.error.flatten(),
        });
        return;
      }
      const budget = parsed.data.budget ?? parsed.data.default_budget ?? 500;
      const result = await commerce.createEvalUser({
        diet: parsed.data.diet,
        allergens: parsed.data.allergens,
        city: parsed.data.city,
        budget,
        address: parsed.data.address,
        name: parsed.data.name,
        lat: parsed.data.lat,
        lng: parsed.data.lng,
      });
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
