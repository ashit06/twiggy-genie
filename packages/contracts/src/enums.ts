import { z } from 'zod';
import { CITIES } from './constants';

export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export const DietSchema = z.enum(DIETS);
export type Diet = z.infer<typeof DietSchema>;

export const VEG_TYPES = ['veg', 'egg', 'nonveg'] as const;
export const VegTypeSchema = z.enum(VEG_TYPES);
export type VegType = z.infer<typeof VegTypeSchema>;

/** Canonical allergen vocabulary of the dataset. Synonyms are normalised by the guardrails (LLD 7). */
export const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'] as const;
export const AllergenSchema = z.enum(ALLERGENS);
export type Allergen = z.infer<typeof AllergenSchema>;

export const CitySchema = z.enum(CITIES);

export const CUISINES = [
  'Biryani',
  'Chinese',
  'Desserts',
  'Healthy',
  'North Indian',
  'Seafood',
  'South Indian',
  'Street Food',
] as const;
export const CuisineSchema = z.enum(CUISINES);
export type Cuisine = z.infer<typeof CuisineSchema>;

export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
] as const;
export const OrderStatusSchema = z.enum(ORDER_STATUSES);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;
/** Statuses in which an order can still be cancelled (LLD 6). */
export const CANCELLABLE_STATUSES: readonly OrderStatus[] = ['PLACED', 'ACCEPTED'];

export const TOKEN_KINDS = ['session', 'mcp', 'eval', 'internal'] as const;
export const TokenKindSchema = z.enum(TOKEN_KINDS);
export type TokenKind = z.infer<typeof TokenKindSchema>;

export const MESSAGE_ROLES = ['user', 'assistant', 'tool', 'system'] as const;
export const MessageRoleSchema = z.enum(MESSAGE_ROLES);
export type MessageRole = z.infer<typeof MessageRoleSchema>;
