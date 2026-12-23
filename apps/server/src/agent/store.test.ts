import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeClock, SequentialIds, initialAgentState } from '@twiggy/contracts';
import { users, type DbHandle } from '@twiggy/db';
import { createTestDb } from '@twiggy/db/testing';
import { DbConversationStore, MemoryConversationStore, type ConversationStore } from './store';

// Conversations are stored per user and isolated: another user's id behaves
// exactly like a missing one. Same suite for both stores; the database store
// runs on PGlite with the real migration.

let db: DbHandle;
beforeAll(async () => {
  db = await createTestDb();
  await db.db.insert(users).values([{ id: 'usr_a' }, { id: 'usr_b' }]);
});
afterAll(async () => {
  await db?.close();
});

// One id sequence for the shared database, so each test's rows are new.
const dbIds = new SequentialIds();
const stores: [string, () => ConversationStore][] = [
  ['memory', () => new MemoryConversationStore({ clock: new FakeClock(), ids: new SequentialIds() })],
  ['postgres (PGlite)', () => new DbConversationStore({ db: db.db, clock: new FakeClock(), ids: dbIds })],
];

describe.each(stores)('%s conversation store', (_name, make) => {
  it('stores state and messages in order, and counts user turns', async () => {
    const store = make();
    const c = await store.create('usr_a');
    expect(c.state).toEqual(initialAgentState());
    await store.addMessage('usr_a', c.id, { id: 'msg_1', role: 'user', parts: [{ type: 'text', text: 'hi' }] });
    await store.addMessage('usr_a', c.id, { id: 'msg_2', role: 'assistant', parts: [{ type: 'text', text: 'hello' }, { type: 'event', event: { type: 'cart' } }] });
    await store.addMessage('usr_a', c.id, { id: 'msg_3', role: 'user', parts: [{ type: 'text', text: 'spicy' }] });
    const state = { ...initialAgentState(), language: 'hinglish' as const, lastAskedTurn: 1, pending: { confirmationId: 'cnf_1', stage: 'first' as const, shownInMessageId: 'msg_2' } };
    await store.saveState('usr_a', c.id, state);
    const again = await store.get('usr_a', c.id);
    expect(again?.state).toEqual(state);
    expect(again?.turns).toBe(2);
    const list = await store.listMessages('usr_a', c.id, 10);
    expect(list.map((m) => m.id)).toEqual(['msg_1', 'msg_2', 'msg_3']);
    expect((await store.listMessages('usr_a', c.id, 2)).map((m) => m.id)).toEqual(['msg_2', 'msg_3']);
    expect((await store.getMessage('usr_a', c.id, 'msg_2'))?.parts[1]).toEqual({ type: 'event', event: { type: 'cart' } });
  });

  it("another user's conversation looks missing and cannot be written", async () => {
    const store = make();
    const c = await store.create('usr_a');
    await store.addMessage('usr_a', c.id, { id: 'msg_x1', role: 'user', parts: [{ type: 'text', text: 'secret' }] });
    expect(await store.get('usr_b', c.id)).toBeNull();
    expect(await store.listMessages('usr_b', c.id, 10)).toEqual([]);
    expect(await store.getMessage('usr_b', c.id, 'msg_x1')).toBeNull();
    await store.saveState('usr_b', c.id, { ...initialAgentState(), language: 'hinglish' });
    await store.addMessage('usr_b', c.id, { id: 'msg_x2', role: 'user', parts: [{ type: 'text', text: 'injected' }] });
    const own = await store.get('usr_a', c.id);
    expect(own?.state.language).toBe('en');
    expect((await store.listMessages('usr_a', c.id, 10)).map((m) => m.id)).toEqual(['msg_x1']);
    expect(await store.get('usr_a', 'cnv_unknown')).toBeNull();
  });

  it('a corrupt stored state falls back to the initial state', async () => {
    const store = make();
    const c = await store.create('usr_a');
    await store.saveState('usr_a', c.id, { nonsense: true } as never);
    expect((await store.get('usr_a', c.id))?.state).toEqual(initialAgentState());
  });
});
