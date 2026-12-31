import { db, doc, setDoc, collection, writeBatch, serverTimestamp } from './fb.js?v=2';
import { dayKey } from './ui.js?v=2';

export const session = {
  user: null,
  uid: '',
  myEmail: '',
  myName: '',
  photo: '',
  profile: null,
  inbox: [],
  inboxUnsub: null
};

export const PROFILE_DEFAULTS = { notifyMode: 'every', notifyComments: true, notifyAssigned: true };

export const ROLE_LABEL = { owner: 'Owner', cowill: 'Co-will · can edit', viewer: 'View & comment' };
export const ROLE_CHIP = { owner: 'chip-neutral', cowill: 'chip-ip', viewer: 'chip-neutral' };

const sessionListeners = new Set();
export function onSession(fn) { sessionListeners.add(fn); return () => sessionListeners.delete(fn); }
export function emitSession() { sessionListeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } }); }

// Cleanup callbacks for the current screen; the router runs them on navigation.
let leaveFns = [];
export function onLeave(fn) { leaveFns.push(fn); }
export function runLeave() {
  const fns = leaveFns;
  leaveFns = [];
  fns.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
}

export function cleanEmail(e) { return String(e || '').trim().toLowerCase(); }

export function firstName(name, email) {
  const n = String(name || '').trim();
  if (n && !n.includes('@')) return n.split(/\s+/)[0];
  const e = String(email || n || '').trim();
  return e ? e.split('@')[0] : 'Someone';
}

export function plural(n, one, many) { return `${n} ${n === 1 ? one : (many || one + 's')}`; }

/* ---------- writes ---------- */
// Commits ops in order, max `size` writes per batch. Non-owners must use 3 (rules lookup limit).
export async function commitOps(ops, size) {
  for (let i = 0; i < ops.length; i += size) {
    const b = writeBatch(db);
    for (const o of ops.slice(i, i + size)) {
      if (o.t === 'set') b.set(o.ref, o.data);
      else if (o.t === 'update') b.update(o.ref, o.data);
      else b.delete(o.ref);
    }
    await b.commit();
  }
}

// Best-effort in-app notification (single write). Failures are ignored.
export async function notify(to, { willId, willOwnerName, type, text, lineId }) {
  to = cleanEmail(to);
  if (!to || to === session.myEmail) return;
  try {
    await setDoc(doc(collection(db, 'inbox', to, 'items')), {
      willId,
      willOwnerName: willOwnerName || '',
      type,
      text: String(typeof text === 'function' ? text(to) : text || '').slice(0, 300),
      lineId: lineId || '',
      byEmail: session.myEmail,
      byName: session.myName,
      at: serverTimestamp(),
      read: false
    });
  } catch (e) {
    console.warn('notify failed', to, e && e.code);
  }
}

export async function notifyMany(emails, data) {
  const list = [...new Set(emails.map(cleanEmail))].filter((e) => e && e !== session.myEmail);
  await Promise.all(list.map((e) => notify(e, data)));
}

// Best-effort access-log entry (single write).
export async function logAction(w, action, lineId, detail) {
  try {
    await setDoc(doc(collection(db, 'wills', w, 'log')), {
      email: session.myEmail,
      name: session.myName,
      action,
      lineId: lineId || '',
      detail: String(detail || '').slice(0, 300),
      at: serverTimestamp()
    });
  } catch (e) {
    console.warn('log failed', action, e && e.code);
  }
}

/* ---------- inbox helpers ---------- */
export function profile() { return { ...PROFILE_DEFAULTS, ...(session.profile || {}) }; }

export function visibleInbox() {
  const p = profile();
  return session.inbox.filter((i) =>
    !(i.type === 'comment' && p.notifyComments === false) &&
    !(i.type === 'assigned' && p.notifyAssigned === false));
}

export function unreadBadgeCount() {
  const unread = visibleInbox().filter((i) => !i.read);
  if (profile().notifyMode === 'daily') return new Set(unread.map((i) => dayKey(i.at))).size;
  return unread.length;
}

export function unreadForWill(w) {
  return visibleInbox().filter((i) => !i.read && i.willId === w).length;
}
