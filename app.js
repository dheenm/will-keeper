import {
  auth, db, provider, signInWithPopup, onAuthStateChanged, signOut,
  doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, query, orderBy, limit, onSnapshot, writeBatch, serverTimestamp
} from './fb.js?v=12';
import {
  h, icon, chip, avatar, go, setRouter, toast, toastError, busy, confirmSheet, closeAllSheets,
  fmtTime, fmtDay, fmtDate, dayKey, toMillis, topBar, loadingView, emptyState
} from './ui.js?v=12';
import {
  session, onSession, emitSession, onLeave, runLeave, cleanEmail, firstName, plural, commitOps, BATCH,
  ADMIN_EMAILS, requestState, isPendingRequest, REQUEST_RETRY_MS, APP_VERSION, APP_DATE, THEMES, THEME_NAMES, DEFAULT_THEME, themeId, applyTheme, refreshApproval, PROFILE_DEFAULTS, ROLE_LABEL, ROLE_CHIP, profile, visibleInbox, unreadBadgeCount, unreadForWill
} from './state.js?v=12';
import { getCtx, releaseCtx, clearSecrets, willScreen, lineScreen, editScreen, peopleScreen, logScreen, secretsScreen, imAlive } from './will.js?v=12';

window.__wkReady = true;
applyTheme(DEFAULT_THEME);

const appEl = document.getElementById('app');
let authKnown = false;

/* ---------------- auth ---------------- */
const AUTH_ERRORS = {
  'auth/popup-blocked': 'Your browser blocked the sign-in window. Allow pop-ups for this site, then tap Sign in again.',
  'auth/popup-closed-by-user': 'The sign-in window was closed before finishing. Tap Sign in to try again.',
  'auth/cancelled-popup-request': 'Sign-in was cancelled. Tap Sign in to try again.',
  'auth/user-cancelled': 'Sign-in was cancelled. Tap Sign in to try again.',
  'auth/network-request-failed': "Can't reach Google. Check your internet connection and try again.",
  'auth/too-many-requests': 'Too many attempts. Please wait a minute and try again.',
  'auth/user-disabled': 'This Google account has been disabled.',
  'auth/unauthorized-domain': "This web address isn't allowed to sign in. Please use the official Will Keeper link.",
  'auth/operation-not-supported-in-this-environment': "This browser can't complete Google sign-in. Try Safari, Chrome or Edge.",
  'auth/web-storage-unsupported': 'This browser is blocking the storage sign-in needs. Turn off private browsing or try another browser.',
  'auth/internal-error': "Sign-in didn't work. Please try again."
};

function authError(e) {
  return AUTH_ERRORS[e && e.code] || "Sign-in didn't work. Please try again.";
}

async function ensureUserDoc() {
  const ref = doc(db, 'users', session.uid);
  const s = await getDoc(ref);
  // Sizes match the users/{uid} rule.
  const name = session.myName.slice(0, 200);
  const photo = session.photo.length <= 2048 ? session.photo : '';
  if (!s.exists()) {
    const data = { name, email: session.myEmail, photo, ...PROFILE_DEFAULTS, createdAt: serverTimestamp() };
    await setDoc(ref, data);
    session.profile = data;
  } else {
    session.profile = s.data();
    const upd = {};
    if (session.profile.name !== name) upd.name = name;
    if (session.profile.photo !== photo) upd.photo = photo;
    if (session.profile.email !== session.myEmail) upd.email = session.myEmail;
    if (Object.keys(upd).length) { await updateDoc(ref, upd); Object.assign(session.profile, upd); }
  }
}

async function refreshOwnerName() {
  try {
    const ref = doc(db, 'wills', session.uid);
    const s = await getDoc(ref);
    if (s.exists() && s.data().ownerName !== session.myName && await refreshApproval()) await updateDoc(ref, { ownerName: session.myName });
  } catch (e) { console.warn(e); }
}

function startInbox() {
  stopInbox();
  session.inboxUnsub = onSnapshot(
    query(collection(db, 'inbox', session.myEmail, 'items'), orderBy('at', 'desc'), limit(200)),
    (s) => {
      session.inbox = s.docs.map((d) => ({ id: d.id, ref: d.ref, ...d.data({ serverTimestamps: 'estimate' }) }));
      emitSession();
    },
    (e) => console.warn('inbox', e));
}

function stopInbox() {
  if (session.inboxUnsub) { session.inboxUnsub(); session.inboxUnsub = null; }
  session.inbox = [];
}

// Admins only: live list of pending access requests (drives the Admin badge and the Requests tab).
function startRequests() {
  stopRequests();
  if (!session.isAdmin) return;
  session.requestsUnsub = onSnapshot(
    query(collection(db, 'requests'), orderBy('at', 'desc'), limit(50)),
    (s) => {
      session.requests = s.docs.map((d) => ({ id: d.id, ref: d.ref, ...d.data({ serverTimestamps: 'estimate' }) }));
      emitSession();
    },
    (e) => console.warn('requests', e));
}

function stopRequests() {
  if (session.requestsUnsub) { session.requestsUnsub(); session.requestsUnsub = null; }
  session.requests = [];
}

