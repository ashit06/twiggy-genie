import {
  MAX_QUANTITY,
  err,
  ok,
  okVoid,
  warning,
  type AddToCartInput,
  type Cart,
  type CartItem,
  type CartMutationOutput,
  type CartService,
  type CatalogService,
  type GuardrailService,
  type Profile,
  type ProfileService,
  type Result,
  type UpdateCartInput,
  type ViewCartOutput,
  type Warning,
} from '@twiggy/contracts';
import type { FakeContext } from './store';

// FAKE CartService (in memory). the catalogue module builds the real one.

export class FakeCartService implements CartService {
  constructor(
    private readonly ctx: FakeContext,
    private readonly guards: GuardrailService,
    private readonly catalog: CatalogService,
    private readonly profiles: ProfileService,
  ) {}

  /** Cart view for a user; also used by the fake order service. */
  view(userId: string, profile: Profile): Cart {
    const c = this.ctx.store.cart(userId);
    const r = c.restaurantId ? this.catalog.getRestaurant(c.restaurantId) : null;
    const items: CartItem[] = [...c.items.entries()].map(([dishId, quantity]) => {
      const d = this.catalog.getDish(dishId)!;
      return {
        dish_id: d.id,
        name: d.name,
        unit_price: d.price,
        quantity,
        line_total: d.price * quantity,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        spice_level: d.spice_level,
        allergens: [...d.allergens],
        prep_minutes: d.prep_minutes,
      };
    });
    const total = items.reduce((s, i) => s + i.line_total, 0);
    const eta = r && items.length ? this.catalog.eta(r, profile.address, Math.max(...items.map((i) => i.prep_minutes))) : null;
    return {
      restaurant: r && items.length ? { id: r.id, name: r.name, city: r.city, is_open: r.is_open } : null,
      items,
      total,
      eta,
      version: c.version,
    };
  }

  private cityWarnings(userId: string, profile: Profile): Warning[] {
    const c = this.ctx.store.cart(userId);
    const r = c.restaurantId ? this.catalog.getRestaurant(c.restaurantId) : null;
    if (!r || !c.items.size || r.city === profile.address.city) return [];
    return [warning('OUT_OF_DELIVERY_AREA', `${r.name} is in ${r.city}; your address is in ${profile.address.city}. Preview will refuse this cart.`)];
  }

  async get(userId: string): Promise<Result<ViewCartOutput>> {
    const p = await this.profiles.get(userId);
    if (!p.ok) return p;
    return ok({ cart: this.view(userId, p.value), warnings: this.cityWarnings(userId, p.value) });
  }

  private async setQuantity(userId: string, dishId: string, quantity: number, mode: 'add' | 'set', replaceCart: boolean, extra: readonly string[]): Promise<Result<CartMutationOutput>> {
    const p = await this.profiles.get(userId);
    if (!p.ok) return p;
    const min = mode === 'add' ? 1 : 0;
    if (!Number.isInteger(quantity) || quantity < min || quantity > MAX_QUANTITY) {
      return err('INVALID_QUANTITY', `Quantity must be a whole number from ${min} to ${MAX_QUANTITY}.`, { details: { quantity } });
    }
    const dish = this.catalog.getDish(dishId);
    if (!dish) return err('DISH_NOT_FOUND', `No dish ${dishId}.`, { next_step: 'Use get_menu to find dish ids.' });
    const c = this.ctx.store.cart(userId);
    if (mode === 'set' && quantity === 0) {
      // Same as the real CartService: removing a line that is not there succeeds
      // with the unchanged cart and no version bump, so a retried remove is idempotent.
      if (!c.items.has(dishId)) return ok({ cart: this.view(userId, p.value), warnings: this.cityWarnings(userId, p.value) });
      c.items.delete(dishId);
      if (!c.items.size) c.restaurantId = null;
      c.version++;
      return ok({ cart: this.view(userId, p.value), warnings: this.cityWarnings(userId, p.value) });
    }
    const r = this.catalog.getRestaurant(dish.restaurant_id)!;
    const guard = this.guards.assertDishAllowed(dish, r, p.value, extra);
    if (!guard.ok) return guard;
    if (c.items.size && c.restaurantId !== r.id) {
      if (!replaceCart) {
        return err('CART_RESTAURANT_CONFLICT', 'Your cart holds dishes from another restaurant.', {
          details: { cart_restaurant_id: c.restaurantId, dish_restaurant_id: r.id },
          next_step: 'Ask the user, then call add_to_cart with replace_cart: true.',
        });
      }
      c.items.clear();
    }
    const next = mode === 'add' ? (c.items.get(dishId) ?? 0) + quantity : quantity;
    if (next > MAX_QUANTITY) return err('INVALID_QUANTITY', `At most ${MAX_QUANTITY} of one dish.`, { details: { quantity: next } });
    c.items.set(dishId, next);
    c.restaurantId = r.id;
    c.version++;
    return ok({ cart: this.view(userId, p.value), warnings: [...guard.value.warnings, ...this.cityWarnings(userId, p.value)] });
  }

  add(userId: string, input: AddToCartInput) {
    return this.setQuantity(userId, input.dish_id, input.quantity, 'add', input.replace_cart, input.exclude_allergens ?? []);
  }

  update(userId: string, input: UpdateCartInput) {
    return this.setQuantity(userId, input.dish_id, input.quantity, 'set', false, []);
  }

  async clear(userId: string) {
    const c = this.ctx.store.cart(userId);
    c.items.clear();
    c.restaurantId = null;
    c.version++;
    return okVoid();
  }
}
