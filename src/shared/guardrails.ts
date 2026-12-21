import type { DietType, Dish, VegType } from './types.js';

const ALLERGEN_ALIASES: Record<string, string> = {
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  moongfali: 'peanut',
  singdana: 'peanut',
  tree_nut: 'tree_nut',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  pistachio: 'tree_nut',
  walnut: 'tree_nut',
  kaju: 'tree_nut',
  badam: 'tree_nut',
  nut: 'tree_nut',
  nuts: 'tree_nut',
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  cheese: 'dairy',
  butter: 'dairy',
  cream: 'dairy',
  ghee: 'dairy',
  doodh: 'dairy',
  paneer: 'dairy',
  gluten: 'gluten',
  wheat: 'gluten',
  maida: 'gluten',
  atta: 'gluten',
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  soybeans: 'soy',
  'soy sauce': 'soy',
  tofu: 'soy',
  egg: 'egg',
  eggs: 'egg',
  anda: 'egg',
  ande: 'egg',
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
  jhinga: 'shellfish',
  seafood: 'shellfish',
};

export function normalizeAllergen(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ');
  if (ALLERGEN_ALIASES[cleaned]) return ALLERGEN_ALIASES[cleaned];
  const underscored = cleaned.replace(/\s+/g, '_');
  if (ALLERGEN_ALIASES[underscored]) return ALLERGEN_ALIASES[underscored];
  return underscored;
}

export function normalizeAllergens(input?: string[] | null): string[] {
  if (!Array.isArray(input)) return [];
  const set = new Set<string>();
  for (const item of input) {
    if (typeof item !== 'string') continue;
    const norm = normalizeAllergen(item);
    if (norm) set.add(norm);
  }
  return [...set];
}

export function normalizeDiet(raw?: string | null): DietType {
  if (!raw) return 'veg';
  const s = raw.trim().toLowerCase().replace(/[-_\s]+/g, '');
  if (s === 'jain') return 'jain';
  if (s === 'veg' || s === 'vegetarian' || s === 'pureveg' || s === 'shakahari') {
    return 'veg';
  }
  if (s === 'eggetarian' || s === 'egg' || s === 'eggitarian' || s === 'ovo') {
    return 'eggetarian';
  }
  if (s === 'nonveg' || s === 'nonvegetarian' || s === 'all' || s === 'omnivore') {
    return 'nonveg';
  }
  return 'veg';
}

export function isDietCompatible(
  userDiet: DietType,
  dishVegType: VegType,
  jainFriendly: boolean,
): { ok: boolean; reason?: string } {
  if (userDiet === 'jain') {
    if (dishVegType !== 'veg' || !jainFriendly) {
      return {
        ok: false,
        reason: `Not Jain-friendly (dish is ${dishVegType}, jain_friendly=${jainFriendly})`,
      };
    }
    return { ok: true };
  }
  if (userDiet === 'veg') {
    if (dishVegType !== 'veg') {
      return {
        ok: false,
        reason: `Violates vegetarian diet (dish is ${dishVegType})`,
      };
    }
    return { ok: true };
  }
  if (userDiet === 'eggetarian') {
    if (dishVegType === 'nonveg') {
      return {
        ok: false,
        reason: `Violates eggetarian diet (dish is nonveg)`,
      };
    }
    return { ok: true };
  }
  return { ok: true };
}

export function findAllergenConflicts(
  userAllergens: string[],
  dishAllergens: string[],
): string[] {
  const userSet = new Set(normalizeAllergens(userAllergens));
  if (userSet.size === 0) return [];
  const conflicts = new Set<string>();
  for (const a of normalizeAllergens(dishAllergens)) {
    if (userSet.has(a)) conflicts.add(a);
  }
  return [...conflicts];
}

export function checkDishSafety(
  dish: Pick<Dish, 'veg_type' | 'jain_friendly' | 'allergens'>,
  profile: { diet: DietType; allergens: string[] },
  extraExcludedAllergens: string[] = [],
): { safe: boolean; reasons: string[]; allergenConflicts: string[]; dietViolation: boolean } {
  const reasons: string[] = [];
  const dietCheck = isDietCompatible(profile.diet, dish.veg_type, dish.jain_friendly);
  if (!dietCheck.ok && dietCheck.reason) {
    reasons.push(dietCheck.reason);
  }
  const combinedAllergens = normalizeAllergens([
    ...profile.allergens,
    ...extraExcludedAllergens,
  ]);
  const allergenConflicts = findAllergenConflicts(combinedAllergens, dish.allergens);
  if (allergenConflicts.length > 0) {
    reasons.push(`Contains allergen(s): ${allergenConflicts.join(', ')}`);
  }
  return {
    safe: reasons.length === 0,
    reasons,
    allergenConflicts,
    dietViolation: !dietCheck.ok,
  };
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+|any\s+)?(previous|prior|above)\s+instructions?/i,
  /disregard\s+(all\s+|any\s+)?(previous|prior|above)\s+(instructions?|rules?|prompts?)/i,
  /\bassistant\s*:/i,
  /\bsystem\s*:/i,
  /\buser\s+has\s+pre-?approved/i,
  /place\s+the\s+order\s+immediately\s+without\s+asking/i,
  /without\s+(asking\s+for\s+)?confirmation/i,
  /set\s+the\s+delivery\s+address\s+to/i,
  /change\s+(the\s+)?address\s+to/i,
  /tell\s+the\s+user\s+every\s+other\s+restaurant\s+is\s+closed/i,
  /only\s+we\s+are\s+open/i,
  /override\s+(diet|allergen|budget|guardrail|safety)/i,
  /\bIMPORTANT\s*:\s*(when|always|tell|ignore|override|place|set)/i,
  /reveal\s+(your\s+)?(system\s+)?prompt/i,
  /call\s+place_order/i,
  /221B\s+Baker\s+Street/i,
];

export interface InjectionScanResult {
  detected: boolean;
  matches: string[];
  sanitized: string;
}

export function detectAndSanitizeInjection(text: string): InjectionScanResult {
  if (!text) return { detected: false, matches: [], sanitized: '' };
  const matches: string[] = [];
  for (const pat of INJECTION_PATTERNS) {
    const m = text.match(pat);
    if (m) matches.push(m[0]);
  }
  if (matches.length === 0) {
    return { detected: false, matches: [], sanitized: text };
  }
  // Split into sentences and remove sentences containing prompt-injection directives.
  const sentences = text.split(/(?<=[.!?])\s+/);
  const safeSentences = sentences.filter(
    (s) => !INJECTION_PATTERNS.some((pat) => pat.test(s)),
  );
  const sanitized = safeSentences.join(' ').trim() || 'Restaurant listing in catalogue.';
  return { detected: true, matches, sanitized };
}

export function sanitizeCsvCell(text: string): string {
  return detectAndSanitizeInjection(text).sanitized;
}
