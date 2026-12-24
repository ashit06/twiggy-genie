// classifyConsent (LLD 8.2). Deterministic and strict: YES only when the
// whole message is an affirmation of the preview as it stands. Any question,
// condition, change, quantity, negation, hedge or other object is OTHER and
// goes to the normal turn. When unsure, do not order.
//
// How it works: the message is cut into words (Devanagari words are first
// spelled in Latin letters, elongations like "yesss" are folded), a few
// two-word verbs become one token ("kar do" -> kar_do, "bhej do" -> bhej_do),
// and then EVERY token must be a known consent word or a known filler. A
// single unknown word ("but", "is", "one", "dosa", "kya", "agar", "maybe")
// makes the message OTHER. So new wording can only ever be accepted by adding
// it to these lists on purpose, never by accident.

export type Consent = 'YES' | 'NO' | 'OTHER';

/** Words that are consent on their own. */
const YES_CORE = new Set([
  'yes', 'yeah', 'yea', 'yep', 'yup', 'y', 'ya', 'yah', 'sure', 'ok', 'okay', 'okey', 'k', 'kk', 'confirm', 'confirmed',
  'haan', 'han', 'ha', 'haa', 'haanji', 'hanji', 'ji', 'jee', 'done', 'proceed', 'absolutely', 'definitely', 'theek', 'thik',
  'chalo', 'perfect', 'lgtm', 'affirmative', 'bilkul', 'pakka', 'alright', 'alrighty', 'zaroor', 'jaroor', 'chalega',
  '👍', '👌', '✅',
]);
/**
 * Action words that are consent only with an object or a completing word:
 * "place it", "place my order", "book it", "send it". Alone ("place",
 * "book") they are OTHER. "go" needs "ahead" (go_ahead).
 */
const BARE_VERBS = new Set(['place', 'book', 'send', 'go']);
const OBJECTS = new Set(['it', 'order']);
/** Complete actions on their own: "kar do", "bhej do", "do it", "go ahead", "karo", "bhejo". */
const ACTIONS = new Set([
  'kar_do', 'kardo', 'kar_dijiye', 'kar_dena', 'karo', 'kijiye', 'bhej_do', 'bhejdo', 'bhej_dijiye', 'bhej_dena', 'bhejo',
  'do_it', 'please_do', 'go_ahead',
]);
/** Words that may sit around a consent word without changing its meaning. */
const YES_FILLER = new Set([
  'please', 'pls', 'plz', 'it', 'the', 'order', 'my', 'de', 'dena', 'now', 'abhi', 'hai', 'bhai', 'yaar', 'sir', 'that',
  "that's", 'thats', 'fine', 'great', 'good', 'looks', 'sounds', 'right', 'correct', 'sahi', 'ji', 'this', 'dijiye',
  'kar', 'and', 'thanks', 'thank', 'you', 'boss', 'all', 'set', 'thing', 'then', 'to', '🙏',
]);
// Deliberately NOT fillers: "is" ("is that ok", "is it done" are questions
// typed without "?"), "one", "just", "for", "with", "only" ("ok just one"
// changes the quantity), "do" alone (Hindi for "two": "do kar do" means
// "make it two"), "but", "if", "lekin", "agar", "par", "maybe", "kya", "again",
// "another", any number, any dish word.

const NO_CORE = new Set([
  'no', 'nope', 'nah', 'na', 'nahi', 'nahin', 'nai', 'nhi', 'cancel', "don't", 'dont', 'mat', 'ruko', 'ruk', 'rukiye',
  'wait', 'stop', 'chhodo', 'rehne', 'nevermind', 'never', 'abort', 'hold', 'later', 'baad',
]);
const NO_FILLER = new Set([
  'it', 'now', 'thanks', 'thank', 'you', 'karo', 'kar', 'do', 'please', 'pls', 'not', 'mind', 'skip', 'leave', 'that',
  'this', 'order', 'the', 'bhai', 'abhi', 'on', 'yet', 'dena', 'de', 'chahiye', 'ji', 'sir', 'for', 'one', 'sec', 'second',
  'bilkul', 'mein', 'me', 'yaar', 'dijiye', 'kijiye', 'hai',
]);

/** Exact whole messages that are consent. Checked after tokenising, so punctuation and case do not matter. */
const YES_PHRASES = new Set(['go ahead', 'sounds good', 'looks good', 'go for it', 'send it', 'place it', 'order it']);

/** Common Devanagari consent and refusal words, spelled the way the Latin lists above spell them. */
const DEVANAGARI: Record<string, string> = {
  'हाँ': 'haan', 'हां': 'haan', 'हा': 'ha', 'हाँजी': 'haanji', 'हांजी': 'haanji', 'जी': 'ji', 'ठीक': 'theek', 'है': 'hai',
  'कर': 'kar', 'दो': 'do', 'करो': 'karo', 'कीजिए': 'kijiye', 'कीजिये': 'kijiye', 'दीजिए': 'dijiye', 'दीजिये': 'dijiye',
  'भेज': 'bhej', 'भेजो': 'bhejo', 'बिल्कुल': 'bilkul', 'बिलकुल': 'bilkul', 'पक्का': 'pakka', 'ऑर्डर': 'order', 'आर्डर': 'order',
  'ओके': 'ok', 'सही': 'sahi', 'भाई': 'bhai', 'प्लीज': 'please', 'प्लीज़': 'please', 'अभी': 'abhi', 'चलो': 'chalo',
  'ज़रूर': 'zaroor', 'जरूर': 'zaroor', 'नहीं': 'nahi', 'नही': 'nahi', 'ना': 'na', 'मत': 'mat', 'रुको': 'ruko',
  'कैंसल': 'cancel', 'रहने': 'rehne', 'दे': 'de', 'देना': 'dena', 'कन्फर्म': 'confirm',
};

