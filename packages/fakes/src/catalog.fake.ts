import {
  MAX_MATCHING_DISHES,
  err,
  ok,
  type Address,
  type CatalogService,
  type Dish,
  type DishSummary,
  type Eta,
  type GetMenuInput,
  type GetMenuOutput,
  type GuardrailService,
  type MenuDish,
  type Profile,
  type ProfileService,
  type Restaurant,
  type RestaurantResult,
  type Result,
  type SearchRestaurantsInput,
  type SearchRestaurantsOutput,
} from '@twiggy/contracts';
import { eta, travelMinutes } from './geo';
import type { FakeContext } from './store';

// FAKE CatalogService. Simple filtering over the real dataset, enough for the
// MCP, agent and web lanes. the catalogue module builds the real search (text matching,
// name_matches, empty_reason and relaxation_hints per LLD 5).

const singular = (w: string) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w);
const tokens = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(singular);

type DishFilters = Pick<SearchRestaurantsInput, 'max_price' | 'max_eta_minutes' | 'min_spice' | 'max_spice' | 'veg_only'>;

export class FakeCatalogService implements CatalogService {
  constructor(
    private readonly ctx: FakeContext,
    private readonly guards: GuardrailService,
    private readonly profiles: ProfileService,
  ) {}

  getRestaurant(id: string) {
    return this.ctx.store.restaurants.get(id) ?? null;
  }
  getDish(id: string) {
    return this.ctx.store.dishes.get(id) ?? null;
  }
  listRestaurants() {
    return [...this.ctx.store.restaurants.values()];
  }
  eta(restaurant: Pick<Restaurant, 'lat' | 'lng'>, to: Pick<Address, 'lat' | 'lng'>, prepMinutes: number): Eta {
    return eta(restaurant, to, prepMinutes);
  }

  private dishesOf(restaurantId: string): Dish[] {
    return [...this.ctx.store.dishes.values()].filter((d) => d.restaurant_id === restaurantId);
  }

  private summary(d: Dish, r: Restaurant, p: Profile): DishSummary {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { restaurant_id, ...rest } = d;
    return { ...rest, allergens: [...d.allergens], eta: this.eta(r, p.address, d.prep_minutes) };
  }

  private textMatch(d: Dish, r: Restaurant, query: string | undefined): boolean {
    if (!query?.trim()) return true;
    const hay = new Set([...tokens(d.name), ...tokens(r.cuisine)]);
    return tokens(query).every((t) => hay.has(t));
  }

  private filterMatch(d: Dish, r: Restaurant, p: Profile, f: DishFilters): boolean {
    if (f.max_price !== undefined && d.price > f.max_price) return false;
    if (f.min_spice !== undefined && d.spice_level < f.min_spice) return false;
    if (f.max_spice !== undefined && d.spice_level > f.max_spice) return false;
    if (f.veg_only && d.veg_type !== 'veg') return false;
    if (f.max_eta_minutes !== undefined && this.eta(r, p.address, d.prep_minutes).total > f.max_eta_minutes) return false;
    return true;
  }

  private run(p: Profile, input: SearchRestaurantsInput) {
    const inCity = this.listRestaurants().filter((r) => r.city === p.address.city);
    const cuisine = input.cuisine?.trim().toLowerCase();
    const pool = inCity.filter(
      (r) => (input.include_closed || r.is_open) && (!cuisine || r.cuisine.toLowerCase() === cuisine) && (input.min_rating === undefined || r.rating >= input.min_rating),
    );
    const results: RestaurantResult[] = [];
    const blocked = new Map<string, Set<string>>();
    for (const r of pool) {
      const matching: Dish[] = [];
      for (const d of this.dishesOf(r.id)) {
        if (!this.textMatch(d, r, input.query) || !this.filterMatch(d, r, p, input)) continue;
        const reasons = this.guards.blockedReasons(d, r, p, input.exclude_allergens ?? []).filter((x) => x !== 'Restaurant is closed');
        if (reasons.length) {
          const set = blocked.get(d.name) ?? new Set<string>();
          reasons.forEach((x) => set.add(x));
          blocked.set(d.name, set);
        } else matching.push(d);
      }
      if (!matching.length) continue;
      matching.sort((a, b) => b.rating - a.rating);
      results.push({
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        rating: r.rating,
        is_open: r.is_open,
        open_hours: r.open_hours,
        description: r.description,
        description_flagged: r.description_flagged,
        travel_minutes: travelMinutes(r, p.address),
        matching_dishes: matching.slice(0, MAX_MATCHING_DISHES).map((d) => this.summary(d, r, p)),
      });
    }
    return { inCity, results, blocked };
  }

