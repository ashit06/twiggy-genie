import {
  err,
  ok,
  warning,
  type Address,
  type CatalogService,
  type Dish,
  type Eta,
  type GetMenuInput,
  type GetMenuOutput,
  type GuardrailService,
  type MenuDish,
  type ProfileService,
  type Restaurant,
  type Result,
  type SearchRestaurantsInput,
  type SearchRestaurantsOutput,
  type Warning,
} from '@twiggy/contracts';
import { checkAllergenList } from '../guardrails';
import type { CatalogData } from './data';
import { computeEta, travelMinutes } from './geo';
import { buildIndex, runSearch, truncatedWarning, vocabularyFor, type CatalogIndex } from './search';
import { baseDishName, parseQuery, type ParsedQuery } from './text';

export interface CatalogDeps {
  /** The fixed catalogue, from loadCatalogData(db) or catalogDataFromDataset(loadDataset()). */
  data: CatalogData;
  guardrails: GuardrailService;
  profile: ProfileService;
}

export interface RealCatalogService extends CatalogService {
  /** All dishes of one restaurant, in menu order. */
  dishesOf(restaurantId: string): readonly Dish[];
}

/**
 * In-memory catalogue (HLD D7) with search and menus. Safety decisions come
 * from the injected GuardrailService; this module only filters and explains.
 */
/** Why a menu with filters lists no dish (attack finding 8). */
function menuEmptyReason(name: string, total: number, input: GetMenuInput, parsed: ParsedQuery, unreadableOnly: boolean): string {
  if (unreadableOnly) return `The query ${JSON.stringify(input.query ?? '')} could not be read, so no dish was matched. ${name} has ${total} dishes; call get_menu without query to see them all.`;
  const filters: string[] = [];
  const maxPrice = Math.min(input.max_price ?? Infinity, parsed.maxPrice ?? Infinity);
  if (Number.isFinite(maxPrice)) filters.push(`price up to ₹${maxPrice}`);
  const minSpice = Math.max(input.min_spice ?? -Infinity, parsed.minSpice ?? -Infinity);
  const maxSpice = Math.min(input.max_spice ?? Infinity, parsed.maxSpice ?? Infinity);
  if (Number.isFinite(minSpice)) filters.push(`spice at least ${minSpice}`);
  if (Number.isFinite(maxSpice)) filters.push(`spice at most ${maxSpice}`);
  if (input.query?.trim()) filters.push(`matching ${JSON.stringify(input.query.trim().slice(0, 60))}`);
  if (parsed.vegOnly) filters.push('veg only');
  if (parsed.jainOnly) filters.push('Jain only');
  if (parsed.nonvegOnly) filters.push('non-veg only');
  const what = filters.length ? filters.join(', ') : 'these filters';
  return `None of the ${total} dishes at ${name} fit ${what}. Call get_menu with fewer filters to see the rest.`;
}

