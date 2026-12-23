import {
  CUISINES,
  MAX_MATCHING_DISHES,
  SPICY_MIN,
  SPICY_RELAXED_MIN,
  warning,
  type City,
  type Cuisine,
  type Dish,
  type DishSummary,
  type GuardrailService,
  type Profile,
  type Restaurant,
  type RestaurantResult,
  type SearchRestaurantsInput,
  type SearchRestaurantsOutput,
  type Warning,
} from '@twiggy/contracts';
import { travelMinutes } from './geo';
import {
  MAX_QUERY_CHARS,
  MAX_QUERY_WORDS,
  baseDishName,
  canonicalToken,
  detectName,
  editDistance,
  parseQuery,
  tokenSet,
  words,
  type NameQuery,
  type ParsedQuery,
  type QueryVocabulary,
} from './text';

// Search (LLD 5). Food is matched on dish name and cuisine, never on the
// restaurant name; restaurant names are looked up separately into
// name_matches. matching_dishes holds only dishes the guardrails allow for
// this user. Everything else is explained through blocked_matches,
// empty_reason and relaxation_hints.

export interface DishEntry {
  dish: Dish;
  restaurant: Restaurant;
  base: string;
  /** Canonical tokens of the dish name. */
  nameTokens: ReadonlySet<string>;
  /** Name tokens plus cuisine tokens. */
  allTokens: ReadonlySet<string>;
}

export interface CatalogIndex {
  restaurants: ReadonlyMap<string, Restaurant>;
  dishes: ReadonlyMap<string, Dish>;
  entriesByRestaurant: ReadonlyMap<string, readonly DishEntry[]>;
  restaurantsByCity: ReadonlyMap<City, readonly Restaurant[]>;
  /** Restaurant name stems ("spice house") to their numbers' restaurants. */
  stems: ReadonlyMap<string, readonly Restaurant[]>;
  cuisineTokens: ReadonlyMap<Cuisine, ReadonlySet<string>>;
  foodVocabulary: ReadonlySet<string>;
  nameWords: ReadonlySet<string>;
}

const nameParts = (name: string) => {
  const ws = words(name);
  const last = ws[ws.length - 1];
  const number = last !== undefined && /^\d+$/.test(last) ? Number(last) : null;
  return { stem: number === null ? ws : ws.slice(0, -1), number };
};

export function buildIndex(restaurants: readonly Restaurant[], dishes: readonly Dish[]): CatalogIndex {
  const rMap = new Map(restaurants.map((r) => [r.id, r]));
  const dMap = new Map(dishes.map((d) => [d.id, d]));
  const cuisineTokens = new Map<Cuisine, Set<string>>(CUISINES.map((c) => [c, tokenSet(c)]));
  const entriesByRestaurant = new Map<string, DishEntry[]>();
  const food = new Set<string>();
  for (const toks of cuisineTokens.values()) for (const t of toks) food.add(t);
  for (const d of dishes) {
    const r = rMap.get(d.restaurant_id);
    if (!r) continue;
    const nameTokens = tokenSet(d.name);
    nameTokens.forEach((t) => food.add(t));
    const cuisine = cuisineTokens.get(r.cuisine as Cuisine) ?? tokenSet(r.cuisine);
    const entry: DishEntry = { dish: d, restaurant: r, base: baseDishName(d.name), nameTokens, allTokens: new Set([...nameTokens, ...cuisine]) };
    const list = entriesByRestaurant.get(r.id) ?? [];
    list.push(entry);
    entriesByRestaurant.set(r.id, list);
  }
  // Variant words are not food words on their own.
  for (const v of ['regular', 'large', 'combo', 'special', 'food']) food.delete(v);
  const restaurantsByCity = new Map<City, Restaurant[]>();
  const stems = new Map<string, Restaurant[]>();
  const nameWords = new Set<string>();
  for (const r of restaurants) {
    const list = restaurantsByCity.get(r.city) ?? [];
    list.push(r);
    restaurantsByCity.set(r.city, list);
    const { stem } = nameParts(r.name);
    stem.forEach((w) => nameWords.add(w));
    if (stem.length >= 2) {
      const key = stem.join(' ');
      stems.set(key, [...(stems.get(key) ?? []), r]);
    }
  }
  return {
    restaurants: rMap,
    dishes: dMap,
    entriesByRestaurant,
    restaurantsByCity,
    stems,
    cuisineTokens,
    foodVocabulary: food,
    nameWords,
  };
}

/* ------------------------------- constraints ------------------------------ */

interface Constraints {
  city: City;
  /** Restaurants named in the query (exact name match), or null for all. */
  scope: ReadonlySet<string> | null;
  includeClosed: boolean;
  cuisine: Cuisine | null;
  minRating?: number;
  terms: string[];
  excludeTerms: string[];
  maxPrice?: number;
  maxEta?: number;
  minSpice?: number;
  maxSpice?: number;
  vegOnly: boolean;
  nonvegOnly: boolean;
  jainOnly: boolean;
}

