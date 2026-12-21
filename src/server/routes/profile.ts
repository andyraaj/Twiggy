import { Router } from 'express';
import { z } from 'zod';
import type { CommerceService } from '../services/commerce.js';
import { requireAuth, type AuthenticatedRequest } from '../auth/middleware.js';

const updateProfileSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  address: z.string().min(3).max(240).optional(),
  city: z.string().min(2).max(60).optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).optional(),
  allergens: z.array(z.string()).optional(),
  default_budget: z.number().min(50).max(100000).optional(),
});

export function createProfileRouter(commerce: CommerceService): Router {
  const router = Router();
  const auth = requireAuth(commerce);

  router.get('/profile', auth, (req: AuthenticatedRequest, res) => {
    res.json({ user: req.user });
  });

  router.patch('/profile', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = updateProfileSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'Invalid profile update.',
          issues: parsed.error.flatten(),
        });
        return;
      }
      const user = await commerce.updateProfile(req.user!.id, parsed.data);
      res.json({ user });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
