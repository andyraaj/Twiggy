import { Router } from 'express';
import { z } from 'zod';
import type { CommerceService } from '../services/commerce.js';
import { requireAuth, type AuthenticatedRequest } from '../auth/middleware.js';
import { runGenieTurn } from '../agent/genie.js';
import { config } from '../config.js';

const chatSchema = z.object({
  message: z.string().min(1).max(1000),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string(),
      }),
    )
    .optional(),
  pending_confirmation: z
    .object({
      confirmation_id: z.string(),
      total: z.number(),
      requires_high_value_reconfirmation: z.boolean(),
      high_value_acknowledged: z.boolean(),
    })
    .nullable()
    .optional(),
});

export function createChatRouter(
  commerce: CommerceService,
  getMcpUrl: () => string,
): Router {
  const router = Router();
  const auth = requireAuth(commerce);

  router.post('/chat', auth, async (req: AuthenticatedRequest, res) => {
    const parsed = chatSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Message is required.' });
      return;
    }

    const wantsStream =
      req.headers.accept?.includes('text/event-stream') ||
      req.query.stream === 'true';

    if (!wantsStream) {
      try {
        const result = await runGenieTurn({
          mcpUrl: getMcpUrl() || `http://127.0.0.1:${config.port}/mcp`,
          bearerToken: req.authToken!,
          user: req.user!,
          message: parsed.data.message,
          history: parsed.data.history,
          pendingConfirmation: parsed.data.pending_confirmation ?? null,
        });
        res.json(result);
      } catch (err) {
        res.status(500).json({
          error: 'CHAT_ERROR',
          message: err instanceof Error ? err.message : 'Agent error',
        });
      }
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const writeEvent = (event: string, data: unknown) => {
      if (!res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };

    try {
      await runGenieTurn({
        mcpUrl: getMcpUrl() || `http://127.0.0.1:${config.port}/mcp`,
        bearerToken: req.authToken!,
        user: req.user!,
        message: parsed.data.message,
        history: parsed.data.history,
        pendingConfirmation: parsed.data.pending_confirmation ?? null,
        onEvent: (ev) => writeEvent(ev.type, ev.data),
      });
    } catch (err) {
      writeEvent('error', {
        message: err instanceof Error ? err.message : 'Agent execution failed.',
      });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  return router;
}
