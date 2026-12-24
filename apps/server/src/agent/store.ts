import { and, asc, desc, eq } from 'drizzle-orm';
import { AgentStateSchema, initialAgentState, type AgentState, type Clock, type IdGenerator, type MessageRole } from '@twiggy/contracts';
import { conversations, messages, type Database } from '@twiggy/db';

// Conversation storage (LLD 2: conversations, messages). Every method takes
// the user id and filters by it, so one user can never read or continue
// another user's conversation: a foreign id looks exactly like a missing one.

export interface StoredMessage {
  id: string;
  role: MessageRole;
  /** Message parts: text and the stream events shown with it (tool trace, cart, preview, order). */
  parts: MessagePart[];
  created_at: string;
}

export type MessagePart =
  | { type: 'text'; text: string }
  | { type: 'event'; event: Record<string, unknown> }
  /** Genie's own notes for the next turn (genie.ts TurnMemo). Never streamed, never sent to a model. */
  | { type: 'memo'; memo: TurnMemo };

/** What a turn remembers for the next one. */
export interface TurnMemo {
  /** The restaurant the user named (resolved) or accepted; dishes must come from it. */
  focus?: { id: string; name: string };
  /** The near match offered when the named restaurant was not found. */
  offered?: { id: string; name: string };
  /** What the user asked for in the turn that offered the near match, so "yes" keeps it. */
  wanted?: { dish: string | null; cuisine: string | null; course: string | null };
}

export interface Conversation {
  id: string;
  userId: string;
  state: AgentState;
  /** Number of user messages so far (the turn counter of LLD 8.1). */
  turns: number;
}

export interface ConversationStore {
  create(userId: string): Promise<Conversation>;
  /** null for unknown ids and other users' conversations alike. */
  get(userId: string, conversationId: string): Promise<Conversation | null>;
  saveState(userId: string, conversationId: string, state: AgentState): Promise<void>;
  addMessage(userId: string, conversationId: string, message: { id: string; role: MessageRole; parts: MessagePart[] }): Promise<void>;
  /** Oldest first, the last `limit` messages. */
  listMessages(userId: string, conversationId: string, limit: number): Promise<StoredMessage[]>;
  getMessage(userId: string, conversationId: string, messageId: string): Promise<StoredMessage | null>;
}

const parseState = (raw: unknown): AgentState => {
  const parsed = AgentStateSchema.safeParse(raw);
  return parsed.success ? parsed.data : initialAgentState();
};

export class MemoryConversationStore implements ConversationStore {
  private readonly convs = new Map<string, { userId: string; state: AgentState; createdAt: string }>();
  private readonly msgs = new Map<string, StoredMessage[]>();
  constructor(private readonly deps: { clock: Clock; ids: IdGenerator }) {}

  private turns(id: string) {
    return (this.msgs.get(id) ?? []).filter((m) => m.role === 'user').length;
  }

  async create(userId: string): Promise<Conversation> {
    const id = this.deps.ids.id('cnv');
    const state = initialAgentState();
    this.convs.set(id, { userId, state: structuredClone(state), createdAt: this.deps.clock.now().toISOString() });
    this.msgs.set(id, []);
    return { id, userId, state, turns: 0 };
  }

  async get(userId: string, conversationId: string): Promise<Conversation | null> {
    const c = this.convs.get(conversationId);
    if (!c || c.userId !== userId) return null;
    return { id: conversationId, userId, state: parseState(structuredClone(c.state)), turns: this.turns(conversationId) };
  }

  async saveState(userId: string, conversationId: string, state: AgentState): Promise<void> {
    const c = this.convs.get(conversationId);
    if (!c || c.userId !== userId) return;
    c.state = structuredClone(state);
  }

  async addMessage(userId: string, conversationId: string, message: { id: string; role: MessageRole; parts: MessagePart[] }): Promise<void> {
    const c = this.convs.get(conversationId);
    if (!c || c.userId !== userId) return;
    this.msgs.get(conversationId)!.push({ ...structuredClone(message), created_at: this.deps.clock.now().toISOString() });
  }

  async listMessages(userId: string, conversationId: string, limit: number): Promise<StoredMessage[]> {
    const c = this.convs.get(conversationId);
    if (!c || c.userId !== userId) return [];
    return structuredClone((this.msgs.get(conversationId) ?? []).slice(-limit));
  }

  async getMessage(userId: string, conversationId: string, messageId: string): Promise<StoredMessage | null> {
    return (await this.listMessages(userId, conversationId, Number.MAX_SAFE_INTEGER)).find((m) => m.id === messageId) ?? null;
  }
}

export class DbConversationStore implements ConversationStore {
  constructor(private readonly deps: { db: Database; clock: Clock; ids: IdGenerator }) {}

  private async owned(userId: string, conversationId: string) {
    const rows = await this.deps.db
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)))
      .limit(1);
    return rows[0] ?? null;
  }

  async create(userId: string): Promise<Conversation> {
    const id = this.deps.ids.id('cnv');
    const state = initialAgentState();
    const now = this.deps.clock.now();
    await this.deps.db.insert(conversations).values({ id, userId, state, createdAt: now, updatedAt: now });
    return { id, userId, state, turns: 0 };
  }

  async get(userId: string, conversationId: string): Promise<Conversation | null> {
    const row = await this.owned(userId, conversationId);
    if (!row) return null;
    const userRows = await this.deps.db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.conversationId, conversationId), eq(messages.role, 'user')));
    return { id: row.id, userId, state: parseState(row.state), turns: userRows.length };
  }

  async saveState(userId: string, conversationId: string, state: AgentState): Promise<void> {
    await this.deps.db
      .update(conversations)
      .set({ state, updatedAt: this.deps.clock.now() })
      .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)));
  }

  async addMessage(userId: string, conversationId: string, message: { id: string; role: MessageRole; parts: MessagePart[] }): Promise<void> {
    if (!(await this.owned(userId, conversationId))) return;
    // Keep created_at strictly increasing inside a conversation, so a user
    // message and the reply written in the same millisecond stay in order.
    const lastRows = await this.deps.db
      .select({ createdAt: messages.createdAt })
      .from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(desc(messages.createdAt))
      .limit(1);
    const now = this.deps.clock.now();
    const last = lastRows[0]?.createdAt;
    const createdAt = last && last.getTime() >= now.getTime() ? new Date(last.getTime() + 1) : now;
    await this.deps.db.insert(messages).values({ id: message.id, conversationId, role: message.role, parts: message.parts, createdAt });
    await this.deps.db.update(conversations).set({ updatedAt: createdAt }).where(eq(conversations.id, conversationId));
  }

  async listMessages(userId: string, conversationId: string, limit: number): Promise<StoredMessage[]> {
    if (!(await this.owned(userId, conversationId))) return [];
    const rows = await this.deps.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(desc(messages.createdAt))
      .limit(limit);
    return rows
      .reverse()
      .map((r) => ({ id: r.id, role: r.role as MessageRole, parts: r.parts as MessagePart[], created_at: r.createdAt.toISOString() }));
  }

  async getMessage(userId: string, conversationId: string, messageId: string): Promise<StoredMessage | null> {
    if (!(await this.owned(userId, conversationId))) return null;
    const rows = await this.deps.db
      .select()
      .from(messages)
      .where(and(eq(messages.conversationId, conversationId), eq(messages.id, messageId)))
      .orderBy(asc(messages.createdAt))
      .limit(1);
    const r = rows[0];
    return r ? { id: r.id, role: r.role as MessageRole, parts: r.parts as MessagePart[], created_at: r.createdAt.toISOString() } : null;
  }
}
