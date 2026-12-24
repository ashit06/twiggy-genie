import type { Cart, ChatStreamEvent } from '@twiggy/contracts';
import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { api, ApiError } from '../lib/api';
import { chatReducer, initialChatState, type ChatState, type UserMessage } from '../lib/chat-model';
import { canSpeak, speak, stopSpeaking } from '../lib/voice';
import { useAuth } from './auth';

interface ChatApi {
  state: ChatState;
  send: (text: string, via?: UserMessage['via']) => Promise<void>;
  confirm: (confirmationId: string, stage: 'first' | 'second') => Promise<void>;
  retry: (assistantId: string) => void;
  setCart: (cart: Cart) => void;
  newChat: () => void;
  cartError: string | null;
  reloadCart: () => void;
  speakReplies: boolean;
  setSpeakReplies: (on: boolean) => void;
}

const ChatContext = createContext<ChatApi | null>(null);

let counter = 0;
const localId = (p: string) => `${p}${Date.now().toString(36)}${(counter++).toString(36)}`;

const storageKey = (userId: string) => `twiggy-chat-${userId}`;

function loadTranscript(userId: string): ChatState {
  const saved = sessionStorage.getItem(storageKey(userId));
  if (!saved) return initialChatState;
  try {
    const s = JSON.parse(saved) as ChatState;
    // A reply cut off by the refresh is shown as interrupted, never as still streaming.
    // Running tools in it are marked as not finished. A cut-off confirmation
    // may still have placed the order on the server, so it says where to look.
    const messages = s.messages.map((m) =>
      m.role === 'assistant' && m.status === 'streaming'
        ? {
            ...m,
            status: 'error' as const,
            tools: m.tools.map((t) => (t.state === 'running' ? { ...t, state: 'error' as const, errorCode: null, summary: t.summary ?? 'Did not finish' } : t)),
            error: {
              code: 'NETWORK' as const,
              message: m.canRetry
                ? 'This reply was interrupted by a page refresh.'
                : 'This reply was interrupted by a page refresh. Check Orders to see whether the order went through before confirming again.',
              retryable: true,
            },
          }
        : m,
    );
    return { ...s, messages, busy: false, cart: null };
  } catch {
    return initialChatState;
  }
}

/**
 * Owns the conversation and the cart for the signed-in user. The transcript
 * is kept in sessionStorage so a refresh keeps what is on screen (the server
 * has no endpoint to reload a conversation; noted in the lane F handoff).
 */
export function ChatProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const { expired } = useAuth();
  const [state, dispatch] = useReducer(chatReducer, userId, loadTranscript);
  const [cartError, setCartError] = useState<string | null>(null);
  const [cartAttempt, setCartAttempt] = useState(0);
  const [speakReplies, setSpeakRepliesState] = useState(() => localStorage.getItem('twiggy-speak') === '1');
  const stateRef = useRef(state);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // Saved on every change, including mid-stream, so a refresh during a reply
  // (above all a confirmation) keeps the user's message and what arrived of
  // the answer; loadTranscript marks that answer as interrupted.
  useEffect(() => {
    sessionStorage.setItem(storageKey(userId), JSON.stringify({ ...state, cart: null }));
  }, [state, userId]);

  useEffect(() => {
    let cancelled = false;
    api
      .getCart()
      .then((r) => {
        if (cancelled) return;
        setCartError(null);
        dispatch({ type: 'cart', cart: r.cart });
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (e instanceof ApiError && e.code === 'UNAUTHORIZED') expired();
        else setCartError(e instanceof ApiError ? e.message : 'Could not load your cart.');
      });
    return () => {
      cancelled = true;
    };
  }, [cartAttempt, expired]);

  useEffect(() => () => abort.current?.abort(), []);

  const run = useCallback(
    async (text: string, via: UserMessage['via'], stream: (signal: AbortSignal) => AsyncGenerator<ChatStreamEvent>) => {
      if (stateRef.current.busy) return;
      const pendingId = localId('a_');
      dispatch({ type: 'user', id: localId('u_'), text, via, pendingId });
      const controller = new AbortController();
      abort.current = controller;
      let spoken = '';
      try {
        for await (const event of stream(controller.signal)) {
          if (event.type === 'text-delta') spoken += event.delta;
          dispatch({ type: 'event', pendingId, event });
        }
        if (speakReplies && spoken) speak(spoken);
      } catch (e) {
        if (controller.signal.aborted) return;
        if (e instanceof ApiError && e.code === 'UNAUTHORIZED') {
          expired();
          return;
        }
        const err = e instanceof ApiError ? e : new ApiError('NETWORK', 'Something went wrong.', 0);
        dispatch({
          type: 'failed',
          pendingId,
          code: err.code,
          message: err.message,
          retryable: err.code === 'NETWORK' || err.code === 'LLM_UNAVAILABLE' || err.code === 'RATE_LIMITED' || err.code === 'INTERNAL' || err.code === 'CONTRACT',
        });
      }
    },
    [expired, speakReplies],
  );

  const send = useCallback(
    (text: string, via: UserMessage['via'] = 'typed') =>
      run(text, via, (signal) => api.chat({ message: text, ...(stateRef.current.conversationId ? { conversation_id: stateRef.current.conversationId } : {}) }, signal)),
    [run],
  );

  const confirm = useCallback(
    (confirmationId: string, stage: 'first' | 'second') => {
      const conversationId = stateRef.current.conversationId;
      if (!conversationId) return Promise.resolve();
      return run('Confirm order', 'button', (signal) => api.confirm({ conversation_id: conversationId, confirmation_id: confirmationId, stage }, signal));
    },
    [run],
  );

  const retry = useCallback(
    (assistantId: string) => {
      const msgs = stateRef.current.messages;
      const a = msgs.find((m) => m.role === 'assistant' && m.id === assistantId);
      const u = a?.role === 'assistant' ? msgs.find((m) => m.role === 'user' && m.id === a.replyTo) : undefined;
      if (a?.role === 'assistant' && a.canRetry && u?.role === 'user') void send(u.text, u.via);
    },
    [send],
  );

  const setCart = useCallback((cart: Cart) => dispatch({ type: 'cart', cart }), []);
  const newChat = useCallback(() => {
    abort.current?.abort();
    stopSpeaking();
    dispatch({ type: 'reset' });
  }, []);
  const reloadCart = useCallback(() => setCartAttempt((n) => n + 1), []);
  const setSpeakReplies = useCallback((on: boolean) => {
    if (!canSpeak()) return;
    localStorage.setItem('twiggy-speak', on ? '1' : '0');
    if (!on) stopSpeaking();
    setSpeakRepliesState(on);
  }, []);

  const value = useMemo(
    () => ({ state, send, confirm, retry, setCart, newChat, cartError, reloadCart, speakReplies, setSpeakReplies }),
    [state, send, confirm, retry, setCart, newChat, cartError, reloadCart, speakReplies, setSpeakReplies],
  );
  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function useChat(): ChatApi {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error('useChat outside ChatProvider');
  return ctx;
}
