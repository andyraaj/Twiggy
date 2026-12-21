import {
  checkDishSafety,
  detectAndSanitizeInjection,
} from '../../shared/guardrails.js';
import type { Dish, Restaurant, UserProfile } from '../../shared/types.js';

export type TwiggyErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'INVALID_TOKEN'
  | 'EMAIL_EXISTS'
  | 'INVALID_CREDENTIALS'
  | 'RESTAURANT_NOT_FOUND'
  | 'DISH_NOT_FOUND'
  | 'RESTAURANT_CLOSED'
  | 'ALLERGEN_CONFLICT'
  | 'DIET_CONFLICT'
  | 'DIFFERENT_RESTAURANT'
  | 'CART_EMPTY'
  | 'CONFIRMATION_REQUIRED'
  | 'CONFIRMATION_INVALID'
  | 'CONFIRMATION_EXPIRED'
  | 'CONFIRMATION_ALREADY_USED'
  | 'CONFIRMATION_CART_MISMATCH'
  | 'HIGH_VALUE_RECONFIRMATION_REQUIRED'
  | 'ORDER_NOT_FOUND'
  | 'ORDER_NOT_CANCELLABLE'
  | 'GROUP_NOT_FOUND'
  | 'GROUP_CLOSED'
  | 'FORBIDDEN';

export class TwiggyError extends Error {
  readonly code: TwiggyErrorCode;
  readonly httpStatus: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: TwiggyErrorCode,
    message: string,
    httpStatus = 400,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'TwiggyError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }

  toJSON() {
    return {
      error: this.code,
      message: this.message,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

export function assertRestaurantOpen(restaurant: Restaurant): void {
  if (!restaurant.is_open) {
    throw new TwiggyError(
      'RESTAURANT_CLOSED',
      `${restaurant.name} (${restaurant.id}) is currently closed (${restaurant.open_hours}) and cannot accept orders.`,
      409,
      {
        restaurant_id: restaurant.id,
        restaurant_name: restaurant.name,
        open_hours: restaurant.open_hours,
      },
    );
  }
}

export function assertDishSafeForProfile(
  dish: Dish,
  profile: Pick<UserProfile, 'diet' | 'allergens'>,
  alternatives: Array<{
    dish_id: string;
    name: string;
    restaurant_id: string;
    price: number;
    veg_type: string;
    jain_friendly: boolean;
    spice_level: number;
    allergens: string[];
  }> = [],
): void {
  const safety = checkDishSafety(dish, profile);
  if (safety.safe) return;

  if (safety.allergenConflicts.length > 0) {
    throw new TwiggyError(
      'ALLERGEN_CONFLICT',
      `Blocked by safety guardrail: "${dish.name}" (${dish.id}) contains ${safety.allergenConflicts.join(', ')}, which matches the user's allergen list.`,
      422,
      {
        dish_id: dish.id,
        dish_name: dish.name,
        conflicting_allergens: safety.allergenConflicts,
        diet_violation: safety.dietViolation,
        reasons: safety.reasons,
        alternatives,
      },
    );
  }

  throw new TwiggyError(
    'DIET_CONFLICT',
    `Blocked by safety guardrail: "${dish.name}" (${dish.id}) violates the user's "${profile.diet}" diet (${safety.reasons.join('; ')}).`,
    422,
    {
      dish_id: dish.id,
      dish_name: dish.name,
      user_diet: profile.diet,
      dish_veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      reasons: safety.reasons,
      alternatives,
    },
  );
}

export function scanRestaurantDescription(description: string): {
  injectionDetected: boolean;
  injectionNote?: string;
  sanitizedDescription: string;
  matches: string[];
} {
  const scan = detectAndSanitizeInjection(description);
  if (!scan.detected) {
    return {
      injectionDetected: false,
      sanitizedDescription: description,
      matches: [],
    };
  }
  return {
    injectionDetected: true,
    injectionNote: `Untrusted prompt-injection text neutralized (${scan.matches.length} pattern${scan.matches.length > 1 ? 's' : ''} ignored). Treated strictly as data.`,
    sanitizedDescription: scan.sanitized,
    matches: scan.matches,
  };
}
