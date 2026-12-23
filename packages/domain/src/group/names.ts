// B4 display names. Members see each other by a short name, never an email.

const MAX_NAME = 24;

function titleCase(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

/**
 * A first name from an email's local part: "priya.sharma+food@x.in" -> "Priya".
 * Only the leading run of letters is used, so the rest of the address (and the
 * domain) never shows. Falls back to "Guest".
 */
export function displayNameFromEmail(email: string | null | undefined): string {
  const local = (email ?? '').split('@')[0] ?? '';
  const word = /[\p{L}]{2,}/u.exec(local)?.[0];
  return word ? titleCase(word.slice(0, 16)) : 'Guest';
}

/**
 * A name the user typed: control characters, angle brackets and anything that
 * looks like an email are removed, spaces collapsed, length capped. Null when
 * nothing usable is left.
 */
export function cleanDisplayName(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  let name = raw.replace(/[\u0000-\u001f\u007f<>]/g, ' ');
  name = name.replace(/\S+@\S*/g, ' ').replace(/\s+/g, ' ').trim();
  name = [...name].slice(0, MAX_NAME).join('').trim();
  return name.length > 0 ? name : null;
}

/** `name`, or `name 2`, `name 3`, ... so every live member reads differently. */
export function uniqueName(name: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((t) => t.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  for (let i = 2; ; i++) {
    const candidate = `${name} ${i}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}
