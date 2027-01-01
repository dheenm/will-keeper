// Small DOM + UI helpers. User text only ever goes through textContent / text nodes.

const SVG_PATHS = {
  phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/>',
  person: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3 21 2M16 7l3 3M18.5 4.5l2 2"/>',
  hourglass: '<path d="M6 2h12M6 22h12M7 2v4l5 6-5 6v4M17 2v4l-5 6 5 6v4"/>',
  people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><circle cx="17" cy="9" r="2.8"/><path d="M17 14c2.8 0 4.5 2 4.5 5"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  back: '<path d="M19 12H5M12 19l-7-7 7-7"/>',
  comment: '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 21l1.9-5.4A8 8 0 1 1 21 12z"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronUp: '<path d="m18 15-6-6-6 6"/>',
  filter: '<path d="M3 5h18l-7 8.2V19l-4 2v-7.8z"/>',
  upload: '<path d="M12 15V4M7 9l5-5 5 5"/><path d="M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  shield: '<path d="M12 2.5 4.5 5.5v5.7c0 4.8 3.2 8.9 7.5 10.3 4.3-1.4 7.5-5.5 7.5-10.3V5.5z"/><path d="m9 12 2 2 4-4"/>',
  doc: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h6"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'
};

let routerFn = null;
export function setRouter(fn) { routerFn = fn; }

export function go(hash) {
  const cur = location.hash || '#/';
  if (cur === hash) { if (routerFn) routerFn(); }
  else location.hash = hash;
}

