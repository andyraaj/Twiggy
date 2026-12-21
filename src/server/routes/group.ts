import { Router } from 'express';
import { z } from 'zod';
import type { CommerceService } from '../services/commerce.js';
import type { GroupOrderService } from '../services/groupOrder.js';
import { requireAuth, type AuthenticatedRequest } from '../auth/middleware.js';
import { normalizeAllergens, normalizeDiet } from '../../shared/guardrails.js';

const createGroupSchema = z.object({
  restaurant_id: z.string().min(1),
  title: z.string().max(80).optional(),
});

const addGroupItemSchema = z.object({
  participant_name: z.string().min(1).max(40),
  participant_diet: z.string().optional(),
  participant_allergens: z.array(z.string()).optional(),
  dish_id: z.string().min(1),
  quantity: z.number().int().min(1).max(20).optional(),
});

export function createGroupRouter(
  commerce: CommerceService,
  groupService: GroupOrderService,
): Router {
  const router = Router();
  const auth = requireAuth(commerce);

  router.get('/groups', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const groups = await groupService.listHostGroups(req.user!);
      res.json({ groups });
    } catch (err) {
      next(err);
    }
  });

  router.post('/groups', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = createGroupSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: 'restaurant_id is required.' });
        return;
      }
      const group = await groupService.createGroup(req.user!, parsed.data);
      res.status(201).json(group);
    } catch (err) {
      next(err);
    }
  });

  // Public share-link view so friends can join without an account!
  router.get('/groups/:code', async (req, res, next) => {
    try {
      const group = await groupService.getGroup(String(req.params.code));
      const diet = normalizeDiet(
        typeof req.query.diet === 'string' ? req.query.diet : 'nonveg',
      );
      const allergens =
        typeof req.query.allergens === 'string' && req.query.allergens.trim()
          ? normalizeAllergens(req.query.allergens.split(','))
          : [];
      const guestProfile = {
        id: 'guest',
        email: 'guest@group.local',
        name: 'Guest',
        address: '',
        city: group.city,
        lat: 0,
        lng: 0,
        diet,
        allergens,
        default_budget: 1000,
        is_eval: false,
        created_at: '',
      };
      const rest = await commerce.getRestaurantById(group.restaurant_id);
      if (rest) {
        guestProfile.lat = rest.lat;
        guestProfile.lng = rest.lng;
      }
      const menu = await commerce.getMenu(guestProfile, {
        restaurant_id: group.restaurant_id,
      });
      res.json({ group, menu });
    } catch (err) {
      next(err);
    }
  });

  router.post('/groups/:code/items', async (req, res, next) => {
    try {
      const parsed = addGroupItemSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'Please provide your name and dish selection.',
        });
        return;
      }
      const updated = await groupService.addParticipantItem(
        String(req.params.code),
        parsed.data,
      );
      res.status(201).json(updated);
    } catch (err) {
      next(err);
    }
  });

  router.post('/groups/:code/import', auth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const result = await groupService.loadGroupIntoHostCart(
        req.user!,
        String(req.params.code),
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
