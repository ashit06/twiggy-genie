import { CITY_CENTRE, err, ok, type City, type Diet, type GuardrailService, type Profile, type ProfileService, type Result } from '@twiggy/contracts';

// Test helper (not exported from the package): an in-memory ProfileService
// so catalogue and cart tests do not depend on the auth module's real one.

export class StaticProfiles implements ProfileService {
  private readonly profiles = new Map<string, Profile>();
  constructor(private readonly guards: GuardrailService) {}

  set(userId: string, p: { diet: Diet; allergens?: string[]; city?: City; budget?: number | null; lat?: number; lng?: number }): Profile {
    const city = p.city ?? 'Bengaluru';
    const [lat, lng] = CITY_CENTRE[city];
    const n = this.guards.normaliseAllergens(p.allergens ?? []);
    const profile: Profile = {
      user_id: userId,
      diet: p.diet,
      allergens: n.allergens,
      custom_allergens: n.custom,
      budget: p.budget ?? null,
      address: { text: `${city} city centre`, city, lat: p.lat ?? lat, lng: p.lng ?? lng },
      updated_at: '2026-01-01T12:00:00.000Z',
    };
    this.profiles.set(userId, profile);
    return profile;
  }

  async get(userId: string): Promise<Result<Profile>> {
    const p = this.profiles.get(userId);
    return p ? ok(structuredClone(p)) : err('UNAUTHORIZED', 'Unknown user.');
  }

  async update(): Promise<Result<Profile>> {
    return err('NOT_IMPLEMENTED', 'StaticProfiles is read-only.');
  }

  async summary(userId: string) {
    const p = await this.get(userId);
    if (!p.ok) return p;
    const { diet, allergens, custom_allergens, budget } = p.value;
    return ok({ diet, allergens, custom_allergens, budget, city: p.value.address.city });
  }
}
