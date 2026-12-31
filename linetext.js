// What the will list shows as a line's heading. No imports, so node can test it.
// title: the Header (may be missing on lines saved before v11); text: the Description.
// Returns { text, fallback }: fallback is true when the first non-empty Description line stands in for a missing Header.
export function lineHeading(title, text) {
  const t = String(title || '').trim();
  if (t) return { text: t, fallback: false };
  const first = String(text || '').split(/\r\n|\r|\n/).map((s) => s.trim()).find(Boolean) || '';
  return { text: first, fallback: true };
}