function append(el, kids) {
  for (const k of kids) {
    if (k == null || k === false || k === true) continue;
    if (Array.isArray(k)) append(el, k);
    else el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}

const LATE_PROPS = new Set(['value', 'checked', 'selected']);

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  const late = [];
  if (props) {
    for (const k of Object.keys(props)) {
      const v = props[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (LATE_PROPS.has(k)) late.push([k, v]);
      else if (k === 'disabled' || k === 'hidden') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, kids);
  for (const [k, v] of late) el[k] = v;
  return el;
}

export function icon(name, cls) {
  const s = document.createElement('span');
  s.className = 'ic' + (cls ? ' ' + cls : '');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' + (SVG_PATHS[name] || '') + '</svg>';
  return s;
}

export function chip(text, cls, iconName) {
  return h('span', { class: 'chip ' + (cls || 'chip-neutral') }, iconName ? icon(iconName) : null, h('span', {}, text));
}

export function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  return ((parts[0] || '?')[0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

export function avatar(photo, name, size = 36) {
  const style = `width:${size}px;height:${size}px`;
  if (photo && /^https:\/\//.test(photo)) {
    const img = h('img', { class: 'avatar', src: photo, alt: '', referrerpolicy: 'no-referrer', style });
    img.addEventListener('error', () => img.replaceWith(h('span', { class: 'avatar avatar-txt', style, 'aria-hidden': 'true' }, initials(name))));
    return img;
  }
  return h('span', { class: 'avatar avatar-txt', style, 'aria-hidden': 'true' }, initials(name));
}

/* ---------- time ---------- */
export function toDate(ts) {
  if (!ts) return null;
  if (typeof ts.toDate === 'function') return ts.toDate();
  if (ts instanceof Date) return ts;
  if (typeof ts === 'number') return new Date(ts);
  return null;
}
export function toMillis(ts) { const d = toDate(ts); return d ? d.getTime() : 0; }

function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export function dayKey(ts) {
  const d = toDate(ts) || new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export function fmtDay(ts) {
  const d = toDate(ts);
  if (!d) return '';
  const now = new Date();
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, now)) return 'Today';
  if (sameDay(d, y)) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
}

export function fmtDate(ts) {
  const d = toDate(ts);
  if (!d) return '';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function fmtTime(ts) {
  const d = toDate(ts);
  if (!d) return '';
  const now = new Date();
  const t = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, now)) return `Today, ${t}`;
  if (sameDay(d, y)) return `Yesterday, ${t}`;
  const date = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
  return `${date}, ${t}`;
}

/* ---------- errors ---------- */
export function friendlyError(message) {
  const e = new Error(message);
  e.friendly = true;
  return e;
}

export function cancelledError() {
  const e = friendlyError('Cancelled — nothing was changed.');
  e.cancelled = true;
  return e;
}

export function errMsg(e) {
  if (e && e.friendly) return e.message;
  const c = String((e && e.code) || '');
  if (c.includes('permission-denied')) return "You don't have permission to do that. Your access may have changed.";
  if (c.includes('unavailable') || c.includes('network')) return "Can't reach the server. Check your internet connection and try again.";
  if (c.includes('not-found')) return 'That item no longer exists.';
  if (c.includes('resource-exhausted')) return "Will Keeper's free daily limit was reached. Please try again tomorrow.";
  if (c.includes('unauthenticated')) return 'Please sign in again.';
  if (c.includes('deadline-exceeded')) return 'That took too long. Check your connection and try again.';
  return 'Something went wrong. Please try again.';
}

/* ---------- toasts ---------- */
export function toast(msg, kind = '') {
  const root = document.getElementById('toasts');
  if (!root) return;
  const t = h('div', { class: 'toast' + (kind ? ' toast-' + kind : ''), role: kind === 'error' ? 'alert' : 'status' }, msg);
  root.append(t);
  setTimeout(() => {
    t.classList.add('out');
    setTimeout(() => t.remove(), 300);
  }, kind === 'error' ? 5500 : 3500);
}

export function toastError(e) {
  console.warn(e);
  toast(errMsg(e), 'error');
}

/* ---------- buttons ---------- */
export async function busy(btn, label, fn) {
  const old = btn.textContent;
  btn.disabled = true;
  if (label) btn.textContent = label;
  try { return await fn(); }
  finally {
    if (btn.isConnected) { btn.disabled = false; if (label) btn.textContent = old; }
  }
}

/* ---------- sheets ---------- */
// Registry of open sheets' close functions (closing resolves any pending prompt as cancelled).
const openSheets = new Set();

function syncScrollLock() {
  document.body.classList.toggle('no-scroll', openSheets.size > 0);
}

export function openSheet(title, build, opts = {}) {
  const root = document.getElementById('sheets');
  const prevFocus = document.activeElement;
  const overlay = h('div', { class: 'sheet-overlay' });
  const panel = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
  let closed = false;
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  function close(immediate) {
    document.removeEventListener('keydown', onKey);
    if (closed) return;
    closed = true;
    openSheets.delete(close);
    syncScrollLock();
    if (immediate === true) overlay.remove();
    else {
      overlay.classList.add('out');
      setTimeout(() => overlay.remove(), 200);
    }
    if (opts.onClose) opts.onClose();
    if (immediate !== true && prevFocus && prevFocus.isConnected && prevFocus.focus) prevFocus.focus();
  }
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  panel.append(h('div', { class: 'sheet-handle', 'aria-hidden': 'true' }), h('h2', { class: 'sheet-title' }, title), build(close));
  overlay.append(panel);
  root.append(overlay);
  openSheets.add(close);
  syncScrollLock();
  document.addEventListener('keydown', onKey);
  setTimeout(() => {
    if (closed) return;
    const f = panel.querySelector('input[type=text],input[type=email],input[type=password],textarea') || panel.querySelector('button');
    if (f) f.focus();
  }, 60);
  return close;
}

// Closes every open sheet properly: listeners removed, pending prompts resolved as cancelled.
export function closeAllSheets() {
  [...openSheets].forEach((close) => close(true));
  openSheets.clear();
  const root = document.getElementById('sheets');
  if (root) root.replaceChildren();
  syncScrollLock();
}

export function confirmSheet({ title, text, ok = 'Confirm', danger = false, typeWord = '' }) {
  return new Promise((resolve) => {
    let result = false;
    openSheet(title, (close) => {
      const okBtn = h('button', { class: 'btn ' + (danger ? 'btn-danger' : 'btn-primary'), type: 'button', disabled: !!typeWord, onClick: () => { result = true; close(); } }, ok);
      let field = null;
      if (typeWord) {
        const input = h('input', { class: 'input', type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: typeWord });
        input.addEventListener('input', () => { okBtn.disabled = input.value.trim() !== typeWord; });
        field = h('label', { class: 'field' }, h('span', { class: 'label' }, `Type ${typeWord} to confirm`), input);
      }
      return h('div', {},
        text ? h('p', { class: 'sheet-text' }, text) : null,
        field,
        h('div', { class: 'sheet-actions' },
          h('button', { class: 'btn btn-ghost', type: 'button', onClick: close }, 'Cancel'),
          okBtn));
    }, { onClose: () => resolve(result) });
  });
}

export function passwordField(input) {
  const toggle = h('button', { class: 'pw-toggle', type: 'button', 'aria-label': 'Show password' }, 'Show');
  toggle.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    toggle.textContent = show ? 'Hide' : 'Show';
    toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });
  return h('div', { class: 'pw-wrap' }, input, toggle);
}