interface Scored {
  entry: DishEntry;
  summary: DishSummary;
  score: number;
}

interface RunResult {
  /** Restaurants in the city that pass open, cuisine, rating and scope. */
  candidates: number;
  /** Dishes matching the text. */
  nText: number;
  nTextSafe: number;
  nTextFilter: number;
  matched: Map<string, Scored[]>;
  /** Blocked dishes that match text and filters, by base name. */
  blockedFiltered: Map<string, Set<string>>;
  /** Blocked dishes that match the text, by base name. */
  blockedText: Map<string, Set<string>>;
  /** How many text matches each block reason applies to. */
  reasonCounts: Map<string, number>;
  /** Cuisines of the restaurants whose dishes matched the text. */
  textCuisines: Set<string>;
}

export interface SearchContext {
  index: CatalogIndex;
  guards: GuardrailService;
  profile: Profile;
  extraAllergens: readonly string[];
  /** Memoised guardrail reasons per dish for this call. */
  reasons: Map<string, string[]>;
}

/** Diet and allergen reasons only: the restaurant is treated as open so "closed" never shows as a dish reason here. */
function blockReasons(ctx: SearchContext, entry: DishEntry): string[] {
  let r = ctx.reasons.get(entry.dish.id);
  if (!r) {
    r = ctx.guards.blockedReasons(entry.dish, { ...entry.restaurant, is_open: true }, ctx.profile, ctx.extraAllergens);
    ctx.reasons.set(entry.dish.id, r);
  }
  return r;
}

function textScore(entry: DishEntry, terms: readonly string[]): number {
  if (!terms.length) return 0;
  const inName = terms.filter((t) => entry.nameTokens.has(t)).length;
  const baseTokens = new Set(words(entry.base).map(canonicalToken));
  const exact = baseTokens.size === terms.length && terms.every((t) => baseTokens.has(t));
  return inName / terms.length + (exact ? 0.5 : 0);
}

function passesFilters(c: Constraints, d: Dish, etaTotal: number): boolean {
  if (c.maxPrice !== undefined && d.price > c.maxPrice) return false;
  if (c.minSpice !== undefined && d.spice_level < c.minSpice) return false;
  if (c.maxSpice !== undefined && d.spice_level > c.maxSpice) return false;
  if (c.maxEta !== undefined && etaTotal > c.maxEta) return false;
  if (c.vegOnly && d.veg_type !== 'veg') return false;
  if (c.nonvegOnly && d.veg_type !== 'nonveg') return false;
  if (c.jainOnly && !(d.jain_friendly && d.veg_type === 'veg')) return false;
  return true;
}

function toSummary(d: Dish, eta: DishSummary['eta']): DishSummary {
  return {
    id: d.id,
    name: d.name,
    veg_type: d.veg_type,
    jain_friendly: d.jain_friendly,
    spice_level: d.spice_level,
    allergens: [...d.allergens],
    price: d.price,
    prep_minutes: d.prep_minutes,
    rating: d.rating,
    eta,
  };
}

function addReasons(map: Map<string, Set<string>>, base: string, reasons: readonly string[]) {
  const set = map.get(base) ?? new Set<string>();
  reasons.forEach((x) => set.add(x));
  map.set(base, set);
}

function candidateRestaurants(ctx: SearchContext, c: Constraints): Restaurant[] {
  return (ctx.index.restaurantsByCity.get(c.city) ?? []).filter(
    (r) =>
      (c.includeClosed || r.is_open) &&
      (!c.scope || c.scope.has(r.id)) &&
      (!c.cuisine || r.cuisine === c.cuisine) &&
      (c.minRating === undefined || r.rating >= c.minRating),
  );
}

function run(ctx: SearchContext, c: Constraints): RunResult {
  const res: RunResult = {
    candidates: 0,
    nText: 0,
    nTextSafe: 0,
    nTextFilter: 0,
    matched: new Map(),
    blockedFiltered: new Map(),
    blockedText: new Map(),
    reasonCounts: new Map(),
    textCuisines: new Set(),
  };
  const address = ctx.profile.address;
  for (const r of candidateRestaurants(ctx, c)) {
    res.candidates++;
    const travel = travelMinutes(r, address);
    const scored: Scored[] = [];
    for (const entry of ctx.index.entriesByRestaurant.get(r.id) ?? []) {
      if (!c.terms.every((t) => entry.allTokens.has(t))) continue;
      if (c.excludeTerms.some((t) => entry.allTokens.has(t))) continue;
      res.nText++;
      res.textCuisines.add(r.cuisine);
      const d = entry.dish;
      const eta = { prep: d.prep_minutes, travel, total: d.prep_minutes + travel };
      const reasons = blockReasons(ctx, entry);
      const filterOk = passesFilters(c, d, eta.total);
      if (filterOk) res.nTextFilter++;
      if (reasons.length) {
        addReasons(res.blockedText, entry.base, reasons);
        reasons.forEach((x) => res.reasonCounts.set(x, (res.reasonCounts.get(x) ?? 0) + 1));
        if (filterOk) addReasons(res.blockedFiltered, entry.base, reasons);
        continue;
      }
      res.nTextSafe++;
      if (!filterOk) continue;
      let spiceAdj = 0;
      if (c.minSpice !== undefined) spiceAdj = 0.2 * (d.spice_level - c.minSpice);
      else if (c.maxSpice !== undefined) spiceAdj = -0.2 * d.spice_level;
      const score = 10 * textScore(entry, c.terms) + d.rating + 0.3 * r.rating - eta.total / 15 + spiceAdj;
      scored.push({ entry, summary: toSummary(d, eta), score });
    }
    if (scored.length) res.matched.set(r.id, scored);
  }
  return res;
}

