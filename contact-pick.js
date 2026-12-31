// Contact Picker API helpers for the line form. No imports, so node can test them.
// Limits match LIMITS.contactName / LIMITS.contactNumber in csv.js and validLine in the rules.
export const NAME_MAX = 200;
export const NUMBER_MAX = 100;

// Chrome on Android 80+; iOS Safari only behind a user-enabled flag; no desktop browser.
export function canPickContact() {
  try {
    return typeof navigator !== 'undefined' && typeof window !== 'undefined'
      && 'contacts' in navigator && 'ContactsManager' in window && typeof navigator.contacts.select === 'function';
  } catch (e) { return false; }
}

// Cuts to max UTF-16 units (like maxlength) without leaving half a surrogate pair.
function cut(s, max) {
  let out = s.length > max ? s.slice(0, max) : s;
  if (/[\uD800-\uDBFF]$/.test(out)) out = out.slice(0, -1);
  return out.trim();
}

const clean = (v) => (typeof v === 'string' ? v.trim() : '');
const list = (v) => (Array.isArray(v) ? v : []);

// Result of navigator.contacts.select() -> null (cancelled / nothing picked) or { name, numbers }.
// Numbers are trimmed, truncated, non-empty and de-duplicated by a digits-only key: '+' and all
// other non-digits are ignored, so '+974 5555 1234' and '974-5555-1234' count as the same number
// and the first one's formatting is kept. An entry with no digits is compared by its text.
export function extractContact(result) {
  if (!Array.isArray(result) || !result.length || !result[0] || typeof result[0] !== 'object') return null;
  const contact = result[0];
  const name = cut(list(contact.name).map(clean).find(Boolean) || '', NAME_MAX);
  const seen = new Set();
  const numbers = [];
  for (const raw of list(contact.tel)) {
    const num = cut(clean(raw), NUMBER_MAX);
    if (!num) continue;
    const digits = num.replace(/\D/g, '');
    const key = digits ? 'd:' + digits : 't:' + num.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    numbers.push(num);
  }
  return { name, numbers };
}