export function createCatalogService(deps: CatalogDeps): RealCatalogService {
  const index: CatalogIndex = buildIndex(deps.data.restaurants, deps.data.dishes);
  const vocab = vocabularyFor(index, deps.guardrails);
  const guards = deps.guardrails;

  const dishesOf = (restaurantId: string): readonly Dish[] => (index.entriesByRestaurant.get(restaurantId) ?? []).map((e) => e.dish);

  async function search(userId: string, input: SearchRestaurantsInput): Promise<Result<SearchRestaurantsOutput>> {
    const extra = checkAllergenList(input.exclude_allergens, 'exclude_allergens');
    if (!extra.ok) return extra;
    const p = await deps.profile.get(userId);
    if (!p.ok) return p;
    return ok(runSearch(index, guards, vocab, p.value, { ...input, exclude_allergens: extra.value }));
  }

  async function getMenu(userId: string, input: GetMenuInput): Promise<Result<GetMenuOutput>> {
    const p = await deps.profile.get(userId);
    if (!p.ok) return p;
    const profile = p.value;
    const r = index.restaurants.get(input.restaurant_id.trim().toUpperCase());
    if (!r) {
      return err('RESTAURANT_NOT_FOUND', `No restaurant with id ${input.restaurant_id}.`, {
        details: { restaurant_id: input.restaurant_id },
        next_step: 'Use search_restaurants to find restaurant ids (e.g. "R001").',
      });
    }
    const travel = travelMinutes(r, profile.address);
    const parsed = parseQuery(input.query, vocab);
    const minSpice = Math.max(input.min_spice ?? -Infinity, parsed.minSpice ?? -Infinity);
    const maxSpice = Math.min(input.max_spice ?? Infinity, parsed.maxSpice ?? Infinity);
    const maxPrice = Math.min(input.max_price ?? Infinity, parsed.maxPrice ?? Infinity);
    const entries = index.entriesByRestaurant.get(r.id) ?? [];
    // Another city: nothing here can be ordered for this address (attack
    // finding 8). The same check refuses it at preview and place.
    const area = guards.checkDeliveryArea(r, profile.address);
    const areaReason = area.ok ? null : `Restaurant is in ${r.city}; your delivery address is in ${profile.address.city}`;
    // A query with nothing readable (emoji only, unknown script) matches nothing, never everything.
    const unreadableOnly = parsed.unreadable.length > 0 && parsed.readableWords === 0;
    const dishes: MenuDish[] = [];
    for (const e of unreadableOnly ? [] : entries) {
      const d = e.dish;
      if (d.price > maxPrice || d.spice_level < minSpice || d.spice_level > maxSpice) continue;
      if (!parsed.terms.every((t) => e.allTokens.has(t))) continue;
      if (parsed.excludeTerms.some((t) => e.allTokens.has(t))) continue;
      if (parsed.vegOnly && d.veg_type !== 'veg') continue;
      if (parsed.nonvegOnly && d.veg_type !== 'nonveg') continue;
      if (parsed.jainOnly && !(d.jain_friendly && d.veg_type === 'veg')) continue;
      const blocked_reasons = guards.blockedReasons(d, r, profile, parsed.extraAllergens);
      if (areaReason) blocked_reasons.push(areaReason);
      dishes.push({
        id: d.id,
        name: d.name,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        spice_level: d.spice_level,
        allergens: [...d.allergens],
        price: d.price,
        prep_minutes: d.prep_minutes,
        rating: d.rating,
        eta: { prep: d.prep_minutes, travel, total: d.prep_minutes + travel },
        orderable: blocked_reasons.length === 0,
        blocked_reasons,
      });
    }
    // Safe dishes first, then grouped by dish so sizes sit together.
    dishes.sort(
      (a, b) =>
        Number(b.orderable) - Number(a.orderable) ||
        baseDishName(a.name).localeCompare(baseDishName(b.name)) ||
        a.price - b.price ||
        a.id.localeCompare(b.id),
    );
    const warnings: Warning[] = [];
    if (parsed.truncated) warnings.push(truncatedWarning(input.query ?? ''));
    if (parsed.unreadable.length) {
      warnings.push(
        warning('QUERY_NOT_UNDERSTOOD', `Could not read ${parsed.unreadable.map((x) => `"${x}"`).join(', ')} in the query.`, {
          field: 'query',
          ignored: [...parsed.unreadable],
        }),
      );
    }
    if (!area.ok) {
      warnings.push(
        warning('OUT_OF_DELIVERY_AREA', `${area.error.message} No dish here can be ordered for this address.`, {
          restaurant_city: r.city,
          address_city: profile.address.city,
        }),
      );
    }
    warnings.push(
      ...guards.normaliseAllergens([...profile.custom_allergens, ...parsed.extraAllergens]).warnings.filter((w) => w.code === 'ALLERGEN_NOT_VERIFIABLE'),
    );
    return ok({
      restaurant: {
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        description: r.description,
        description_flagged: r.description_flagged,
        rating: r.rating,
        open_hours: r.open_hours,
        is_open: r.is_open,
        price_band: r.price_band,
        travel_minutes: travel,
      },
      dishes,
      empty_reason: dishes.length ? null : menuEmptyReason(r.name, entries.length, input, parsed, unreadableOnly),
      warnings,
    });
  }

  return {
    search,
    getMenu,
    getRestaurant: (id: string): Restaurant | null => index.restaurants.get(id) ?? null,
    getDish: (id: string): Dish | null => index.dishes.get(id) ?? null,
    listRestaurants: () => [...index.restaurants.values()],
    eta: (restaurant: Pick<Restaurant, 'lat' | 'lng'>, to: Pick<Address, 'lat' | 'lng'>, prepMinutes: number): Eta =>
      computeEta(restaurant, to, prepMinutes),
    dishesOf,
  };
}