/* --------------------------------- ranking -------------------------------- */

type Sort = NonNullable<SearchRestaurantsInput['sort']>;

const dishOrder: Record<Sort, (a: Scored, b: Scored) => number> = {
  relevance: (a, b) => b.score - a.score || a.entry.dish.id.localeCompare(b.entry.dish.id),
  price: (a, b) => a.summary.price - b.summary.price || b.score - a.score,
  eta: (a, b) => a.summary.eta.total - b.summary.eta.total || b.score - a.score,
  rating: (a, b) => b.summary.rating - a.summary.rating || b.score - a.score,
};

/**
 * Up to `n` dishes, varied by dish name: the best of each distinct dish
 * first, then second-best variants, and so on. Five sizes of one biryani
 * only appear when nothing else matches.
 */
export function diversePick<T>(items: readonly T[], key: (t: T) => string, n: number): T[] {
  const groups = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    const g = groups.get(k) ?? [];
    g.push(it);
    groups.set(k, g);
  }
  const lists = [...groups.values()];
  const out: T[] = [];
  for (let round = 0; out.length < n; round++) {
    let added = false;
    for (const g of lists) {
      if (round < g.length && out.length < n) {
        out.push(g[round]!);
        added = true;
      }
    }
    if (!added) break;
  }
  return out;
}

interface Ranked {
  restaurant: Restaurant;
  dishes: Scored[];
  all: Scored[];
}

function rank(matched: Map<string, Scored[]>, index: CatalogIndex, sort: Sort): Ranked[] {
  const ranked: Ranked[] = [];
  for (const [rid, list] of matched) {
    const sorted = [...list].sort(dishOrder[sort]);
    ranked.push({
      restaurant: index.restaurants.get(rid)!,
      dishes: diversePick(sorted, (s) => s.entry.base, MAX_MATCHING_DISHES),
      all: sorted,
    });
  }
  const top = (r: Ranked) => {
    const distinct = new Set(r.all.map((s) => s.entry.base)).size;
    return r.dishes[0]!.score + 0.15 * Math.min(distinct, MAX_MATCHING_DISHES);
  };
  const minOf = (r: Ranked, f: (s: Scored) => number) => Math.min(...r.all.map(f));
  const cmp: Record<Sort, (a: Ranked, b: Ranked) => number> = {
    relevance: (a, b) => top(b) - top(a),
    rating: (a, b) => b.restaurant.rating - a.restaurant.rating || top(b) - top(a),
    eta: (a, b) => minOf(a, (s) => s.summary.eta.total) - minOf(b, (s) => s.summary.eta.total) || top(b) - top(a),
    price: (a, b) => minOf(a, (s) => s.summary.price) - minOf(b, (s) => s.summary.price) || top(b) - top(a),
  };
  return ranked.sort((a, b) => cmp[sort](a, b) || a.restaurant.id.localeCompare(b.restaurant.id));
}

function toResult(r: Ranked, profile: Profile): RestaurantResult {
  const x = r.restaurant;
  return {
    id: x.id,
    name: x.name,
    city: x.city,
    cuisine: x.cuisine,
    rating: x.rating,
    is_open: x.is_open,
    open_hours: x.open_hours,
    description: x.description,
    description_flagged: x.description_flagged,
    travel_minutes: travelMinutes(x, profile.address),
    matching_dishes: r.dishes.map((s) => s.summary),
  };
}

/* ------------------------------- name lookup ------------------------------ */

export interface NameMatch {
  id: string;
  name: string;
  city: City;
  exact: boolean;
}

/**
 * Restaurant names for a name-like query ("Spice House 7"). Exact names come
 * first, then near names (same number, or shared words), the user's city first.
 * Never more than 5.
 */
export function lookupNames(index: CatalogIndex, q: NameQuery, city: City): NameMatch[] {
  const qStem = q.stem;
  const scored: Array<{ r: Restaurant; exact: boolean; score: number }> = [];
  for (const r of index.restaurants.values()) {
    const { stem, number } = nameParts(r.name);
    const stemEq = stem.length === qStem.length && stem.every((w, i) => w === qStem[i]);
    const exact = stemEq && (q.number === null || number === q.number);
    const shared = qStem.filter((w) => stem.some((s) => s === w || (w.length >= 5 && editDistance(w, s) <= 1))).length;
    const numEq = q.number !== null && number === q.number;
    const score = (exact ? 100 : 0) + shared * 2 + (numEq ? 3 : 0) + (r.city === city ? 1 : 0);
    if (exact || numEq || shared >= 1) scored.push({ r, exact, score });
  }
  scored.sort((a, b) => b.score - a.score || Number(b.r.city === city) - Number(a.r.city === city) || a.r.id.localeCompare(b.r.id));
  return scored.slice(0, 5).map(({ r, exact }) => ({ id: r.id, name: r.name, city: r.city, exact }));
}

