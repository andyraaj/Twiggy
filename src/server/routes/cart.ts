import { Router } from 'express';
import { z } from 'zod';
import type { CommerceService } from '../services/commerce.js';
import { requireAuth, type AuthenticatedRequest } from '../auth/middleware.js';

const addItemSchema = z.object({
  dish_id: z.string().min(1),
  quantity: z.number().int().min(1).max(50).optional(),
  mode: z.enum(['add', 'set']).optional(),
  replace_cart: z.boolean().optional(),
});

const patchItemSchema = z.object({
  quantity: z.number().int().min(0).max(50),
});

const previewSchema = z.object({
  delivery_instructions: z.string().max(280).optional(),
});

export function createCartRouter(commerce: CommerceService): Router {
  const router = Router();
  const auth = requireAuth(commerce);

  router.get('/cart', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      res.json(await commerce.viewCart(req.user!));
    } catch (err) {
      next(err);
    }
  });

  router.post('/cart/items', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = addItemSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid cart item payload.' });
        return;
      }
      res.json(await commerce.addToCart(req.user!, parsed.data));
    } catch (err) {
      next(err);
    }
  });

  router.patch('/cart/items/:dishId', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = patchItemSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid quantity.' });
        return;
      }
      res.json(await commerce.updateCartItemQuantity(req.user!, String(req.params.dishId), parsed.data.quantity));
    } catch (err) {
      next(err);
    }
  });

  router.delete('/cart/items/:dishId', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      res.json(await commerce.removeFromCart(req.user!, String(req.params.dishId)));
    } catch (err) {
      next(err);
    }
  });

  router.delete('/cart', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      res.json(await commerce.clearCart(req.user!));
    } catch (err) {
      next(err);
    }
  });

  router.post('/cart/preview', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = previewSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid preview payload.' });
        return;
      }
      res.json(await commerce.previewOrder(req.user!, parsed.data));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
