import { describe, expect, it } from 'vitest';
import { createPasswordHasher, DEFAULT_SCRYPT_PARAMS, TEST_SCRYPT_PARAMS, type DeriveCost } from './password';

describe('password hashing (scrypt)', () => {
  const hasher = createPasswordHasher(TEST_SCRYPT_PARAMS);

  it('verifies the right password and rejects others', async () => {
    const stored = await hasher.hash('correct horse battery');
    expect(await hasher.verify('correct horse battery', stored)).toBe(true);
    expect(await hasher.verify('correct horse batterY', stored)).toBe(false);
    expect(await hasher.verify('', stored)).toBe(false);
  });

  it('salts every hash', async () => {
    const [a, b] = await Promise.all([hasher.hash('same'), hasher.hash('same')]);
    expect(a).not.toBe(b);
  });

  it('treats NFC and NFD spellings of a password as the same', async () => {
    const stored = await hasher.hash('caf\u00e9 au lait');
    expect(await hasher.verify('cafe\u0301 au lait', stored)).toBe(true);
  });

  it.each([
    '',
    'plain',
    'bcrypt$1$2$3$4$5',
    'scrypt$1000$8$1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNoaGFzaA', // N not a power of two
    `scrypt$${2 ** 24}$8$1$c2FsdHNhbHQ$aGFzaGhhc2hoYXNoaGFzaA`, // N too large to spend work on
    'scrypt$1024$8$1$$aGFzaGhhc2hoYXNoaGFzaA', // no salt
  ])('a malformed stored hash %j never verifies', async (stored) => {
    expect(await hasher.verify('anything', stored)).toBe(false);
  });

  it('the dummy check is always false', async () => {
    expect(await hasher.verifyDummy('anything')).toBe(false);
  });

  it('the dummy check runs one real scrypt derivation with the same cost as verify', async () => {
    const derives: DeriveCost[] = [];
    const observed = createPasswordHasher(TEST_SCRYPT_PARAMS, { onDerive: (c) => derives.push(c) });
    const stored = await observed.hash('correct horse battery');
    await observed.warmUp();
    derives.length = 0;
    expect(await observed.verify('wrong horse battery', stored)).toBe(false);
    const real = derives.splice(0);
    expect(await observed.verifyDummy('wrong horse battery')).toBe(false);
    expect(real).toHaveLength(1);
    expect(derives).toEqual(real);
    expect(derives[0]).toEqual({ N: TEST_SCRYPT_PARAMS.N, r: TEST_SCRYPT_PARAMS.r, p: TEST_SCRYPT_PARAMS.p, keyLength: TEST_SCRYPT_PARAMS.keyLength });
  });

  it('production parameters follow OWASP (N=2^15, r=8, p=3) and round-trip', async () => {
    expect(DEFAULT_SCRYPT_PARAMS).toMatchObject({ N: 32768, r: 8, p: 3 });
    const prod = createPasswordHasher();
    const stored = await prod.hash('correct horse battery');
    expect(stored.startsWith('scrypt$32768$8$3$')).toBe(true);
    expect(await prod.verify('correct horse battery', stored)).toBe(true);
    // a hash made with other parameters still verifies: they are stored with it
    expect(await prod.verify('x', await hasher.hash('x'))).toBe(true);
  });
});