/* ------------------------------ explanations ------------------------------ */

const titleCase = (s: string) => s.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
const quote = (s: string) => `"${s.length > 60 ? `${s.slice(0, 57)}...` : s}"`;

function resolveCuisine(input: string | undefined): Cuisine | null | 'unknown' {
  if (input === undefined || !input.trim()) return null;
  const key = [...tokenSet(input)].filter((t) => t !== 'food' && t !== 'cuisine').sort().join(' ');
  for (const c of CUISINES) {
    const ck = [...tokenSet(c)].filter((t) => t !== 'food').sort().join(' ');
    if (ck === key) return c;
  }
  return 'unknown';
}

/** Cuisines whose tokens cover every term, when the terms are cuisine words only ("chinese", "dessert"). */
function cuisinesForTerms(index: CatalogIndex, terms: readonly string[]): Cuisine[] {
  if (!terms.length) return [];
  return CUISINES.filter((c) => terms.every((t) => index.cuisineTokens.get(c)!.has(t)));
}

function describeFilters(c: Constraints): string {
  const parts: string[] = [];
  if (c.maxPrice !== undefined) parts.push(`price up to ₹${c.maxPrice}`);
  if (c.maxEta !== undefined) parts.push(`arriving within ${c.maxEta} min`);
  if (c.minSpice !== undefined) parts.push(`spice ${c.minSpice} or more`);
  if (c.maxSpice !== undefined) parts.push(`spice ${c.maxSpice} or less`);
  if (c.vegOnly) parts.push('veg only');
  if (c.nonvegOnly) parts.push('non-veg only');
  if (c.jainOnly) parts.push('Jain only');
  if (c.minRating !== undefined) parts.push(`restaurant rating ${c.minRating}+`);
  return parts.join(', ') || 'your filters';
}

/** "Contains soy (all 75); Not veg (12 of 75)". */
function describeReasons(counts: Map<string, number>, total: number, limit = 3): string {
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([reason, n]) => `${reason} (${n === total ? `all ${n}` : `${n} of ${total}`})`)
    .join('; ');
}

const listCities = (cities: readonly string[]) => cities.join(', ');

function phraseFor(c: Constraints, parsed: ParsedQuery): string {
  return c.terms.length ? quote(c.terms.join(' ')) : parsed.unknown.length ? quote(parsed.unknown.join(' ')) : 'your request';
}

/** Where else the text matches (open restaurants), and whether every match there is blocked for this user. */
function elsewhere(ctx: SearchContext, c: Constraints): { cities: City[]; allBlocked: boolean; reasons: Map<string, number>; total: number } {
  const cities: City[] = [];
  let safe = 0;
  let text = 0;
  const reasons = new Map<string, number>();
  for (const city of ctx.index.restaurantsByCity.keys()) {
    if (city === c.city) continue;
    const r = run(ctx, { ...c, city, scope: null, includeClosed: false });
    if (r.nText > 0) cities.push(city);
    text += r.nText;
    safe += r.nTextSafe;
    for (const [k, v] of r.reasonCounts) reasons.set(k, (reasons.get(k) ?? 0) + v);
  }
  return { cities, allBlocked: text > 0 && safe === 0, reasons, total: text };
}