// check(pw) -> Promise<boolean>. The sheet stays open on a wrong password.
export function askPassword({ title = 'Enter password', text = '', submit = 'Open', check }) {
  return new Promise((resolve) => {
    let result = null;
    openSheet(title, (close) => {
      const input = h('input', { class: 'input', type: 'password', autocomplete: 'off', 'aria-label': 'Password', enterkeyhint: 'done' });
      const err = h('p', { class: 'field-error', role: 'alert' });
      const btn = h('button', { class: 'btn btn-primary', type: 'submit' }, submit);
      const form = h('form', { class: 'stack' },
        text ? h('p', { class: 'sheet-text' }, text) : null,
        passwordField(input),
        err,
        h('div', { class: 'sheet-actions' },
          h('button', { class: 'btn btn-ghost', type: 'button', onClick: close }, 'Cancel'),
          btn));
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const pw = input.value;
        if (!pw) { err.textContent = 'Enter the password.'; return; }
        err.textContent = '';
        let ok = false;
        await busy(btn, 'Checking…', async () => {
          try { ok = check ? await check(pw) : true; } catch (e) { ok = false; }
        });
        if (ok) { result = pw; close(); }
        else { err.textContent = "That password didn't work."; input.select(); }
      });
      return form;
    }, { onClose: () => resolve(result) });
  });
}

/* ---------- common blocks ---------- */
// hero: optional block shown below the title row, inside the header band (Home).
export function topBar({ back, title, sub, right, titleExtra, hero }) {
  return h('header', { class: 'topbar' + (hero ? ' has-hero' : '') },
    back ? h('button', { class: 'icon-btn back', type: 'button', 'aria-label': 'Back', onClick: () => go(back) }, icon('back')) : null,
    h('div', { class: 'topbar-title' },
      h('div', { class: 'title-row' }, h('h1', {}, title), titleExtra || null),
      sub ? h('p', { class: 'sub' }, sub) : null),
    right ? h('div', { class: 'topbar-right' }, right) : null,
    hero ? h('div', { class: 'topbar-hero' }, hero) : null);
}

export function loadingView(text = 'Loading…') {
  return h('div', { class: 'center-msg', role: 'status' }, h('div', { class: 'spinner', 'aria-hidden': 'true' }), h('p', {}, text));
}

export function messageCard(title, text, actions) {
  return h('div', { class: 'page' },
    h('div', { class: 'card msg-card' },
      icon('lock', 'ic-lg'),
      h('h2', {}, title),
      text ? h('p', { class: 'muted' }, text) : null,
      actions ? h('div', { class: 'btn-row center' }, actions) : null));
}

export function noAccessView(email) {
  return messageCard("You don't have access to this will",
    `Ask the owner to invite this Google account${email ? ' (' + email + ')' : ''}. If you were removed, the owner can invite you again.`,
    h('button', { class: 'btn btn-primary', type: 'button', onClick: () => go('#/') }, 'Home'));
}

export function emptyState(text, sub) {
  return h('div', { class: 'empty' }, icon('doc', 'ic-lg'), h('p', {}, text), sub ? h('p', { class: 'muted small' }, sub) : null);
}
