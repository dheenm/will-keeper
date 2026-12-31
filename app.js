import {
  auth, db, provider, signInWithPopup, onAuthStateChanged, signOut,
  doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, query, orderBy, limit, onSnapshot, serverTimestamp
} from './fb.js?v=6';
import {
  h, icon, chip, avatar, go, setRouter, toast, toastError, busy, confirmSheet, closeAllSheets,
  fmtTime, fmtDay, dayKey, topBar, loadingView, emptyState
} from './ui.js?v=6';
import {
  session, onSession, emitSession, onLeave, runLeave, cleanEmail, firstName, plural, commitOps, BATCH,
  ADMIN_UID, APP_VERSION, APP_DATE, THEMES, THEME_NAMES, DEFAULT_THEME, themeId, applyTheme, refreshApproval, PROFILE_DEFAULTS, ROLE_LABEL, ROLE_CHIP, profile, visibleInbox, unreadBadgeCount, unreadForWill
} from './state.js?v=6';
import { getCtx, releaseCtx, clearSecrets, willScreen, lineScreen, editScreen, peopleScreen, logScreen, imAlive } from './will.js?v=6';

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

onAuthStateChanged(auth, async (user) => {
  stopInbox();
  releaseCtx();
  clearSecrets();
  if (user && user.email) {
    appEl.replaceChildren(loadingView('Signing in…'));
    session.user = user;
    session.uid = user.uid;
    session.myEmail = cleanEmail(user.email);
    session.myName = (user.displayName || '').trim() || session.myEmail.split('@')[0];
    session.photo = user.photoURL || '';
    session.isAdmin = user.uid === ADMIN_UID;
    session.isApproved = session.isAdmin ? true : null;
    try { await ensureUserDoc(); } catch (e) { console.warn(e); session.profile = session.profile || { ...PROFILE_DEFAULTS }; }
    applyTheme(session.profile && session.profile.theme);
    startInbox();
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
    else willScreen(appEl, c, q.get('tab'));
    return;
  }
  releaseCtx();
  if (parts[0] === 'notifications') renderNotifications();
  else if (parts[0] === 'profile') renderProfile();
  else if (parts[0] === 'approved') {
    if (session.isAdmin) renderApproved();
    else { history.replaceState(null, '', '#/'); lastPath = ''; renderHome(); }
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
      right: [bellButton(), profileButton()],
      hero: [h('p', { class: 'eyebrow' }, 'Welcome back'), h('p', { class: 'hero-name' }, first)]
    }),
    h('main', { class: 'page' },
      mineBox,
      h('h2', { class: 'section-title' }, icon('people'), 'Shared with me'),
      sharedBox));

  let alive = true;
  onLeave(() => { alive = false; });

  const drawInvite = () => {
    const again = h('button', { class: 'btn btn-secondary', type: 'button' }, 'Check again');
    again.addEventListener('click', async () => {
      try {
        const ok = await busy(again, 'Checking…', refreshApproval);
        if (!alive) return;
        if (ok) drawMine(null);
        else { drawInvite(); toast("This account isn't approved yet."); }
      } catch (e) { toastError(e); }
    });
    const unknown = session.isApproved === null;
    mineBox.replaceChildren(
      icon('lock', 'ic-xl hero-ic'),
      h('h2', { class: 'hero-title' }, unknown ? "Couldn't check your invitation" : 'Creating a will is by invitation'),
      ...(unknown
        ? [h('p', { class: 'muted' }, 'Check your connection and try again.')]
        : [h('p', { class: 'muted' }, 'Ask the app owner to approve this Google account:'), h('p', { class: 'select-all' }, session.myEmail)]),
      again);
  };

  const drawMine = (will) => {
    if (!will && session.isApproved !== true) { drawInvite(); return; }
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
      session.isAdmin ? h('div', { class: 'card stack' },
        h('button', { class: 'btn btn-secondary', type: 'button', onClick: () => go('#/approved') }, 'Who can create a will')) : null,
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
        text: 'This permanently deletes your will: every line, hidden part, comment, person with access, confirmation and the access log. People you invited lose access. This cannot be undone.',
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
  for (const sub of ['confirmations', 'log']) {
    const s = await getDocs(collection(db, 'wills', w, sub));
    s.forEach((d) => ops.push({ t: 'delete', ref: d.ref }));
  }
  ops.push({ t: 'delete', ref: doc(db, 'wills', w) });
  await commitOps(ops, BATCH.deletes);
}