function emptyReason(ctx: SearchContext, c: Constraints, parsed: ParsedQuery, res: RunResult): string {
  const city = c.city;
  if (c.minSpice !== undefined && c.maxSpice !== undefined && c.minSpice > c.maxSpice) {
    return `The spice filters conflict: at least ${c.minSpice} and at most ${c.maxSpice}.`;
  }
  const phrase = phraseFor(c, parsed);
  if (c.scope) {
    const names = [...c.scope].map((id) => ctx.index.restaurants.get(id)!.name).join(' or ');
    if (res.candidates === 0) return `${names} is closed right now and cannot take orders.`;
    if (res.nText === 0) return `${names} has no dish matching ${phrase}.`;
    if (res.nTextSafe === 0) return `Nothing matching ${phrase} at ${names} fits your profile: ${describeReasons(res.reasonCounts, res.nText)}.`;
    return `Nothing matching ${phrase} at ${names} fits ${describeFilters(c)} and your profile.`;
  }
  const cuisineOnly = c.cuisine ? [c.cuisine] : cuisinesForTerms(ctx.index, c.terms);
  if (res.candidates === 0 || res.nText === 0) {
    let msg: string;
    if (res.candidates === 0 && c.minRating !== undefined && !c.cuisine) {
      msg = `No open restaurants in ${city} are rated ${c.minRating} or higher.`;
    } else if (cuisineOnly.length && (res.candidates === 0 || c.terms.every((t) => cuisineOnly.some((cu) => ctx.index.cuisineTokens.get(cu)!.has(t))))) {
      msg = `No open ${cuisineOnly.join(' or ')} restaurants in ${city}${c.minRating !== undefined ? ` rated ${c.minRating}+` : ''}.`;
    } else if (!c.terms.length && parsed.unknown.length) {
      msg = `No dish called ${quote(parsed.unknown.join(' '))} is on any menu.`;
      return msg;
    } else {
      msg = `No dish matching ${phrase} in ${city}.`;
    }
    const far = elsewhere(ctx, c);
    if (far.cities.length) {
      msg += ` Matches exist only in ${listCities(far.cities)}, outside your delivery area.`;
      if (far.allBlocked) msg += ` Even there, every match conflicts with your profile: ${describeReasons(far.reasons, far.total)}.`;
    }
    return msg;
  }
  if (res.nTextSafe === 0) {
    const what = c.terms.length ? ` matching ${phrase}` : '';
    const n = res.nText;
    return `${n === 1 ? 'The only dish' : `All ${n} dishes`}${what} in ${city} ${n === 1 ? 'conflicts' : 'conflict'} with your profile: ${describeReasons(res.reasonCounts, n)}.`;
  }
  if (res.nTextFilter === 0) {
    return `No dish matching ${phrase} in ${city} fits ${describeFilters(c)}.`;
  }
  return `The dishes matching ${phrase} that fit ${describeFilters(c)} all conflict with your profile (${describeReasons(res.reasonCounts, res.nText)}); the safe ones miss those filters.`;
}

interface HintSpec {
  label: string;
  relax: (c: Constraints) => Constraints;
  describe: (r: RunResult, n: number) => string;
}

const allMatched = (r: RunResult) => [...r.matched.values()].flat();
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const have = (n: number) => (n === 1 ? 'has' : 'have');

