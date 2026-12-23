import { describe, expect, it } from 'vitest';
import { CITY_CENTRE, type Dish, type Profile, type Restaurant } from '@twiggy/contracts';
import { assertDishAllowed, blockedReasons, isGroupProfile, mergeGroupProfile, strictestDiet } from './index';

const [lat, lng] = CITY_CENTRE.Bengaluru;
const profile = (p: Partial<Profile> & { user_id: string }): Profile => ({
  diet: 'nonveg',
  allergens: [],
  custom_allergens: [],
  budget: null,
  address: { text: 'Bengaluru city centre', city: 'Bengaluru', lat, lng },
  updated_at: '2026-01-01T00:00:00.000Z',
  ...p,
});
const restaurant: Restaurant = {
  id: 'R001',
  name: 'Chaat Hub 1',
  city: 'Bengaluru',
  cuisine: 'South Indian',
  description: 'South Indian restaurant in Bengaluru.',
  description_flagged: false,
  lat,
  lng,
  rating: 4,
  open_hours: '09:00-23:00',
  is_open: true,
  price_band: 2,
} as Restaurant;
const dish = (d: Partial<Dish>): Dish =>
  ({ id: 'D0010', restaurant_id: 'R001', name: 'Lemon Rice', veg_type: 'veg', jain_friendly: false, spice_level: 1, allergens: [], price: 228, prep_minutes: 15, rating: 4, ...d }) as Dish;

describe('strictestDiet', () => {
  it('follows nonveg > eggetarian > veg > jain', () => {
    expect(strictestDiet(['nonveg'])).toBe('nonveg');
    expect(strictestDiet(['nonveg', 'eggetarian'])).toBe('eggetarian');
    expect(strictestDiet(['eggetarian', 'veg', 'nonveg'])).toBe('veg');
    expect(strictestDiet(['veg', 'jain', 'nonveg'])).toBe('jain');
    expect(strictestDiet([])).toBe('nonveg');
  });
  it('fails closed to jain on a diet outside the enum', () => {
    expect(strictestDiet(['nonveg', 'carnivore' as never])).toBe('jain');
  });
});

describe('mergeGroupProfile', () => {
  const host = profile({ user_id: 'usr_host', diet: 'nonveg', allergens: ['dairy'], budget: 900 });
  const guest = profile({
    user_id: 'usr_guest',
    diet: 'veg',
    allergens: ['peanut'],
    custom_allergens: ['fish'],
    address: { text: '221B Guest Street', city: 'Mumbai', lat: 1, lng: 2 },
    budget: 50,
  });

  it('unions every allergen, takes the strictest diet, and keeps the host address and budget', () => {
    const m = mergeGroupProfile(host, [guest]);
    expect(m.allergens).toEqual(['dairy', 'peanut']);
    expect(m.custom_allergens).toEqual(['fish']);
    expect(m.diet).toBe('veg');
    expect(m.user_id).toBe('usr_host');
    expect(m.budget).toBe(900);
    expect(m.address).toEqual(host.address);
    expect(m.updated_at).toBe(host.updated_at);
    expect(isGroupProfile(m)).toBe(true);
    expect(isGroupProfile(host)).toBe(false);
  });

  it('normalises synonyms that slipped into storage, so they still block', () => {
    const odd = profile({ user_id: 'usr_x', custom_allergens: ['groundnut', 'nuts'] });
    const m = mergeGroupProfile(host, [odd]);
    expect(m.allergens).toEqual(expect.arrayContaining(['peanut', 'tree_nut', 'dairy']));
  });

  it('never drops anything the host avoids (filters only tighten)', () => {
    const m = mergeGroupProfile(profile({ user_id: 'h', diet: 'jain', allergens: ['soy'], custom_allergens: ['mushroom'] }), [
      profile({ user_id: 'g', diet: 'nonveg' }),
    ]);
    expect(m.diet).toBe('jain');
    expect(m.allergens).toEqual(['soy']);
    expect(m.custom_allergens).toEqual(['mushroom']);
  });
});

describe('group wording names the allergen, never the member', () => {
  const host = profile({ user_id: 'usr_host' });
  const guest = profile({ user_id: 'usr_guest', diet: 'veg', allergens: ['peanut'] });
  const merged = mergeGroupProfile(host, [guest]);

  it('allergen conflict', () => {
    const r = assertDishAllowed(dish({ allergens: ['peanut'] }), restaurant, merged);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe('ALLERGEN_CONFLICT');
    expect(r.error.message).toBe('Lemon Rice contains peanut; a group member is allergic to peanut.');
    expect(JSON.stringify(r.error)).not.toContain('usr_guest');
  });

  it('diet conflict', () => {
    const r = assertDishAllowed(dish({ name: 'Chettinad Chicken', veg_type: 'nonveg' }), restaurant, merged);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toContain("the group's strictest diet is vegetarian");
    expect(blockedReasons(dish({ veg_type: 'nonveg' }), restaurant, merged)).toEqual([
      "non-vegetarian dish (the group's strictest diet is vegetarian)",
    ]);
  });

  it('a profile outside any group keeps the old wording exactly', () => {
    const r = assertDishAllowed(dish({ allergens: ['peanut'] }), restaurant, profile({ user_id: 'solo', allergens: ['peanut'] }));
    expect(!r.ok && r.error.message).toBe('Lemon Rice contains peanut, which the user must avoid.');
    expect(blockedReasons(dish({ veg_type: 'nonveg' }), restaurant, profile({ user_id: 'solo', diet: 'veg' }))).toEqual([
      'non-vegetarian dish (your diet is vegetarian)',
    ]);
  });
});
