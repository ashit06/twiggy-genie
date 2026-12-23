// classifyConsent (LLD 8.2). Deterministic and strict: YES only when the
// whole message is an affirmation. Anything longer, any question, any
// condition ("yes but make it two") is OTHER and goes to the normal turn.
// When unsure, do not order.

export type Consent = 'YES' | 'NO' | 'OTHER';

const YES_CORE = new Set([
  'yes', 'yeah', 'yea', 'yep', 'yup', 'y', 'ya', 'yah', 'sure', 'ok', 'okay', 'okk', 'okey', 'k', 'confirm', 'confirmed',
  'haan', 'han', 'ha', 'haa', 'haanji', 'ji', 'done', 'proceed', 'absolutely', 'definitely', 'theek', 'thik', 'chalo',
  'perfect', 'lgtm', 'book', 'place', 'kar', 'karo', 'kardo', 'go', 'bhejo', 'bhej', 'affirmative', '👍',
]);
const YES_FILLER = new Set([
  'please', 'pls', 'plz', 'ahead', 'it', 'the', 'order', 'de', 'dena', 'now', 'hai', 'bhai', 'sir', 'that', "that's",
  'thats', 'fine', 'great', 'good', 'looks', 'sounds', 'right', 'correct', 'sahi', 'ji', 'yes', 'go', 'this',
  'dijiye', 'kijiye', 'karo', 'kar', 'and', 'thanks', 'thank', 'you', 'boss', 'all', 'set',
]);
// Deliberately not fillers: "is" ("is that ok", "is it done" are questions
// typed without "?"), and "one", "just", "for", "with" ("ok just one" changes
// the quantity).
const NO_CORE = new Set([
  'no', 'nope', 'nah', 'na', 'nahi', 'nahin', 'nai', 'cancel', "don't", 'dont', 'mat', 'ruko', 'wait', 'stop', 'chhodo',
  'rehne', 'nevermind', 'never', 'abort', 'hold',
]);
const NO_FILLER = new Set([
  'it', 'now', 'thanks', 'thank', 'you', 'karo', 'kar', 'do', 'please', 'pls', 'not', 'mind', 'skip', 'leave', 'that',
  'this', 'order', 'the', 'bhai', 'abhi', 'on', 'yet', 'dena', 'de', 'chahiye', 'ji', 'sir', 'for', 'one', 'sec', 'second',
]);

/** Exact phrases that are YES even though one word alone would not decide it. */
// "do" is also Hindi for "two": "do kar do" means "make it two", so "do" is
// never a filler word; only these whole phrases use it.
const YES_PHRASES = new Set(['go ahead', 'do it', 'yes do it', 'ok do it', 'please do', 'haan ji kar do', 'ji kar do', 'yes kar do', 'ok kar do', 'order it', 'place it', 'place the order', 'place order', 'ha kar do', 'haan kar do', 'kar do', 'theek hai', 'thik hai', 'sounds good', 'looks good', 'go for it', 'send it', 'bhej do']);

function tokens(text: string): string[] | null {
  const t = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’]/g, "'")
    .trim();
  if (!t || t.length > 60) return null;
  if (t.includes('?')) return null; // "yes?" is a question, not consent.
  const cleaned = t.replace(/[.!,;:~]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  const list = cleaned.split(' ');
  if (list.length > 6) return null;
  return list;
}

export function classifyConsent(text: string): Consent {
  const list = tokens(text);
  if (!list) return 'OTHER';
  const joined = list.join(' ');
  // "ha ha" is laughter, not consent ("ha" alone is Hinglish yes).
  if (list.filter((w) => w === 'ha').length >= 2) return 'OTHER';
  if (YES_PHRASES.has(joined)) return 'YES';
  // "confirm hai" and "order confirmed" ask about the state of the order when
  // typed without "?". "hai" is consent only in "theek hai" / "sahi hai".
  if (list.some((w, i) => w === 'hai' && !['theek', 'thik', 'sahi'].includes(list[i - 1] ?? ''))) return 'OTHER';
  if (list.includes('order') && list.some((w) => w === 'confirmed' || w === 'done') && !list.some((w) => w !== 'confirmed' && w !== 'done' && YES_CORE.has(w))) return 'OTHER';
  const isYes = list.some((w) => YES_CORE.has(w)) && list.every((w) => YES_CORE.has(w) || YES_FILLER.has(w)) && !list.some((w) => NO_CORE.has(w) || w === 'not' || w === 'but');
  // Lone fillers that read as yes only with a core word: "it", "order" alone are not consent.
  if (isYes) {
    // "go" alone needs "ahead" or another yes word; "kar" alone needs "do".
    const cores = list.filter((w) => YES_CORE.has(w));
    const weakOnly = cores.every((w) => w === 'go' || w === 'kar' || w === 'place' || w === 'book' || w === 'bhej' || w === 'bhejo' || w === 'karo');
    if (!weakOnly) return 'YES';
    if (/\b(go ahead|kar do|karo|place (it|the order|order)|book it|bhej do|bhejo)\b/.test(joined)) return 'YES';
    return 'OTHER';
  }
  const isNo = list.some((w) => NO_CORE.has(w)) && list.every((w) => NO_CORE.has(w) || NO_FILLER.has(w));
  return isNo ? 'NO' : 'OTHER';
}