function hints(ctx: SearchContext, c: Constraints, res: RunResult): string[] {
  const specs: HintSpec[] = [];
  if (c.maxPrice !== undefined) {
    specs.push({
      label: 'max_price',
      relax: (x) => ({ ...x, maxPrice: undefined }),
      describe: (r, n) => `Raise max_price to ${Math.min(...allMatched(r).map((s) => s.summary.price))}: ${plural(n, 'restaurant')} then ${have(n)} a safe match.`,
    });
  }
  if (c.maxEta !== undefined) {
    specs.push({
      label: 'max_eta_minutes',
      relax: (x) => ({ ...x, maxEta: undefined }),
      describe: (r, n) => `Raise max_eta_minutes to ${Math.min(...allMatched(r).map((s) => s.summary.eta.total))}: ${plural(n, 'restaurant')} then ${have(n)} a safe match.`,
    });
  }
  if (c.minSpice !== undefined) {
    specs.push({
      label: 'min_spice',
      relax: (x) => ({ ...x, minSpice: undefined }),
      describe: (r, n) => `Lower min_spice to ${Math.max(...allMatched(r).map((s) => s.summary.spice_level))}: ${plural(n, 'restaurant')} then ${have(n)} a safe match.`,
    });
  }
  if (c.maxSpice !== undefined) {
    specs.push({
      label: 'max_spice',
      relax: (x) => ({ ...x, maxSpice: undefined }),
      describe: (r, n) => `Raise max_spice to ${Math.min(...allMatched(r).map((s) => s.summary.spice_level))}: ${plural(n, 'restaurant')} then ${have(n)} a safe match.`,
    });
  }
  if (c.minRating !== undefined) {
    specs.push({
      label: 'min_rating',
      relax: (x) => ({ ...x, minRating: undefined }),
      describe: (r, n) =>
        `Lower min_rating to ${Math.max(...[...r.matched.keys()].map((id) => ctx.index.restaurants.get(id)!.rating))}: ${plural(n, 'restaurant')} then ${have(n)} a safe match.`,
    });
  }
  if (c.cuisine) {
    const cu = c.cuisine;
    specs.push({
      label: 'cuisine',
      relax: (x) => ({ ...x, cuisine: null }),
      describe: (_r, n) => `Drop cuisine "${cu}": ${plural(n, 'restaurant')} then ${have(n)} a safe match.`,
    });
  }
  if (c.terms.length >= 2) {
    for (const t of c.terms) {
      const rest = c.terms.filter((x) => x !== t);
      specs.push({
        label: `query:${t}`,
        relax: (x) => ({ ...x, terms: rest }),
        describe: (r, n) => {
          const names = [...new Set(allMatched(r).sort(dishOrder.relevance).map((s) => s.entry.base))].slice(0, 3);
          return `Search ${quote(rest.join(' '))} instead: ${plural(n, 'restaurant')} ${have(n)} safe matches (e.g. ${names.join(', ')}).`;
        },
      });
    }
  }
  for (const t of c.excludeTerms) {
    specs.push({
      label: `exclude:${t}`,
      relax: (x) => ({ ...x, excludeTerms: x.excludeTerms.filter((e) => e !== t) }),
      describe: (_r, n) => `Allow "${t}": ${plural(n, 'restaurant')} then ${have(n)} a safe match.`,
    });
  }
  const out: string[] = [];
  for (const s of specs) {
    const r = run(ctx, s.relax(c));
    if (r.matched.size) out.push(s.describe(r, r.matched.size));
  }
  // Every dish named is unsafe: offer safe dishes of the same cuisine ("prawn curry" -> Fish Fry).
  if (res.nText > 0 && res.nTextSafe === 0 && c.terms.length) {
    for (const cu of [...res.textCuisines].sort()) {
      const r = run(ctx, { ...c, terms: [], excludeTerms: [], cuisine: cu as Cuisine });
      if (!r.matched.size) continue;
      const names = [...new Set(allMatched(r).sort(dishOrder.relevance).map((x) => x.entry.base))].slice(0, 3);
      out.push(`Safe ${cu} dishes that fit: ${names.join(', ')} (search with cuisine "${cu}").`);
    }
  }
  // Nothing close is safe here ("chinese food" with a soy allergy, "dessert" where no
  // restaurant makes one): name other cuisines in the city with safe dishes that fit
  // the same filters and diet. Labelled as other cuisines, never as the dish asked for.
  if (!out.length && !c.scope && (c.terms.length || c.cuisine)) {
    const what = c.terms.length ? quote(c.terms.join(' ')) : c.cuisine!;
    const other = (x: Constraints) => {
      const byCuisine = new Map<string, Scored[]>();
      for (const s of allMatched(run(ctx, { ...x, terms: [], cuisine: null }))) {
        const cu = s.entry.restaurant.cuisine;
        if (cu !== c.cuisine) byCuisine.set(cu, [...(byCuisine.get(cu) ?? []), s]);
      }
      return [...byCuisine.entries()]
        .map(([cu, list]) => ({ cu, list: list.sort(dishOrder.relevance), restaurants: new Set(list.map((s) => s.entry.restaurant.id)).size }))
        .sort((a, b) => b.restaurants - a.restaurants || b.list[0]!.score - a.list[0]!.score || a.cu.localeCompare(b.cu))
        .slice(0, 3)
        .map(({ cu, list }) => `${cu} (e.g. ${[...new Set(list.map((s) => s.entry.base))].slice(0, 2).join(', ')})`);
    };
    const fit = other(c);
    if (fit.length) {
      out.push(`Other cuisines in ${c.city} with safe dishes that fit: ${fit.join('; ')}. These are not ${what}; offer them as an alternative.`);
    } else {
      // Nothing fits the price, time or spice filters either: name what is safe without them (diet and allergens still apply).
      const loose = other({ ...c, maxPrice: undefined, maxEta: undefined, minSpice: undefined, maxSpice: undefined, minRating: undefined });
      if (loose.length) {
        out.push(
          `No other cuisine in ${c.city} has a safe dish that fits ${describeFilters(c)}. Without those filters: ${loose.join('; ')}. These are not ${what}.`,
        );
      }
    }
  }
  return out;
}

/* ---------------------------------- entry --------------------------------- */

/** Warning for a query cut at MAX_QUERY_CHARS / MAX_QUERY_WORDS (only the start was read). */
export function truncatedWarning(query: string): Warning {
  return warning('CONSTRAINT_RELAXED', `The query is long, so only its first ${MAX_QUERY_WORDS} words (${MAX_QUERY_CHARS} characters at most) were read.`, {
    field: 'query',
    from: query.length,
    to: MAX_QUERY_CHARS,
  });
}

export function vocabularyFor(index: CatalogIndex, guards: GuardrailService): QueryVocabulary {
  return {
    food: index.foodVocabulary,
    nameStems: new Set(index.stems.keys()),
    nameWords: index.nameWords,
    nameSuffixes: new Set([...index.stems.keys()].map((k) => k.split(' ').at(-1)!)),
    isAllergenWord: (w) => guards.normaliseAllergens([w.replace(/_/g, ' ')]).allergens.length > 0,
  };
}

/** A restaurant name given on its own (restaurant_name), as a name query. */
export function nameQueryFrom(text: string, vocab: QueryVocabulary): NameQuery | null {
  const ws = words(text.slice(0, 100));
  if (!ws.length) return null;
  const detected = detectName(ws, vocab).name;
  if (detected) return detected;
  const last = ws.at(-1)!;
  const number = /^\d+$/.test(last) ? Number(last) : null;
  const stem = number === null ? ws : ws.slice(0, -1);
  return stem.length ? { text: ws.join(' '), stem, number } : null;
}

