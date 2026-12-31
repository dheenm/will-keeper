import { db, doc, getDoc, setDoc, collection, writeBatch, serverTimestamp } from './fb.js?v=10';
import { dayKey, toMillis } from './ui.js?v=10';

export const session = {
  user: null,
  uid: '',
  myEmail: '',
  myName: '',
  photo: '',
  isAdmin: false,
  isApproved: null,
  requests: [],
  requestsUnsub: null,
  profile: null,
  inbox: [],
  inboxUnsub: null
};

// Admins (lower-case). Must match isAdmin() in firestore.rules.
export const ADMIN_EMAILS = ['dheenjaabir@gmail.com', 'chatmealways@gmail.com'];

// Shown in the app; must equal the ?v= number in index.html and every import.
export const APP_VERSION = 10;
export const APP_DATE = '31 Dec 2026';

/* ---------- themes ---------- */
// Enabled themes, in picker order. Each id has a [data-theme] block in styles.css (the default is also :root).
export const THEMES = ['navy-brass', 'navy-gold', 'islamic', 'graphite', 'editorial', 'teal'];
export const DEFAULT_THEME = 'navy-brass';
export const THEME_NAMES = {
  'navy-brass': 'Navy & Brass',
  'navy-gold': 'Classic Navy & Gold',
  islamic: 'Islamic Classic',
  graphite: 'Graphite (dark)',
  editorial: 'Editorial',
  teal: 'Original'
};

export function themeId(id) { return THEMES.includes(id) ? id : DEFAULT_THEME; }

// Applies a theme to the page (nothing is stored on the device) and returns the id used.
export function applyTheme(id) {
  const t = themeId(id);
  const root = document.documentElement;
  root.dataset.theme = t;
  const meta = document.querySelector('meta[name="theme-color"]');
  const color = getComputedStyle(root).getPropertyValue('--header-bg').trim();
  if (meta && color) meta.setAttribute('content', color);
  return t;
}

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

/* ---------- approval (invite-only will creation) ---------- */
// Re-reads allowed/{myEmail} (the admin never reads it). Throws if the read fails.
export async function refreshApproval() {
  const uid = session.uid;
  if (!uid) return false;
  if (session.isAdmin) { session.isApproved = true; return true; }
  const s = await getDoc(doc(db, 'allowed', session.myEmail));
  if (session.uid !== uid) return false;
  session.isApproved = s.exists();
  return session.isApproved;
}

/* ---------- access requests ---------- */
// After a rejection the requester may ask again once this much time has passed (mirrors the rules' 24 h).
export const REQUEST_RETRY_MS = 24 * 60 * 60 * 1000;

// State of the signed-in user's own request for the Home card:
// 'none' | 'pending' | 'rejected-wait' (retryAt not reached) | 'rejected-open'.
export function requestState(req, nowMs) {
  if (!req) return { state: 'none', retryAt: 0 };
  if ((req.status || 'pending') !== 'rejected') return { state: 'pending', retryAt: 0 };
  const retryAt = toMillis(req.decidedAt) + REQUEST_RETRY_MS;
  return { state: nowMs > retryAt ? 'rejected-open' : 'rejected-wait', retryAt };
}

export function isPendingRequest(r) { return (r.status || 'pending') === 'pending'; }

/* ---------- writes ---------- */
// Batch sizes, from the rules' limit of 20 document lookups per batched write:
// owner creates/updates cost 1 lookup each, owner deletes none; co-will writes cost up to 3.
export const BATCH = { owner: 15, cowill: 3, deletes: 400 };

// Ops: { t: 'set'|'update'|'delete', ref, data, g }. Ops sharing a group key `g` (one line plus its
// secret/sealed docs) must be contiguous and are never split across batches; a group larger than
// the limit goes alone in its own batch. A batch with any set/update holds at most `size` ops;
// a deletes-only batch at most `deleteSize`.
export function planBatches(ops, size, deleteSize = size) {
  const groups = [];
  const seen = new Set();
  for (const o of ops) {
    const last = groups[groups.length - 1];
    if (o.g != null && last && last.g === o.g) { last.ops.push(o); continue; }
    if (o.g != null) {
      if (seen.has(o.g)) throw new Error(`commitOps: group ${o.g} is not contiguous`);
      seen.add(o.g);
    }
    groups.push({ g: o.g, ops: [o] });
  }
  const batches = [];
  let cur = [];
  let curWrites = false;
  for (const grp of groups) {
    if (grp.ops.length > 500) throw new Error('commitOps: group too large for one batch');
    const gWrites = grp.ops.some((o) => o.t !== 'delete');
    const limit = curWrites || gWrites ? size : deleteSize;
    if (cur.length && cur.length + grp.ops.length > limit) { batches.push(cur); cur = []; curWrites = false; }
    cur = cur.concat(grp.ops);
    curWrites = curWrites || gWrites;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

// Commits ops in order, batch by batch (see planBatches). onProgress(n) gets the number of ops saved so far.
export async function commitOps(ops, size, deleteSize = size, onProgress) {
  let done = 0;
  for (const batch of planBatches(ops, size, deleteSize)) {
    const b = writeBatch(db);
    for (const o of batch) {
      if (o.t === 'set') b.set(o.ref, o.data);
      else if (o.t === 'update') b.update(o.ref, o.data);
      else b.delete(o.ref);
    }
    await b.commit();
    done += batch.length;
    if (onProgress) onProgress(done);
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
