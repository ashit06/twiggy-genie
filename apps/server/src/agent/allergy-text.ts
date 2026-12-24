import { findAllergenMentions } from '@twiggy/domain';

// Allergens stated in a chat message, read with the same word table the
// guardrails use (domain allergen-terms.ts), so "pista", "jhinga" or "akhrot"
// exclude the same things in chat as in a profile. The model reads the message
// too, but an allergy must never depend on the model being right or available.
//
// A mention counts only as part of a run of allergens next to words that say
// "avoid this": "allergic to peanuts, dairy and eggs", "doodh aur moongfali se
// allergy hai", "akhrot nahi". So "allergic to peanuts, get me paneer tikka"
// does not exclude paneer.

const JOIN = new Set(['and', 'or', 'aur', 'ya', 'और', 'या', 'nor', 'no', 'any', 'all']);
const WORD = /[\p{L}\p{M}\p{N}'_]+|[,&/+]|[.;:!?\n]/gu;
const isWord = (t: string | undefined) => t !== undefined && /[\p{L}\p{N}]/u.test(t);
const LIST_SIGN = new Set([',', '&', '/', '+']);

const BEFORE =
  /(?:^| )(?:allerg(?:ic|y|ies)|intoleran(?:t|ce)|sensitive|no|without|avoid|exclude|bina|(?:can't|cant|cannot|can not|don't|dont|do not|never|shouldn't|must not) (?:have|eat|take|consume|tolerate))(?: (?:to|of|from|with|is|are|hai|any|all|:))*$/;
const AFTER =
  /^(?:(?:se|say|sey|from|ki|ka|ke|से|की|का|के|bhi|bilkul|बिल्कुल|wala|wali|wale|cheez|cheeze|cheezein|products?|items?) )*(?:allerg\w*|intoleran\w*|free|nahi|nahin|nai|mat|bina|एलर्जी|अलर्जी|ऐलर्जी|नहीं|नही|मत|बिना)(?: |$)/;

export function statedAllergens(text: string): string[] {
  const tokens = text.slice(0, 2000).normalize('NFKC').toLowerCase().replace(/[’‘`]/g, "'").match(WORD) ?? [];
  // Mentions as token spans. Up to three words, longest first ("dry fruits").
  const spans: { from: number; to: number; term: string }[] = [];
  for (let i = 0; i < tokens.length; i++) {
    for (let n = 3; n >= 1; n--) {
      const part = tokens.slice(i, i + n);
      if (part.length < n || !part.every(isWord)) continue;
      const phrase = part.join(' ');
      const hit = findAllergenMentions(phrase)[0];
      if (!hit || hit.term.split(' ').length !== n) continue;
      spans.push({ from: i, to: i + n, term: hit.term });
      i += n - 1;
      break;
    }
  }
  const found = new Set<string>();
  for (let s = 0; s < spans.length; ) {
    // Grow the run while only list words stand between the mentions.
    let e = s;
    while (e + 1 < spans.length) {
      const between = tokens.slice(spans[e]!.to, spans[e + 1]!.from);
      if (!between.length || !between.every((w) => JOIN.has(w) || LIST_SIGN.has(w))) break;
      // "allergic to peanuts, paneer tikka please": after a comma alone, the
      // next word belongs to the list only when the list goes on or ends there.
      const next = tokens[spans[e + 1]!.to];
      const after = tokens.slice(spans[e + 1]!.to).join(' ');
      if (between.every((w) => LIST_SIGN.has(w)) && isWord(next) && !JOIN.has(next!) && !AFTER.test(after)) break;
      e++;
    }
    const before = tokens.slice(0, spans[s]!.from).join(' ');
    const after = tokens.slice(spans[e]!.to).join(' ');
    if (BEFORE.test(before) || AFTER.test(after)) for (let k = s; k <= e; k++) found.add(spans[k]!.term);
    s = e + 1;
  }
  return [...found];
}