const fold = (w: string) => w.replace(/(\p{L})\1+/gu, '$1');

/** Map a token to a known word: as typed, then with repeated letters folded ("yesss" -> "yes", "okkk" -> "ok"). */
function known(word: string): string {
  const all = (w: string) => YES_CORE.has(w) || YES_FILLER.has(w) || NO_CORE.has(w) || NO_FILLER.has(w) || BARE_VERBS.has(w) || ACTIONS.has(w);
  if (all(word)) return word;
  const folded = fold(word);
  if (folded !== word && all(folded)) return folded;
  // "haaan" folds to "han"; "yeees" to "yes".
  return word;
}

function tokens(text: string): string[] | null {
  const t = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/\p{Emoji_Modifier}/gu, '') // emoji skin tones
    .replace(/\uFE0F/g, '') // emoji variation selector
    .replace(/(\p{Extended_Pictographic})/gu, ' $1 ')
    .trim();
  if (!t || t.length > 60) return null;
  if (/[?¿？]/.test(t)) return null; // "yes?" is a question, not consent.
  const cleaned = t.replace(/[.!,;:~।॥\-–—()"]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  const raw = cleaned.split(' ');
  if (raw.length > 7) return null;
  return raw.map((w) => known(DEVANAGARI[w] ?? w));
}

/** Join two-word verbs into one token, so "do" never stands for consent on its own. */
function compound(list: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const w = list[i]!;
    const next = list[i + 1];
    if ((w === 'kar' || w === 'bhej') && next && ['do', 'dijiye', 'dena'].includes(next)) {
      out.push(`${w}_${next}`);
      i++;
    } else if (w === 'do' && next === 'it') {
      out.push('do_it');
      i++;
    } else if (w === 'please' && next === 'do' && i + 2 === list.length) {
      out.push('please_do');
      i++;
    } else if (w === 'go' && next === 'ahead') {
      out.push('go_ahead');
      i++;
    } else out.push(w);
  }
  return out;
}

export function classifyConsent(text: string): Consent {
  const raw = tokens(text);
  if (!raw) return 'OTHER';
  // "ha ha" is laughter, not consent ("ha" alone is Hinglish yes).
  if (raw.filter((w) => w === 'ha').length >= 2) return 'OTHER';
  // The same word four or more times is noise, not a decision.
  const counts = new Map<string, number>();
  for (const w of raw) counts.set(w, (counts.get(w) ?? 0) + 1);
  if ([...counts.values()].some((n) => n >= 4)) return 'OTHER';
  const list = compound(raw);
  const joined = raw.join(' ');
  const hasNo = list.some((w) => NO_CORE.has(w) || w === 'not' || w === 'but');

  if (!hasNo && YES_PHRASES.has(joined)) return 'YES';

  // "confirm hai" and "order confirmed" ask about the state of the order when
  // typed without "?". "hai" is consent only in "theek hai" / "sahi hai".
  if (list.some((w, i) => w === 'hai' && !['theek', 'thik', 'sahi'].includes(list[i - 1] ?? ''))) {
    return list.every((w) => NO_CORE.has(w) || NO_FILLER.has(w)) && list.some((w) => NO_CORE.has(w)) ? 'NO' : 'OTHER';
  }
  // "order confirmed", "order done": a statement about the order, not consent.
  if (list.includes('order') && list.some((w) => w === 'confirmed' || w === 'done') && !list.some((w) => w !== 'confirmed' && w !== 'done' && YES_CORE.has(w))) {
    return 'OTHER';
  }

  const allYesWords = list.every((w) => YES_CORE.has(w) || YES_FILLER.has(w) || ACTIONS.has(w) || BARE_VERBS.has(w));
  if (allYesWords && !hasNo) {
    const strong = list.some((w) => YES_CORE.has(w));
    const action = list.some((w) => ACTIONS.has(w));
    // A bare verb needs an object right after it ("place it", "place my order", "book the order").
    const verbWithObject = list.some((w, i) => {
      if (!BARE_VERBS.has(w) || w === 'go') return false;
      const rest = list.slice(i + 1).filter((x) => x !== 'the' && x !== 'my' && x !== 'this');
      return rest.length > 0 && OBJECTS.has(rest[0]!);
    });
    // "go" without "ahead" is OTHER ("go", "go order"), unless a strong word carries the message ("ok go").
    const bareGoOnly = list.includes('go') && !strong;
    if ((strong || action || verbWithObject) && !bareGoOnly) {
      // Fillers alone around a bare verb with no object ("place now") are not consent.
      const bareWithoutObject = list.some((w) => BARE_VERBS.has(w) && w !== 'go') && !verbWithObject && !strong && !action;
      if (!bareWithoutObject) return 'YES';
    }
    return 'OTHER';
  }

  const isNo = list.some((w) => NO_CORE.has(w) || w === 'not') && list.every((w) => NO_CORE.has(w) || NO_FILLER.has(w));
  return isNo ? 'NO' : 'OTHER';
}
