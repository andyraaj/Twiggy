import { Router } from 'express';
import { z } from 'zod';
import type { CommerceService } from '../services/commerce.js';
import { requireAuth, type AuthenticatedRequest } from '../auth/middleware.js';

const placeOrderSchema = z.object({
  confirmation_id: z.string().min(1),
  confirm_high_value: z.boolean().optional(),
});

const cancelOrderSchema = z.object({
  reason: z.string().max(200).optional(),
});

export function createOrdersRouter(commerce: CommerceService): Router {
  const router = Router();
  const auth = requireAuth(commerce);

  router.get('/orders', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const orders = await commerce.listOrders(req.user!, 25);
      const usual_order = await commerce.getUsualOrder(req.user!);
      res.json({ orders, usual_order });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = placeOrderSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: 'CONFIRMATION_REQUIRED',
          message: 'confirmation_id from preview_order is required.',
        });
        return;
      }
      const order = await commerce.placeOrder(req.user!, parsed.data);
      res.status(201).json(order);
    } catch (err) {
      next(err);
    }
  });

  // SSE live stream of all order status updates for the authenticated user (G3)
  router.get('/orders/stream', auth, (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    res.write(`event: connected\ndata: ${JSON.stringify({ user_id: userId })}\n\n`);

    const unsubscribe = commerce.simulator.onUpdate((payload) => {
      if (payload.user_id !== userId) return;
      res.write(`event: order_update\ndata: ${JSON.stringify(payload)}\n\n`);
    });

    const keepAlive = setInterval(() => {
      res.write(`: ping\n\n`);
    }, 15_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  router.get('/orders/:id', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      res.json(await commerce.trackOrder(req.user!, String(req.params.id)));
    } catch (err) {
      next(err);
    }
  });

  router.get('/orders/:id/events', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const order = await commerce.trackOrder(req.user!, String(req.params.id));
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      res.write(`event: order_snapshot\ndata: ${JSON.stringify(order)}\n\n`);

      const unsubscribe = commerce.simulator.onUpdate((payload) => {
        if (payload.user_id !== req.user!.id) return;
        if (payload.order_id !== order.order_id) return;
        res.write(`event: order_update\ndata: ${JSON.stringify(payload)}\n\n`);
      });

      const keepAlive = setInterval(() => {
        res.write(`: ping\n\n`);
      }, 15_000);

      req.on('close', () => {
        clearInterval(keepAlive);
        unsubscribe();
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:id/cancel', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = cancelOrderSchema.safeParse(req.body ?? {});
      const updated = await commerce.cancelOrder(
        req.user!,
        String(req.params.id),
        parsed.success ? parsed.data.reason : undefined,
      );
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
