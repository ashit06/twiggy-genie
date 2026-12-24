import { BudgetSchema, CITY_CENTRE, err, ok, type City, type GuardrailService, type Profile, type ProfileService, type ProfileUpdate, type Result } from '@twiggy/contracts';
import type { FakeContext } from './store';

// FAKE ProfileService (in memory). the auth module builds the real one.

export class FakeProfileService implements ProfileService {
  constructor(
    private readonly ctx: FakeContext,
    private readonly guards: GuardrailService,
  ) {}

  async get(userId: string): Promise<Result<Profile>> {
    const p = this.ctx.store.profiles.get(userId);
    return p ? ok(structuredClone(p)) : err('UNAUTHORIZED', 'Unknown user.');
  }

  async update(userId: string, input: ProfileUpdate): Promise<Result<Profile>> {
    const current = this.ctx.store.profiles.get(userId);
    if (!current) return err('UNAUTHORIZED', 'Unknown user.');
    const next: Profile = structuredClone(current);
    if (input.diet !== undefined) {
      const d = this.guards.normaliseDiet(input.diet);
      if (!d) return err('UNKNOWN_DIET', `Unknown diet "${input.diet}".`);
      next.diet = d;
    }
    if (input.allergens !== undefined) {
      const n = this.guards.normaliseAllergens(input.allergens);
      next.allergens = n.allergens;
      next.custom_allergens = n.custom;
    }
    if (input.budget !== undefined) {
      if (input.budget !== null && !BudgetSchema.safeParse(input.budget).success) {
        return err('VALIDATION_ERROR', 'Budget must be a whole number of rupees above 0, or null for no budget.');
      }
      next.budget = input.budget;
    }
    if (input.city !== undefined) {
      const c: City | null = this.guards.normaliseCity(input.city);
      if (!c) return err('UNKNOWN_CITY', `Unknown city "${input.city}".`);
      if (c !== next.address.city) {
        const [lat, lng] = CITY_CENTRE[c];
        next.address = { text: `${c} city centre`, city: c, lat, lng };
      }
    }
    if (input.address_text !== undefined) next.address.text = input.address_text;
    if (input.lat !== undefined) next.address.lat = input.lat;
    if (input.lng !== undefined) next.address.lng = input.lng;
    next.updated_at = this.ctx.clock.now().toISOString();
    this.ctx.store.profiles.set(userId, next);
    return ok(structuredClone(next));
  }

  async summary(userId: string) {
    const p = await this.get(userId);
    if (!p.ok) return p;
    const { diet, allergens, custom_allergens, budget } = p.value;
    return ok({ diet, allergens, custom_allergens, budget, city: p.value.address.city });
  }
}