/** Warning for query text that could not be read (emoji, an unknown script). */
function unreadableWarning(pieces: readonly string[]): Warning {
  return warning(
    'QUERY_NOT_UNDERSTOOD',
    `Could not read ${pieces.map((p) => `"${p}"`).join(', ')} in the query, so ${pieces.length === 1 ? 'it was' : 'they were'} ignored. Use dish or cuisine words in English or Hinglish (Hindi script is read for common food words).`,
    { field: 'query', ignored: [...pieces] },
  );
}

export function runSearch(
  index: CatalogIndex,
  guards: GuardrailService,
  vocab: QueryVocabulary,
  profile: Profile,
  input: SearchRestaurantsInput,
): SearchRestaurantsOutput {
  const parsed = parseQuery(input.query, vocab);
  // restaurant_name (Phase 3): the named restaurant wins over a name inside the query.
  if (input.restaurant_name?.trim()) {
    const named = nameQueryFrom(input.restaurant_name, vocab);
    if (named) parsed.name = named;
  }
  const extraAllergens = [...(input.exclude_allergens ?? []), ...parsed.extraAllergens];
  const ctx: SearchContext = { index, guards, profile, extraAllergens, reasons: new Map() };
  const city = profile.address.city;
  const warnings: Warning[] = [];
  const allergenNote = guards.normaliseAllergens([...profile.custom_allergens, ...extraAllergens]).warnings;
  warnings.push(...allergenNote.filter((w) => w.code === 'ALLERGEN_NOT_VERIFIABLE'));
  if (parsed.truncated) warnings.push(truncatedWarning(input.query ?? ''));
  if (parsed.unreadable.length) warnings.push(unreadableWarning(parsed.unreadable));

  const empty = (reason: string, extra: Partial<SearchRestaurantsOutput> = {}): SearchRestaurantsOutput => ({
    restaurants: [],
    name_matches: [],
    total_matches: 0,
    blocked_matches: [],
    empty_reason: reason,
    relaxation_hints: [],
    warnings,
    ...extra,
  });

  // Nothing in the query could be read (emoji only, an unknown script): say
  // so, and never answer with an unrelated list.
  if (parsed.unreadable.length && parsed.readableWords === 0 && !parsed.name && !input.cuisine) {
    return empty(`The query ${quote(input.query ?? '')} could not be read, so nothing was searched. Ask the user for a dish or cuisine in words, e.g. "paneer", "biryani" or "Chinese".`, {
      relaxation_hints: [`Known cuisines: ${CUISINES.join(', ')}.`],
    });
  }

  const cuisine = resolveCuisine(input.cuisine);
  if (cuisine === 'unknown') {
    return empty(`Unknown cuisine ${quote(input.cuisine ?? '')}. Cuisines: ${CUISINES.join(', ')}.`, {
      relaxation_hints: [`Use one of: ${CUISINES.join(', ')}.`],
    });
  }

  const isOpen = (m: NameMatch) => index.restaurants.get(m.id)?.is_open ?? false;
  // Restaurant-name lookups are kept apart from food matching.
  let scope: Set<string> | null = null;
  const nameMatches = parsed.name ? lookupNames(index, parsed.name, city) : [];
  if (parsed.name) {
    const exactHere = nameMatches.filter((m) => m.exact && m.city === city);
    if (!exactHere.length) {
      const exactElsewhere = nameMatches.filter((m) => m.exact);
      const near = nameMatches.filter((m) => !m.exact);
      const reason = exactElsewhere.length
        ? `${exactElsewhere.map((m) => `${m.name} is in ${m.city}`).join('; ')}, outside your delivery area (${city}).`
        : `No restaurant is called ${quote(titleCase(parsed.name.text))}.${near.length ? ` Closest names: ${near.map((m) => `${m.name} (${m.id}, ${m.city})`).join(', ')}. These are different restaurants; ask before using one.` : ''}`;
      // The closest name in the user's city; a closed one is named as closed so it is not offered as orderable.
      const first = near.find((m) => m.city === city);
      return empty(reason, {
        name_matches: nameMatches,
        relaxation_hints: first
          ? [`Closest name in ${city}: ${first.name} (${first.id})${isOpen(first) ? '' : ', closed right now'}. Confirm with the user first.`]
          : [],
      });
    }
    scope = new Set(exactHere.map((m) => m.id));
  }

  const minOf = (a: number | undefined, b: number | undefined) => (a === undefined ? b : b === undefined ? a : Math.min(a, b));
  const maxOf = (a: number | undefined, b: number | undefined) => (a === undefined ? b : b === undefined ? a : Math.max(a, b));
  const c: Constraints = {
    city,
    scope,
    includeClosed: input.include_closed ?? false,
    cuisine,
    minRating: input.min_rating,
    terms: parsed.terms,
    excludeTerms: parsed.excludeTerms,
    maxPrice: minOf(input.max_price, parsed.maxPrice),
    maxEta: minOf(input.max_eta_minutes, parsed.maxEta),
    minSpice: maxOf(input.min_spice, parsed.minSpice),
    maxSpice: minOf(input.max_spice, parsed.maxSpice),
    vegOnly: Boolean(input.veg_only) || parsed.vegOnly,
    nonvegOnly: parsed.nonvegOnly,
    jainOnly: parsed.jainOnly,
  };

  // Only unknown words and nothing else: there is nothing to match on.
  const onlyUnknown = parsed.unknown.length > 0 && !parsed.terms.length && !parsed.name;
  let effective = c;
  let res = onlyUnknown ? null : run(ctx, c);

  // "Spicy" means 4+; if nothing fits, relax to 3 and say so (LLD 3).
  if (res && !res.matched.size && c.minSpice !== undefined && c.minSpice >= SPICY_MIN) {
    for (let m = c.minSpice - 1; m >= SPICY_RELAXED_MIN; m--) {
      const relaxed = { ...c, minSpice: m };
      const r2 = run(ctx, relaxed);
      if (r2.matched.size) {
        warnings.push(
          warning('CONSTRAINT_RELAXED', `Nothing fits spice ${c.minSpice} or more, so this shows spice ${m} or more.`, {
            field: 'min_spice',
            from: c.minSpice,
            to: m,
          }),
        );
        effective = relaxed;
        res = r2;
        break;
      }
    }
  }

  if (!res) {
    return empty(`No dish called ${quote(parsed.unknown.join(' '))} is on any menu. Try a dish or cuisine name.`, {
      relaxation_hints: [`Known cuisines: ${CUISINES.join(', ')}.`],
    });
  }

  const ranked = rank(res.matched, index, input.sort ?? 'relevance');
  const showBlocked = effective.terms.length > 0 || scope !== null || !ranked.length;
  const blockedSource = res.blockedFiltered.size ? res.blockedFiltered : ranked.length ? new Map<string, Set<string>>() : res.blockedText;
  const blocked_matches = showBlocked
    ? [...blockedSource.entries()].slice(0, 10).map(([name, reasons]) => ({ name, reasons: [...reasons] }))
    : [];

  // A named restaurant that exists here: say so plainly, with its id and
  // open status, whether or not it has a safe match (Phase 3, item 5).
  const namedHere = scope && scope.size === 1 ? index.restaurants.get([...scope][0]!) ?? null : null;
  const namedInfo = (hasMatch: boolean, note: string) =>
    namedHere ? { id: namedHere.id, name: namedHere.name, city: namedHere.city, is_open: namedHere.is_open, has_safe_match: hasMatch, note } : null;

  if (!ranked.length && namedHere && (effective.terms.length > 0 || effective.cuisine !== null)) {
    // The restaurant exists but has no safe match for the request. Offer
    // other restaurants, labelled as alternatives, never as the named one.
    const why = emptyReason(ctx, effective, parsed, res);
    const state = namedHere.is_open ? 'open' : 'closed right now';
    const note = `${namedHere.name} (${namedHere.id}) exists in ${city} and is ${state}, but ${why.replace(/\.$/, '')}. Call get_menu with restaurant_id ${namedHere.id} to see what it does offer. Any restaurants listed here are alternatives, not ${namedHere.name}.`;
    const wider = run(ctx, { ...effective, scope: null });
    const others = rank(wider.matched, index, input.sort ?? 'relevance').filter((r) => r.restaurant.id !== namedHere.id);
    warnings.push(
      warning('CONSTRAINT_RELAXED', `${namedHere.name} has no safe match for this request, so other restaurants are listed as alternatives.`, {
        field: 'restaurant_name',
        restaurant_id: namedHere.id,
      }),
    );
    return {
      restaurants: others.slice(0, input.limit ?? 10).map((r) => ({ ...toResult(r, profile), is_alternative: true })),
      named_restaurant: namedInfo(false, note),
      name_matches: nameMatches,
      total_matches: others.length,
      blocked_matches,
      empty_reason: others.length ? null : `${why} No other restaurant in ${city} has a safe match either.`,
      relaxation_hints: [`Call get_menu with restaurant_id ${namedHere.id} to see what ${namedHere.name} offers.`],
      warnings,
    };
  }

  if (!ranked.length) {
    return {
      restaurants: [],
      named_restaurant: namedHere
        ? namedInfo(false, `${namedHere.name} (${namedHere.id}) exists in ${city} and is ${namedHere.is_open ? 'open' : 'closed right now'}, but nothing there fits this request. Call get_menu with restaurant_id ${namedHere.id} to see its dishes.`)
        : null,
      name_matches: nameMatches,
      total_matches: 0,
      blocked_matches,
      empty_reason: emptyReason(ctx, effective, parsed, res),
      relaxation_hints: hints(ctx, effective, res),
      warnings,
    };
  }
  return {
    restaurants: ranked.slice(0, input.limit ?? 10).map((r) => toResult(r, profile)),
    named_restaurant: namedHere
      ? namedInfo(true, `${namedHere.name} (${namedHere.id}) exists in ${city}, is ${namedHere.is_open ? 'open' : 'closed right now'}, and has safe dishes for this request.`)
      : null,
    name_matches: nameMatches,
    total_matches: ranked.length,
    blocked_matches,
    empty_reason: null,
    relaxation_hints: [],
    warnings,
  };
}