/* ---------------- who can create a will (admin) ---------------- */
function renderApproved() {
  const email = h('input', { class: 'input', type: 'email', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'name@gmail.com', inputmode: 'email' });
  const err = h('p', { class: 'field-error', role: 'alert' });
  const btn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Approve');
  const form = h('form', { class: 'card stack' },
    h('h2', { class: 'card-title' }, 'Approve someone'),
    h('label', { class: 'field' }, h('span', { class: 'label' }, 'Google email'), email),
    err,
    btn,
    h('p', { class: 'muted small' }, 'People on this list can create their own will. Anyone invited to a will can still view it without being on this list. Use the exact Google email address.'));
  const listBox = h('div', {}, loadingView());
  appEl.append(
    topBar({ back: '#/profile', title: 'Who can create a will' }),
    h('main', { class: 'page' }, form, h('h2', { class: 'section-title' }, icon('people'), 'Approved'), listBox));

  let items = null;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    const em = cleanEmail(email.value);
    if (em.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) { err.textContent = 'Enter a valid email address.'; return; }
    if (em === session.myEmail) { err.textContent = "That's your own email. You are always approved."; return; }
    if (items && items.some((x) => x.id === em)) { err.textContent = 'This email is already approved.'; return; }
    try {
      let dup = false;
      await busy(btn, 'Approving…', async () => {
        const ref = doc(db, 'allowed', em);
        if ((await getDoc(ref)).exists()) { dup = true; return; }
        await setDoc(ref, { email: em, addedAt: serverTimestamp() });
      });
      if (dup) { err.textContent = 'This email is already approved.'; return; }
      email.value = '';
      toast(`Approved ${em}.`);
    } catch (ex) { toastError(ex); }
  });

  const row = (x) => {
    const rm = h('button', { class: 'btn btn-small btn-danger-ghost', type: 'button' }, 'Remove');
    rm.addEventListener('click', async () => {
      const ok = await confirmSheet({
        title: `Remove ${x.email}?`,
        text: 'They will no longer be able to create a will or change their own will. They can still view or delete a will they already have, and wills they are invited to are not affected.',
        ok: 'Remove', danger: true
      });
      if (!ok) return;
      try { await busy(rm, 'Removing…', () => deleteDoc(x.ref)); toast('Removed.'); } catch (ex) { toastError(ex); }
    });
    return h('div', { class: 'card person' },
      h('div', { class: 'person-head' },
        h('div', { class: 'person-names' },
          h('strong', {}, x.email),
          x.addedAt ? h('span', { class: 'muted small' }, `Approved ${fmtTime(x.addedAt)}`) : null),
        rm));
  };
  const draw = () => {
    if (!items.length) { listBox.replaceChildren(emptyState('No one is approved yet.', 'You can always create a will yourself.')); return; }
    listBox.replaceChildren(h('div', { class: 'list' }, items.map(row)));
  };
  onLeave(onSnapshot(query(collection(db, 'allowed'), orderBy('addedAt', 'desc')), (s) => {
    items = s.docs.map((d) => ({ id: d.id, ref: d.ref, ...d.data({ serverTimestamps: 'estimate' }) }));
    draw();
  }, (e) => { listBox.replaceChildren(h('p', { class: 'muted' }, "Couldn't load the list.")); toastError(e); }));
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
          'What you and the people you invite write: will lines (instructions, settlements, suggestions), contacts, assignments and statuses, comments, passing confirmations, an access log (who opened the will, revealed hidden parts, commented or changed things, and when), and in-app notifications.',
          'For lines hidden with a password, the hidden part is encrypted in your browser before it is saved. The password itself is never stored or sent anywhere. A readable copy is kept for the owner and co-wills, and for everyone with access once the will is unlocked.'),
        sec('Where it is stored',
          "In Google Firebase (Cloud Firestore), in Google's Doha, Qatar data centre (me-central1). Google encrypts the data at rest."),
        sec('Who can see it',
          "Only the owner of a will and the people the owner invites by Google email. Invited friends can read and comment; co-wills can also edit. Parts of lines can be hidden from some people. When three people the owner trusts confirm the owner's passing, everything hidden becomes visible to everyone with access; the owner can undo this with \"I'm alive\". The access log is visible only to the owner. These rules are enforced by the database, not just by the app."),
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