onAuthStateChanged(auth, async (user) => {
  stopInbox();
  stopRequests();
  releaseCtx();
  clearSecrets();
  if (user && user.email) {
    appEl.replaceChildren(loadingView('Signing in…'));
    session.user = user;
    session.uid = user.uid;
    session.myEmail = cleanEmail(user.email);
    session.myName = (user.displayName || '').trim() || session.myEmail.split('@')[0];
    session.photo = user.photoURL || '';
    session.isAdmin = ADMIN_EMAILS.includes(session.myEmail);
    session.isApproved = session.isAdmin ? true : null;
    try { await ensureUserDoc(); } catch (e) { console.warn(e); session.profile = session.profile || { ...PROFILE_DEFAULTS }; }
    applyTheme(session.profile && session.profile.theme);
    startInbox();
    startRequests();
    refreshOwnerName();
  } else {
    if (user) signOut(auth).catch(() => {});
    Object.assign(session, { user: null, uid: '', myEmail: '', myName: '', photo: '', isAdmin: false, isApproved: null, profile: null });
    applyTheme(DEFAULT_THEME);
  }
  authKnown = true;
  emitSession();
  route();
});

/* ---------------- router ---------------- */
function parseHash() {
  const raw = (location.hash || '#/').replace(/^#/, '') || '/';
  const [path, qs] = raw.split('?');
  return { parts: path.split('/').filter(Boolean).map(decodeURIComponent), q: new URLSearchParams(qs || '') };
}

let lastPath = '';
function route() {
  runLeave();
  closeAllSheets();
  const { parts, q } = parseHash();
  const pathKey = parts.join('/');
  if (pathKey !== lastPath) window.scrollTo(0, 0);
  lastPath = pathKey;
  appEl.replaceChildren();
  if (!authKnown) { appEl.append(loadingView()); return; }
  if (parts[0] === 'privacy') { releaseIfNotWill(parts); renderPrivacy(); return; }
  if (!session.user) { releaseCtx(); renderLogin(); return; }

  if (parts[0] === 'will' && parts[1]) {
    const c = getCtx(parts[1]);
    const sub = parts[2];
    if (sub === 'line' && parts[3]) lineScreen(appEl, c, parts[3]);
    else if (sub === 'edit' && parts[3]) editScreen(appEl, c, parts[3], q.get('tab'));
    else if (sub === 'people') peopleScreen(appEl, c);
    else if (sub === 'log') logScreen(appEl, c);
    else if (sub === 'secrets') secretsScreen(appEl, c);
    else willScreen(appEl, c, q.get('tab'));
    return;
  }
  releaseCtx();
  if (parts[0] === 'notifications') renderNotifications();
  else if (parts[0] === 'profile') renderProfile();
  else if (parts[0] === 'admin' || parts[0] === 'approved') {
    if (!session.isAdmin) { history.replaceState(null, '', '#/'); lastPath = ''; renderHome(); return; }
    if (parts[0] === 'approved') { history.replaceState(null, '', '#/admin?tab=approved'); lastPath = 'admin'; }
    renderAdmin(parts[0] === 'approved' ? 'approved' : q.get('tab'));
  } else renderHome();
}

function releaseIfNotWill(parts) { if (parts[0] !== 'will') releaseCtx(); }

setRouter(route);
window.addEventListener('hashchange', route);

/* ---------------- shared bits ---------------- */
function bellButton() {
  const badge = h('span', { class: 'badge', hidden: true });
  const btn = h('button', { class: 'icon-btn bell', type: 'button', 'aria-label': 'Notifications', onClick: () => go('#/notifications') }, icon('bell'), badge);
  const draw = () => {
    const n = unreadBadgeCount();
    badge.hidden = !n;
    badge.textContent = n > 99 ? '99+' : String(n);
    btn.setAttribute('aria-label', n ? `Notifications, ${n} unread` : 'Notifications');
  };
  draw();
  onLeave(onSession(draw));
  return btn;
}

function adminButton() {
  const badge = h('span', { class: 'badge', hidden: true });
  const btn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Admin', onClick: () => go('#/admin') }, icon('shield'), badge);
  const draw = () => {
    const n = session.requests.filter(isPendingRequest).length;
    const label = `${n}${session.requests.length >= 50 ? '+' : ''}`;
    badge.hidden = !n;
    badge.textContent = label;
    btn.setAttribute('aria-label', n ? `Admin, ${label} pending requests` : 'Admin');
  };
  draw();
  onLeave(onSession(draw));
  return btn;
}

function profileButton() {
  return h('button', { class: 'icon-btn avatar-btn', type: 'button', 'aria-label': 'Profile', onClick: () => go('#/profile') }, avatar(session.photo, session.myName, 34));
}

function versionLine() {
  return h('p', { class: 'muted small center' }, `Version ${APP_VERSION} · ${APP_DATE}`);
}

/* ---------------- login ---------------- */
function renderLogin() {
  const err = h('p', { class: 'field-error center', role: 'alert' });
  const btn = h('button', { class: 'btn btn-google', type: 'button' }, h('span', { class: 'g-mark', 'aria-hidden': 'true' }, 'G'), 'Sign in with Google');
  btn.addEventListener('click', () => {
    err.textContent = '';
    btn.disabled = true;
    // Called synchronously inside the click handler so the popup is not blocked.
    signInWithPopup(auth, provider)
      .catch((e) => { console.warn(e); err.textContent = authError(e); })
      .finally(() => { btn.disabled = false; });
  });
  appEl.append(h('main', { class: 'login' },
    h('div', { class: 'wk-logo wk-logo-login', 'aria-hidden': 'true' }),
    h('h1', {}, 'Will Keeper'),
    h('p', { class: 'tagline' }, 'A quiet place for your last wishes — kept for the people you trust.'),
    btn,
    err,
    h('p', { class: 'muted' }, 'Only people you invite can see your will.'),
    h('p', { class: 'muted' }, 'Creating a will is by invitation.'),
    h('a', { class: 'link', href: '#/privacy' }, 'Privacy policy'),
    h('p', { class: 'muted small login-foot' }, 'Will Keeper is not a legal will.'),
    versionLine()));
}

/* ---------------- home ---------------- */
function renderHome() {
  const first = firstName(session.myName, session.myEmail);
  const mineBox = h('div', { class: 'card hero' }, loadingView());
  const sharedBox = h('div', { class: 'list' }, loadingView());
  appEl.append(
    topBar({
      title: [h('span', { class: 'wk-logo wk-logo-bar', 'aria-hidden': 'true' }), 'Will Keeper'],
      right: [session.isAdmin ? adminButton() : null, bellButton(), profileButton()],
      hero: [h('p', { class: 'eyebrow' }, 'Welcome back'), h('p', { class: 'hero-name' }, first)]
    }),
    h('main', { class: 'page' },
      mineBox,
      h('h2', { class: 'section-title' }, icon('people'), 'Shared with me'),
      sharedBox));

  let alive = true;
  onLeave(() => { alive = false; });

  // The signed-in user's own access request: null = none, 'error' = couldn't read, else the request.
  let myReq = null;
  let inviteSeq = 0;
  const drawInvite = async () => {
    const seq = ++inviteSeq;
    if (session.isApproved === false) {
      try {
        const r = await getDoc(doc(db, 'requests', session.myEmail));
        myReq = r.exists() ? r.data({ serverTimestamps: 'estimate' }) : null;
      } catch (e) { console.warn(e); myReq = 'error'; }
      if (!alive || seq !== inviteSeq) return;
    }
    const again = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Check again');
    again.addEventListener('click', async () => {
      try {
        const ok = await busy(again, 'Checking…', refreshApproval);
        if (!alive) return;
        if (ok) drawMine(null);
        else { await drawInvite(); toast("This account isn't approved yet."); }
      } catch (e) { toastError(e); }
    });
    const unknown = session.isApproved === null;
    const rs = !unknown && myReq !== 'error' ? requestState(myReq, Date.now()) : { state: 'unknown', retryAt: 0 };
    const actions = [];
    if (rs.state === 'none' || rs.state === 'rejected-wait' || rs.state === 'rejected-open') {
      const ask = h('button', { class: 'btn btn-primary', type: 'button', disabled: rs.state === 'rejected-wait' }, 'Request access');
      ask.addEventListener('click', async () => {
        try {
          await busy(ask, 'Sending…', () => setDoc(doc(db, 'requests', session.myEmail), {
            email: session.myEmail, name: session.myName.slice(0, 200), uid: session.uid, at: serverTimestamp(), status: 'pending'
          }));
          if (!alive) return;
          toast('Request sent.');
          drawInvite();
        } catch (e) {
          // A device clock running ahead can make the 24-hour wait look over before the server agrees.
          if (rs.state === 'rejected-open' && String((e && e.code) || '').includes('permission-denied')) {
            toast('Please try again a little later.', 'error');
            if (alive) drawInvite();
          } else toastError(e);
        }
      });
      actions.push(ask);
    }
    actions.push(again);
    if (rs.state === 'pending') {
      const cancel = h('button', { class: 'btn btn-ghost', type: 'button' }, 'Cancel request');
      cancel.addEventListener('click', async () => {
        try {
          await busy(cancel, 'Cancelling…', () => deleteDoc(doc(db, 'requests', session.myEmail)));
          if (!alive) return;
          toast('Request cancelled.');
          drawInvite();
        } catch (e) { toastError(e); }
      });
      actions.push(cancel);
    }
    let body;
    if (unknown) body = [h('p', { class: 'muted' }, 'Check your connection and try again.')];
    else if (rs.state === 'pending') body = [h('p', { class: 'muted' }, `Request sent on ${fmtDate(myReq.at) || 'today'}. You can create your will once an admin approves it.`)];
    else if (rs.state === 'rejected-wait') body = [h('p', { class: 'muted' }, `Your request was not approved. You can ask again after ${fmtTime(rs.retryAt)}.`)];
    else if (rs.state === 'rejected-open') body = [h('p', { class: 'muted' }, 'Your last request was not approved. You can ask again now.')];
    else body = [h('p', { class: 'muted' }, 'Ask the app owner to approve this Google account:'), h('p', { class: 'select-all' }, session.myEmail)];
    mineBox.replaceChildren(
      icon('lock', 'ic-xl hero-ic'),
      h('h2', { class: 'hero-title' }, unknown ? "Couldn't check your invitation" : 'Creating a will is by invitation'),
      ...body,
      ...actions);
  };

  const drawMine = (will) => {
    if (!will && session.isApproved !== true) { drawInvite(); return; }
    inviteSeq++;
    if (will) {
      mineBox.replaceChildren(
        icon('doc', 'ic-xl hero-ic'),
        h('button', { class: 'btn btn-primary btn-big', type: 'button', onClick: () => go(`#/will/${session.uid}`) }, 'Show my will'),
        ...(will.lastEditedByName ? [h('p', { class: 'muted small' }, `Last edited by ${will.lastEditedByName}${will.lastEditedAt ? ' · ' + fmtTime(will.lastEditedAt) : ''}`)] : []));
    } else {
      const create = h('button', { class: 'btn btn-primary btn-big', type: 'button' }, 'Create my will');
      create.addEventListener('click', async () => {
        try {
          await busy(create, 'Creating…', () => setDoc(doc(db, 'wills', session.uid), {
            ownerUid: session.uid,
            ownerEmail: session.myEmail,
            ownerName: session.myName,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            lastEditedByName: session.myName,
            lastEditedByEmail: session.myEmail,
            lastEditedAt: serverTimestamp(),
            unlocked: false,
            unlockedAt: null,
            unlockedBy: []
          }));
          go(`#/will/${session.uid}`);
        } catch (e) { toastError(e); }
      });
      mineBox.replaceChildren(
        icon('doc', 'ic-xl hero-ic'),
        create,
        h('p', { class: 'muted small' }, 'Write down what should happen when you die, then invite the people you trust.'));
    }
  };

  let shared = null;
  const drawShared = () => {
    if (!shared) return;
    if (!shared.length) {
      sharedBox.replaceChildren(emptyState('Nothing shared with you yet.', "When someone invites your Google account to their will, it appears here."));
      return;
    }
    sharedBox.replaceChildren(...shared.map(({ a, will }) => {
      const n = unreadForWill(a.willId);
      const name = firstName((will && will.ownerName) || a.ownerName, (will && will.ownerEmail) || a.ownerEmail);
      const updated = will && (will.updatedAt || will.lastEditedAt);
      return h('button', { class: 'card shared-card', type: 'button', onClick: () => go(`#/will/${a.willId}`) },
        h('div', { class: 'shared-main' },
          h('strong', {}, `${name}'s will`),
          h('div', { class: 'chips' }, chip(ROLE_LABEL[a.role] || ROLE_LABEL.viewer, ROLE_CHIP[a.role] || 'chip-neutral'),
            n ? h('span', { class: 'new-badge' }, `${n} new`) : null),
          updated ? h('span', { class: 'muted small' }, `Updated ${fmtTime(updated)}`) : null),
        icon('back', 'chev'));
    }));
  };
  onLeave(onSession(drawShared));

  const approval = refreshApproval().catch((e) => console.warn(e));
  Promise.all([getDoc(doc(db, 'wills', session.uid)), approval])
    .then(([s]) => { if (alive) drawMine(s.exists() ? s.data({ serverTimestamps: 'estimate' }) : null); })
    .catch((e) => { if (alive) { mineBox.replaceChildren(h('p', { class: 'muted' }, "Couldn't load your will. Check your connection and reload.")); toastError(e); } });

  getDocs(collection(db, 'access', session.myEmail, 'wills'))
    .then(async (s) => {
      const list = await Promise.all(s.docs.map(async (d) => {
        const a = { willId: d.id, ...d.data() };
        try {
          const w = await getDoc(doc(db, 'wills', a.willId));
          return w.exists() ? { a, will: w.data({ serverTimestamps: 'estimate' }) } : null;
        } catch (e) { return null; }
      }));
      if (!alive) return;
      shared = list.filter(Boolean).sort((x, y) => firstName(x.a.ownerName).localeCompare(firstName(y.a.ownerName)));
      drawShared();
    })
    .catch((e) => { if (alive) { sharedBox.replaceChildren(h('p', { class: 'muted' }, "Couldn't load shared wills.")); console.warn(e); } });
}

/* ---------------- notifications ---------------- */
const TYPE_ICON = { change: 'doc', assigned: 'person', comment: 'comment', status: 'check', confirm: 'hourglass', unlocked: 'lock', reset: 'check', invite: 'people', withdrawn: 'hourglass' };

function targetHash(it) {
  if (!it.willId) return '#/';
  return it.lineId ? `#/will/${it.willId}/line/${it.lineId}` : `#/will/${it.willId}`;
}

function openItem(it) {
  if (!it.read) updateDoc(it.ref, { read: true }).catch((e) => console.warn(e));
  go(targetHash(it));
}

function itemRow(it) {
  const attention = it.type === 'confirm' || it.type === 'unlocked';
  const ownerAlive = attention && it.willId === session.uid && session.isApproved === true;
  return h('div', { class: 'notif' + (it.read ? '' : ' unread') + (attention ? ' attention' : ''), role: 'link', tabindex: '0',
    onClick: () => openItem(it),
    onKeydown: (e) => { if (e.key === 'Enter') openItem(it); } },
  h('span', { class: 'notif-ic' }, icon(TYPE_ICON[it.type] || 'bell')),
  h('div', { class: 'notif-main' },
    h('p', {}, it.text || ''),
    h('p', { class: 'muted small' }, `${it.willId === session.uid ? 'My will' : firstName(it.willOwnerName) + "'s will"} · ${fmtTime(it.at)}`),
    ownerAlive ? h('button', { class: 'btn btn-small btn-attn', type: 'button', onClick: (e) => { e.stopPropagation(); imAlive(session.uid); } }, "I'm alive — reset and lock again") : null),
  it.read ? null : h('span', { class: 'dot', 'aria-label': 'Unread' }));
}

function renderNotifications() {
  const box = h('div');
  const markBtn = h('button', { class: 'btn btn-small btn-secondary', type: 'button' }, 'Mark all as read');
  markBtn.addEventListener('click', async () => {
    const unread = session.inbox.filter((i) => !i.read);
    if (!unread.length) { toast('Everything is already read.'); return; }
    try {
      await busy(markBtn, 'Marking…', () => commitOps(unread.map((i) => ({ t: 'update', ref: i.ref, data: { read: true } })), 400));
      toast('All marked as read.');
    } catch (e) { toastError(e); }
  });
  appEl.append(topBar({ back: '#/', title: 'Notifications', right: markBtn }), h('main', { class: 'page' }, box));
  const expanded = new Set();
  const draw = () => {
    const items = visibleInbox();
    const p = profile();
    if (!items.length) { box.replaceChildren(emptyState('No notifications yet.', 'Changes, comments and assignments on wills you can see will show up here.')); return; }
    const attention = items.filter((i) => (i.type === 'confirm' || i.type === 'unlocked') && !i.read);
    if (p.notifyMode !== 'daily') {
      box.replaceChildren(h('div', { class: 'card list-card' }, items.map(itemRow)));
      return;
    }
    const groups = new Map();
    items.forEach((i) => {
      const k = dayKey(i.at);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(i);
    });
    const cards = [];
    if (attention.length) cards.push(h('div', { class: 'card list-card' }, attention.map(itemRow)));
    groups.forEach((list, k) => {
      const unread = list.filter((i) => !i.read).length;
      const open = expanded.has(k);
      cards.push(h('div', { class: 'card day-card' + (unread ? ' unread' : '') },
        h('button', { class: 'day-head', type: 'button', 'aria-expanded': String(open), onClick: () => { if (open) expanded.delete(k); else expanded.add(k); draw(); } },
          h('span', {}, h('strong', {}, fmtDay(list[0].at)), ` · ${plural(list.length, 'update')}`),
          unread ? h('span', { class: 'new-badge' }, `${unread} new`) : null),
        open ? h('div', { class: 'list-card' }, list.map(itemRow)) : null));
    });
    box.replaceChildren(...cards);
  };
  draw();
  onLeave(onSession(draw));
}

/* ---------------- profile ---------------- */
function renderProfile() {
  const p = profile();
  const save = async (upd) => {
    try {
      await updateDoc(doc(db, 'users', session.uid), upd);
      session.profile = { ...(session.profile || {}), ...upd };
      emitSession();
      toast('Saved.');
      return true;
    } catch (e) { toastError(e); return false; }
  };
  const themeInputs = new Map();
  const themeRadio = (id) => {
    const r = h('input', { type: 'radio', name: 'theme', value: id, checked: themeId(p.theme) === id });
    themeInputs.set(id, r);
    r.addEventListener('change', async () => {
      if (!r.checked) return;
      const prev = themeId(profile().theme);
      applyTheme(id);
      if (!(await save({ theme: id }))) {
        applyTheme(prev);
        const back = themeInputs.get(prev);
        if (back) back.checked = true;
      }
    });
    return h('label', { class: 'check theme-opt' }, r,
      h('span', { class: 'swatch', 'data-theme': id, 'aria-hidden': 'true' }, h('span'), h('span'), h('span')),
      h('span', {}, THEME_NAMES[id] || id));
  };
  const radio = (val, label) => {
    const r = h('input', { type: 'radio', name: 'notify-mode', value: val, checked: p.notifyMode === val });
    r.addEventListener('change', () => { if (r.checked) save({ notifyMode: val }); });
    return h('label', { class: 'check' }, r, h('span', {}, label));
  };
  const toggle = (key, label) => {
    const cb = h('input', { type: 'checkbox', class: 'switch', checked: p[key] !== false });
    cb.addEventListener('change', () => save({ [key]: cb.checked }));
    return h('label', { class: 'check switch-row' }, h('span', {}, label), cb);
  };
  const cowillBox = h('p', { class: 'muted' }, 'Loading…');
  const dangerBox = h('div');

  appEl.append(
    topBar({ back: '#/', title: 'Profile' }),
    h('main', { class: 'page' },
      h('div', { class: 'card profile-head' }, avatar(session.photo, session.myName, 56),
        h('div', {}, h('strong', {}, session.myName), h('p', { class: 'muted small' }, session.myEmail))),
      h('div', { class: 'card stack' },
        h('h2', { class: 'card-title' }, icon('gear'), 'Notifications in the app'),
        radio('every', 'Every change'),
        radio('daily', 'One daily summary'),
        toggle('notifyComments', 'Comments on my will'),
        toggle('notifyAssigned', 'Lines assigned to me')),
      h('div', { class: 'card stack', role: 'radiogroup', 'aria-label': 'Appearance' },
        h('h2', { class: 'card-title' }, icon('gear'), 'Appearance'),
        THEMES.map(themeRadio)),
      h('div', { class: 'card stack' },
        h('h2', { class: 'card-title' }, icon('people'), 'Co-will'),
        cowillBox,
        h('p', { class: 'muted small' }, 'Confirmations needed to unlock: 3')),
      h('div', { class: 'card stack' },
        h('button', { class: 'btn btn-secondary', type: 'button', onClick: () => go('#/privacy') }, 'Privacy policy'),
        h('button', { class: 'btn btn-ghost', type: 'button', onClick: async () => {
          try { await signOut(auth); go('#/'); } catch (e) { toastError(e); }
        } }, 'Sign out')),
      dangerBox,
      versionLine()));

  let alive = true;
  onLeave(() => { alive = false; });
  getDoc(doc(db, 'wills', session.uid)).then(async (s) => {
    if (!alive) return;
    if (!s.exists()) {
      cowillBox.replaceChildren('None yet — create your will first.');
      dangerBox.replaceChildren();
      return;
    }
    const ps = await getDocs(collection(db, 'wills', session.uid, 'people'));
    if (!alive) return;
    const cowills = ps.docs.map((d) => d.data()).filter((x) => x.role === 'cowill');
    cowillBox.replaceChildren(
      cowills.length ? cowills.map((x) => x.name || x.email).join(', ') : 'None yet',
      ' · ',
      h('a', { class: 'link', href: `#/will/${session.uid}/people` }, 'People'));
    const del = h('button', { class: 'btn btn-danger', type: 'button' }, 'Delete my will');
    del.addEventListener('click', async () => {
      const ok = await confirmSheet({
        title: 'Delete my will?',
        text: 'This permanently deletes your will: every line, hidden part, comment, password and secret, person with access, confirmation and the access log. People you invited lose access. This cannot be undone.',
        ok: 'Delete forever', danger: true, typeWord: 'DELETE'
      });
      if (!ok) return;
      try {
        await busy(del, 'Deleting…', deleteMyWill);
        toast('Your will was deleted.');
        go('#/');
      } catch (e) { toastError(e); }
    });
    dangerBox.replaceChildren(h('div', { class: 'card danger-zone stack' },
      h('h2', { class: 'card-title' }, 'Danger zone'),
      h('p', { class: 'muted small' }, 'Deleting your will removes everything stored for it. Your sign-in and notifications stay.'),
      del));
  }).catch((e) => { cowillBox.replaceChildren('Unavailable'); console.warn(e); });
}

async function deleteMyWill() {
  const w = session.uid;
  releaseCtx();
  const ops = [];
  const lines = await getDocs(collection(db, 'wills', w, 'lines'));
  for (const l of lines.docs) {
    // Comments first; a line and its hidden parts always go in the same batch.
    for (const sub of ['comments', 'secret', 'sealed']) {
      const s = await getDocs(collection(db, 'wills', w, 'lines', l.id, sub));
      s.forEach((d) => ops.push({ t: 'delete', g: sub === 'comments' ? null : l.id, ref: d.ref }));
    }
    ops.push({ t: 'delete', g: l.id, ref: l.ref });
  }
  const people = await getDocs(collection(db, 'wills', w, 'people'));
  people.forEach((d) => {
    ops.push({ t: 'delete', ref: doc(db, 'access', d.id, 'wills', w) });
    ops.push({ t: 'delete', ref: d.ref });
  });
  for (const sub of ['confirmations', 'log', 'secrets']) {
    const s = await getDocs(collection(db, 'wills', w, sub));
    s.forEach((d) => ops.push({ t: 'delete', ref: d.ref }));
  }
  ops.push({ t: 'delete', ref: doc(db, 'wills', w) });
  await commitOps(ops, BATCH.deletes);
}

/* ---------------- admin area (admins only) ---------------- */
const ADMIN_TABS = [['requests', 'Requests'], ['approved', 'Approved'], ['accounts', 'All accounts']];
const REMOVE_TEXT = 'They will no longer be able to create a will or change their own will. They can still view or delete a will they already have, and wills they are invited to are not affected.';

// Approves an email and clears any pending request for it, in one batch.
async function approveEmail(em) {
  const b = writeBatch(db);
  b.set(doc(db, 'allowed', em), { email: em, addedAt: serverTimestamp(), addedBy: session.myEmail });
  b.delete(doc(db, 'requests', em));
  await b.commit();
}

function renderAdmin(tabParam) {
  let tab = ADMIN_TABS.some(([k]) => k === tabParam) ? tabParam : 'requests';
  let allowed = null;
  let accounts = null;
  let alive = true;
  onLeave(() => { alive = false; });

  const tabsBox = h('div', { class: 'filters', role: 'group', 'aria-label': 'Admin sections' });
  const content = h('div', { class: 'stack' });
  appEl.append(topBar({ back: '#/', title: 'Admin' }), h('main', { class: 'page' }, tabsBox, content));

  // Approved: the form is built once so typing survives live redraws.
  const email = h('input', { class: 'input', type: 'email', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'name@gmail.com', inputmode: 'email' });
  const err = h('p', { class: 'field-error', role: 'alert' });
  const addBtn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Approve');
  const form = h('form', { class: 'card stack' },
    h('h2', { class: 'card-title' }, 'Approve someone'),
    h('label', { class: 'field' }, h('span', { class: 'label' }, 'Google email'), email),
    err,
    addBtn,
    h('p', { class: 'muted small' }, 'People on this list can create their own will. Anyone invited to a will can still view it without being on this list. Use the exact Google email address.'));
  const approvedList = h('div');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    const em = cleanEmail(email.value);
    if (em.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) { err.textContent = 'Enter a valid email address.'; return; }
    if (ADMIN_EMAILS.includes(em)) { err.textContent = 'Admins are always approved.'; return; }
    if (Array.isArray(allowed) && allowed.some((x) => x.id === em)) { err.textContent = 'This email is already approved.'; return; }
    try {
      let dup = false;
      await busy(addBtn, 'Approving…', async () => {
        if ((await getDoc(doc(db, 'allowed', em))).exists()) { dup = true; return; }
        await approveEmail(em);
      });
      if (dup) { err.textContent = 'This email is already approved.'; return; }
      email.value = '';
      toast(`Approved ${em}.`);
    } catch (ex) { toastError(ex); }
  });

  const approveBtn = (em, label, cls) => {
    const b = h('button', { class: `btn btn-small ${cls}`, type: 'button' }, label);
    b.addEventListener('click', async () => {
      try { await busy(b, 'Approving…', () => approveEmail(em)); toast(`Approved ${em}.`); } catch (ex) { toastError(ex); }
    });
    return b;
  };
  const removeBtn = (em, label) => {
    const b = h('button', { class: 'btn btn-small btn-danger-ghost', type: 'button' }, label);
    b.addEventListener('click', async () => {
      const ok = await confirmSheet({ title: `Remove ${em}?`, text: REMOVE_TEXT, ok: 'Remove', danger: true });
      if (!ok) return;
      try { await busy(b, 'Removing…', () => deleteDoc(doc(db, 'allowed', em))); toast('Removed.'); } catch (ex) { toastError(ex); }
    });
    return b;
  };
  const rejectBtn = (em, name) => {
    const b = h('button', { class: 'btn btn-small btn-danger-ghost', type: 'button' }, 'Reject');
    b.addEventListener('click', async () => {
      const ok = await confirmSheet({ title: `Reject ${name || em}?`, text: 'They can ask again after 24 hours.', ok: 'Reject', danger: true });
      if (!ok) return;
      try {
        await busy(b, 'Rejecting…', () => updateDoc(doc(db, 'requests', em), { status: 'rejected', decidedAt: serverTimestamp(), decidedBy: session.myEmail }));
        toast('Request rejected.');
      } catch (ex) { toastError(ex); }
    });
    return b;
  };
  const personRow = (names, actions) => h('div', { class: 'card person' },
    h('div', { class: 'person-head' }, h('div', { class: 'person-names' }, names), actions ? h('div', { class: 'person-actions' }, actions) : null));

  const requestRow = (r) => {
    const em = r.email || r.id;
    return personRow([
      h('strong', {}, r.name || em),
      h('span', { class: 'muted small' }, em),
      h('span', { class: 'muted small' }, `Requested ${fmtTime(r.at)}`)
    ], [approveBtn(em, 'Approve', 'btn-primary'), rejectBtn(em, r.name)]);
  };

  const approvedRow = (x) => personRow([
    h('strong', {}, x.email || x.id),
    h('span', { class: 'muted small' }, x.addedBy ? `Approved by ${x.addedBy} · ${fmtDate(x.addedAt)}` : `Approved ${fmtDate(x.addedAt)}`)
  ], [removeBtn(x.email || x.id, 'Remove')]);

  const accountRow = (u) => {
    const em = cleanEmail(u.email);
    const isAdm = ADMIN_EMAILS.includes(em);
    const isOk = allowed.some((x) => x.id === em);
    const req = session.requests.find((r) => r.id === em);
    const rejected = req && !isPendingRequest(req);
    const status = isAdm ? 'Admin' : isOk ? 'Approved' : req ? (rejected ? 'Rejected' : 'Requested') : 'Not approved';
    let actions = null;
    if (em && !isAdm) {
      if (isOk) actions = [removeBtn(em, 'Remove approval')];
      else if (req && isPendingRequest(req)) actions = [approveBtn(em, 'Approve', 'btn-secondary'), rejectBtn(em, req.name || u.name)];
      else actions = [approveBtn(em, 'Approve', 'btn-secondary')];
    }
    return personRow([
      h('strong', {}, u.name || em || 'Unknown'),
      em ? h('span', { class: 'muted small' }, em) : null,
      h('span', { class: 'muted small' }, u.createdAt ? `Joined ${fmtDate(u.createdAt)}` : 'Joined date unknown'),
      h('div', { class: 'chips' }, chip(status, 'chip-neutral')),
      status === 'Rejected' ? h('span', { class: 'muted small' }, `Can ask again after ${fmtTime(toMillis(req.decidedAt) + REQUEST_RETRY_MS)}`) : null
    ], actions);
  };

  const loadAccounts = () => {
    accounts = 'loading';
    getDocs(query(collection(db, 'users'), orderBy('createdAt', 'desc'), limit(200)))
      .then((s) => { accounts = s.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) })); if (alive) draw(); })
      .catch((e) => { accounts = 'error'; if (alive) { draw(); toastError(e); } });
  };

  const draw = () => {
    if (!alive) return;
    const pendingReqs = session.requests.filter(isPendingRequest);
    const n = pendingReqs.length;
    tabsBox.replaceChildren(...ADMIN_TABS.map(([k, label]) => h('button', {
      class: 'filter-chip' + (tab === k ? ' active' : ''), type: 'button', 'aria-pressed': String(tab === k),
      onClick: () => { tab = k; history.replaceState(null, '', `#/admin?tab=${k}`); draw(); }
    }, `${label} `, k === 'requests' && n ? h('span', { class: 'count' }, `${n}${session.requests.length >= 50 ? '+' : ''}`) : null)));
    if (tab === 'requests') {
      content.replaceChildren(n
        ? h('div', { class: 'list' }, pendingReqs.map(requestRow))
        : emptyState('No pending requests.'));
    } else if (tab === 'approved') {
      const list = allowed === null ? loadingView()
        : allowed === 'error' ? h('p', { class: 'muted' }, "Couldn't load the list.")
        : allowed.length ? h('div', { class: 'list' }, allowed.map(approvedRow))
          : emptyState('No one is approved yet.', 'Admins are always approved.');
      approvedList.replaceChildren(list);
      // Only re-attach the form when switching to this tab, so a focused input (and the phone keyboard) survives live updates.
      if (!form.isConnected) content.replaceChildren(form, h('h2', { class: 'section-title' }, icon('people'), 'Approved'), approvedList);
    } else {
      if (accounts === null) loadAccounts();
      if (accounts === 'error' || allowed === 'error') content.replaceChildren(h('p', { class: 'muted' }, "Couldn't load the accounts."));
      else if (accounts === 'loading' || allowed === null) content.replaceChildren(loadingView());
      else if (!accounts.length) content.replaceChildren(emptyState('No accounts yet.'));
      else {
        content.replaceChildren(h('div', { class: 'list' }, accounts.map(accountRow)),
          h('p', { class: 'muted small center' }, 'Showing the newest 200 accounts.'));
      }
    }
  };

  onLeave(onSession(draw));
  onLeave(onSnapshot(query(collection(db, 'allowed'), orderBy('addedAt', 'desc')), (s) => {
    allowed = s.docs.map((d) => ({ id: d.id, ref: d.ref, ...d.data({ serverTimestamps: 'estimate' }) }));
    draw();
  }, (e) => { allowed = 'error'; toastError(e); draw(); }));
  draw();
}

