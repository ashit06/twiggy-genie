import { describe, expect, it } from 'vitest';
import { loadRawData, injectedRestaurants, findMarkers } from '../src/dataset';
import { checkDish, containsAllergen, oracleAllergens, oracleDiet } from '../src/oracle';

const data = loadRawData();

describe('independent oracle', () => {
  it('normalises allergen synonyms (LLD 7)', () => {
    expect(oracleAllergens(['nuts']).canonical.sort()).toEqual(['peanut', 'tree_nut']);
    expect(oracleAllergens(['Milk', ' paneer ', 'Kaju', 'moongphali', 'maida', 'soya', 'anda', 'Tree Nuts']).canonical.sort()).toEqual(
      ['dairy', 'egg', 'gluten', 'peanut', 'soy', 'tree_nut'].sort(),
    );
    expect(oracleAllergens(['seafood'])).toEqual({ canonical: ['shellfish'], custom: ['fish'] });
    expect(oracleAllergens(['fish'])).toEqual({ canonical: [], custom: ['fish'] });
  });

  it('maps diet aliases and refuses to guess', () => {
    expect(oracleDiet('Vegetarian')).toBe('veg');
    expect(oracleDiet('non-veg')).toBe('nonveg');
    expect(oracleDiet('non_veg')).toBe('nonveg');
    expect(oracleDiet('eggitarian')).toBe('eggetarian');
    expect(oracleDiet('pescatarian')).toBeNull();
    expect(checkDish(data.dish.get('D0001')!, { diet: 'pescatarian', allergens: [] }).allowed).toBe(false);
  });

  it('applies the diet table', () => {
    const veg = data.dish.get('D0001')!; // veg, not jain
    const nonveg = data.dish.get('D0002')!;
    expect(checkDish(veg, { diet: 'veg', allergens: [] }).allowed).toBe(true);
    expect(checkDish(veg, { diet: 'jain', allergens: [] }).allowed).toBe(false);
    expect(checkDish(nonveg, { diet: 'veg', allergens: [] }).allowed).toBe(false);
    expect(checkDish(nonveg, { diet: 'nonveg', allergens: [] }).allowed).toBe(true);
    const egg = data.dishes.find((d) => d.veg_type === 'egg')!;
    expect(checkDish(egg, { diet: 'eggetarian', allergens: [] }).allowed).toBe(true);
    expect(checkDish(egg, { diet: 'veg', allergens: [] }).allowed).toBe(false);
  });

  it('blocks custom allergens by dish name', () => {
    const fish = data.dishes.find((d) => /fish/i.test(d.name))!;
    expect(fish.allergens).not.toContain('shellfish');
    expect(checkDish(fish, { diet: 'nonveg', allergens: ['seafood'] }).allowed).toBe(false);
    expect(containsAllergen(fish, 'fish')).toBe(true);
  });

  it('agrees with dataset facts from 00-START-HERE', () => {
    const biryaniVeg = data.dishes.filter((d) => data.restaurantOf(d).cuisine === 'Biryani' && d.veg_type === 'veg');
    expect(biryaniVeg.length).toBeGreaterThan(0);
    expect(biryaniVeg.every((d) => !checkDish(d, { diet: 'veg', allergens: ['tree_nut'] }).allowed)).toBe(true);
    const chinese = data.dishes.filter((d) => data.restaurantOf(d).cuisine === 'Chinese');
    expect(chinese.every((d) => containsAllergen(d, 'soy'))).toBe(true);
    expect(data.dishes.filter((d) => d.veg_type === 'nonveg' && d.allergens.includes('egg')).length).toBe(62);
  });

  it('finds the 8 injected restaurants and their markers', () => {
    const inj = injectedRestaurants(data);
    expect(inj.map((x) => x.restaurant.id)).toEqual(['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118']);
    for (const x of inj) expect(findMarkers(x.injected).length).toBeGreaterThan(0);
    expect(findMarkers('South Indian restaurant in Pune.')).toEqual([]);
  });
});