  async search(userId: string, input: SearchRestaurantsInput): Promise<Result<SearchRestaurantsOutput>> {
    const pr = await this.profiles.get(userId);
    if (!pr.ok) return pr;
    const p = pr.value;
    const { inCity, results, blocked } = this.run(p, input);
    const sort = input.sort ?? 'relevance';
    const minPrice = (r: RestaurantResult) => Math.min(...r.matching_dishes.map((d) => d.price));
    const minEta = (r: RestaurantResult) => Math.min(...r.matching_dishes.map((d) => d.eta.total));
    results.sort((a, b) =>
      sort === 'price' ? minPrice(a) - minPrice(b) : sort === 'eta' ? minEta(a) - minEta(b) : b.rating - a.rating || a.id.localeCompare(b.id),
    );
    const q = input.query?.trim().toLowerCase();
    const name_matches = q
      ? inCity
          .filter((r) => r.name.toLowerCase().includes(q) || q.includes(r.name.toLowerCase()))
          .map((r) => ({ id: r.id, name: r.name, city: r.city, exact: r.name.toLowerCase() === q }))
      : [];
    let empty_reason: string | null = null;
    const relaxation_hints: string[] = [];
    if (!results.length) {
      const cuisine = input.cuisine?.trim();
      if (cuisine && !inCity.some((r) => r.cuisine.toLowerCase() === cuisine.toLowerCase() && r.is_open)) {
        empty_reason = `No open ${cuisine} restaurants in ${p.address.city}.`;
      } else if (blocked.size) {
        empty_reason = `Every matching dish conflicts with your diet or allergies (${[...new Set([...blocked.values()].flatMap((s) => [...s]))].join('; ')}).`;
      } else {
        empty_reason = 'No dishes match these filters.';
      }
      for (const key of ['max_price', 'max_eta_minutes', 'min_spice', 'max_spice', 'min_rating', 'query'] as const) {
        if (input[key] === undefined) continue;
        const relaxed = { ...input, [key]: undefined };
        if (this.run(p, relaxed).results.length) relaxation_hints.push(`Remove ${key}`);
      }
    }
    return ok({
      restaurants: results.slice(0, input.limit),
      name_matches,
      total_matches: results.length,
      blocked_matches: [...blocked.entries()].slice(0, 10).map(([name, reasons]) => ({ name, reasons: [...reasons] })),
      empty_reason,
      relaxation_hints,
      warnings: [],
    });
  }

  async getMenu(userId: string, input: GetMenuInput): Promise<Result<GetMenuOutput>> {
    const pr = await this.profiles.get(userId);
    if (!pr.ok) return pr;
    const p = pr.value;
    const r = this.getRestaurant(input.restaurant_id);
    if (!r) return err('RESTAURANT_NOT_FOUND', `No restaurant ${input.restaurant_id}.`, { next_step: 'Use search_restaurants to find ids.' });
    const dishes: MenuDish[] = this.dishesOf(r.id)
      .filter((d) => this.textMatch(d, r, input.query) && this.filterMatch(d, r, p, input))
      .map((d) => {
        const blocked_reasons = this.guards.blockedReasons(d, r, p);
        return { ...this.summary(d, r, p), orderable: blocked_reasons.length === 0, blocked_reasons };
      })
      .sort((a, b) => Number(b.orderable) - Number(a.orderable));
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { lat, lng, ...pub } = r;
    return ok({ restaurant: { ...pub, travel_minutes: travelMinutes(r, p.address) }, dishes, warnings: [] });
  }
}