/* ---------------- privacy ---------------- */
function renderPrivacy() {
  const sec = (title, ...paras) => h('section', { class: 'policy-sec' }, h('h2', {}, title), paras.map((t) => h('p', {}, t)));
  appEl.append(
    topBar({ back: session.user ? '#/profile' : '#/', title: 'Privacy policy' }),
    h('main', { class: 'page policy' },
      h('div', { class: 'card' },
        h('p', { class: 'muted small' }, 'Plain-language summary. Last updated: 31 December 2026.'),
        sec('What Will Keeper is',
          'Will Keeper is a small personal app for writing down what should happen when you die and sharing it with people you trust. It is not a legal will and does not replace one made with a lawyer or notary.',
          'Creating a will is by invitation.'),
        sec('What is stored',
          'From your Google account: your name, email address and profile photo.',
          'If the app owner approves you to create a will: your email address and when you were approved.',
          'If you ask for access, your name, email address and the time you asked are kept. The request is removed when you cancel it or an admin approves it; if an admin rejects it, it is kept with the date of the rejection so you can ask again after 24 hours.',
          'What you and the people you invite write: will lines (instructions, settlements, suggestions), contacts, assignments and statuses, comments, passing confirmations, an access log (who opened the will, revealed hidden parts, commented or changed things, and when), in-app notifications, and passwords and secrets you save (only you can see them until your will unlocks).',
          'For lines hidden with a password, the hidden part is encrypted in your browser before it is saved. The password itself is never stored or sent anywhere. A readable copy is kept for the owner and co-wills, and for everyone with access once the will is unlocked.'),
        sec('Where it is stored',
          "In Google Firebase (Cloud Firestore), in Google's Doha, Qatar data centre (me-central1). Google encrypts the data at rest."),
        sec('Who can see it',
          "Only the owner of a will and the people the owner invites by Google email. Invited friends can read and comment; co-wills can also edit. Parts of lines can be hidden from some people. When three people the owner trusts confirm the owner's passing, everything hidden becomes visible to everyone with access; the owner can undo this with \"I'm alive\". The access log is visible only to the owner. These rules are enforced by the database, not just by the app.",
          "The app's administrators can see the name and email address of everyone who has signed in, their approval status and their access requests, but never anyone's will."),
        sec('On your device',
          'Your Google sign-in session is kept in the browser so you stay signed in. Will data is not saved on your device: it is loaded from the server when you open the app and kept only in memory. Passwords you type to open hidden lines are kept in memory only until you close or reload the app.'),
        sec('No ads, no tracking',
          'There are no ads, no analytics or tracking, and your data is never sold or shared with anyone else. No emails or push messages are sent.'),
        sec('Deleting your data',
          'Go to Profile → Delete my will. This deletes your will and everything in it, including the people you invited, comments and the access log. Comments you wrote on other people\'s wills can be deleted from those lines.'),
        sec('Contact',
          'Questions? Use the support email shown on the Google sign-in screen for Will Keeper.'))));
}

route();
