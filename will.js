import {
  db, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, query, orderBy, limit,
  onSnapshot, writeBatch, serverTimestamp, increment
} from './fb.js?v=14';
import {
  h, icon, chip, go, toast, toastError, busy, openSheet, confirmSheet, askPassword, passwordField,
  fmtTime, fmtDate, toMillis, topBar, loadingView, messageCard, noAccessView, emptyState, friendlyError, cancelledError
} from './ui.js?v=14';
import { encryptPayload, decryptPayload } from './crypto.js?v=14';
import { decodeCsvBytes, planImport, MAX_FILE_BYTES } from './csv.js?v=14';
import { canPickContact, extractContact } from './contact-pick.js?v=14';
import { lineHeading } from './linetext.js?v=14';
import { TAG_VALUES, TAG_LABEL, emptyFilters, clearFilters, groupsFor, lineFacts, matchesFilters, countOptions, activeChoices, oweFirst } from './linefilter.js?v=14';
import {
  session, onLeave, cleanEmail, firstName, plural, commitOps, BATCH, refreshApproval, notify, notifyMany, logAction,
  ROLE_LABEL, ROLE_CHIP
} from './state.js?v=14';

const TABS = ['instructions', 'settlements', 'suggestions'];
const TAB_LABEL = { instructions: 'Instructions', settlements: 'Settlements', suggestions: 'Suggestions' };
const PARTS = ['line', 'contact', 'assignment'];
const MODES = ['tap', 'password', 'after', 'only'];
const MODE_INFO = {
  tap: { label: 'Tap to reveal', short: 'Tap to reveal', icon: 'eye' },
  password: { label: 'Password', short: 'Password', icon: 'key' },
  after: { label: 'After death', short: 'After death', icon: 'hourglass' },
  only: { label: 'Only visible to…', short: 'Only', icon: 'people' }
};
const STATUS_LABEL = { not_started: 'Not started', in_progress: 'In progress', done: 'Done' };
const STATUS_CHIP = { not_started: 'chip-ns', in_progress: 'chip-ip', done: 'chip-done' };
const TAG_CHIP = { owe: 'chip-owe', owed: 'chip-owed', return: 'chip-return' };
const NEEDED = 3;
const LOAD_ERR = "Couldn't load the hidden parts of this line. Check your connection and try again.";
const STALE_ERR = 'This line was changed by someone else. Please reopen it.';
const RETRY_MS = 3000;
const READ_ONLY_TEXT = 'You can no longer make changes. You can still view or delete your will.';

const pwCache = new Map();       // "w|l|part" -> password (memory only, this session)
const revealed = new Set();      // tap-revealed parts this session
const revealLogged = new Set();
const openedLogged = new Set();
const pk = (w, l, p) => `${w}|${l}|${p}`;

function payloadFor(p, v) {
  if (p === 'line') {
    return {
      title: v.title || '', text: v.text || '', contactName: v.contactName || '', contactNumber: v.contactNumber || '',
      assigneeEmail: v.assigneeEmail || '', assigneeName: v.assigneeName || '', direction: v.direction || ''
    };
  }
  if (p === 'contact') return { contactName: v.contactName || '', contactNumber: v.contactNumber || '' };
  return { assigneeEmail: v.assigneeEmail || '', assigneeName: v.assigneeName || '' };
}

function publicFields(v, hidden) {
  const f = payloadFor('line', v);
  if (hidden.line) Object.keys(f).forEach((k) => { f[k] = ''; });
  if (hidden.contact) { f.contactName = ''; f.contactNumber = ''; }
  if (hidden.assignment) { f.assigneeEmail = ''; f.assigneeName = ''; }
  return f;
}

// The settlement tag ('' = none); other tabs never carry one.
function tagFor(tab, direction) {
  return tab === 'settlements' && TAG_VALUES.includes(direction) ? direction : '';
}

function hiddenParts(line) {
  const H = line.hidden || {};
  return PARTS.filter((p) => MODES.includes(H[p]));
}

function hiddenSig(hidden) {
  const H = hidden || {};
  return PARTS.filter((p) => MODES.includes(H[p])).map((p) => `${p}:${H[p]}`).join(',');
}

function tabPhrase(tab) {
  return tab === 'instructions' ? 'an instructions line' : `a ${tab} line`;
}

function revealDetail(line, part) {
  if (part === 'line') return `a hidden line in ${TAB_LABEL[line.tab] || 'the will'}`;
  return `a hidden ${part === 'contact' ? 'contact' : 'assignee'} on ${tabPhrase(line.tab)}`;
}

/* =====================================================================
   Will context: live data for one will while any of its screens is open
   ===================================================================== */
class WillCtx {
  constructor(w) {
    this.w = w;
    this.isOwner = w === session.uid;
    this.role = this.isOwner ? 'owner' : 'loading';
    this.will = null;
    this.willState = 'loading';
    this.lines = [];
    this.linesReady = false;
    this.people = [];
    this.peopleReady = false;
    this.peopleUnsub = null;
    this.me = null;
    this.confirmations = [];
    this.parts = new Map();
    this.unsubs = [];
    this.listeners = new Set();
    this.ui = { filters: emptyFilters(), selecting: false, selected: new Set(), expanded: new Set() };
    this.unlockTried = false;
    this.approvalFailed = false;
    this.touched = false;
    this.queued = false;
    this.start();
  }

  // canEdit: sees everything (owner or co-will). canWrite: may also change things.
  get canEdit() { return this.role === 'owner' || this.role === 'cowill'; }
  get readOnly() { return this.isOwner && session.isApproved !== true; }
  get canWrite() { return this.role === 'cowill' || (this.role === 'owner' && !this.readOnly); }
  get ready() {
    return this.willState === 'ok' && this.linesReady && this.role !== 'loading' && (!this.canEdit || this.peopleReady)
      && (!this.isOwner || session.isApproved !== null);
  }
  get denied() { return this.willState === 'denied' || this.willState === 'missing' || this.role === 'none'; }
  get ownerFirst() { return firstName(this.will && this.will.ownerName, this.will && this.will.ownerEmail); }
  get title() { return this.isOwner ? 'My will' : `${this.ownerFirst}'s will`; }
  get myConfirmation() { return this.confirmations.find((x) => x.id === session.myEmail) || null; }
  get trusted() { return !this.isOwner && !!(this.me && this.me.trusted); }
  get unlocked() { return !!(this.will && this.will.unlocked); }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      this.listeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
    });
  }

  willRef() { return doc(db, 'wills', this.w); }
  lineRef(l) { return doc(db, 'wills', this.w, 'lines', l); }
  partRef(l, kind, p) { return doc(db, 'wills', this.w, 'lines', l, kind, p); }
  personRef(e) { return doc(db, 'wills', this.w, 'people', e); }
  confRef(e) { return doc(db, 'wills', this.w, 'confirmations', e); }

  start() {
    const fail = (err) => {
      console.warn(err);
      if (err && err.code === 'permission-denied') this.willState = 'denied';
      else if (this.willState !== 'ok') this.willState = 'error';
      this.emit();
    };
    this.unsubs.push(onSnapshot(this.willRef(), (s) => {
      if (!s.exists()) { this.will = null; this.willState = 'missing'; }
      else { this.will = s.data({ serverTimestamps: 'estimate' }); this.willState = 'ok'; }
      this.maybeTouch();
      this.checkUnlock();
      this.emit();
    }, fail));
    this.unsubs.push(onSnapshot(collection(db, 'wills', this.w, 'lines'), (s) => {
      this.lines = s.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }))
        .sort((a, b) => (a.order || 0) - (b.order || 0));
      this.linesReady = true;
      const ids = new Set(this.lines.map((l) => l.id));
      this.ui.selected.forEach((id) => { if (!ids.has(id)) this.ui.selected.delete(id); });
      this.emit();
    }, fail));
    this.unsubs.push(onSnapshot(collection(db, 'wills', this.w, 'confirmations'), (s) => {
      this.confirmations = s.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }))
        .sort((a, b) => toMillis(a.at) - toMillis(b.at));
      this.checkUnlock();
      this.emit();
    }, (e) => console.warn(e)));
    if (this.isOwner) {
      this.startPeople();
      if (session.isApproved === null) {
        refreshApproval().then(() => this.emit()).catch((e) => {
          console.warn(e);
          if (session.isApproved === null) { this.approvalFailed = true; this.emit(); }
        });
      }
    } else {
      this.unsubs.push(onSnapshot(this.personRef(session.myEmail), (s) => {
        if (!s.exists()) { this.me = null; this.role = 'none'; this.stopPeople(); }
        else {
          this.me = s.data();
          this.role = this.me.role === 'cowill' ? 'cowill' : 'viewer';
          if (this.role === 'cowill') this.startPeople(); else this.stopPeople();
        }
        this.maybeTouch();
        this.emit();
      }, fail));
    }
  }

  startPeople() {
    if (this.peopleUnsub) return;
    this.peopleUnsub = onSnapshot(collection(db, 'wills', this.w, 'people'), (s) => {
      this.people = s.docs.map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => toMillis(a.invitedAt) - toMillis(b.invitedAt));
      this.peopleReady = true;
      this.emit();
    }, (e) => { console.warn(e); this.peopleReady = true; this.emit(); });
  }

  stopPeople() {
    if (this.peopleUnsub) { this.peopleUnsub(); this.peopleUnsub = null; }
    this.people = [];
    this.peopleReady = false;
  }

  destroy() {
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
    this.stopPeople();
    this.listeners.clear();
  }

  maybeTouch() {
    if (this.touched || this.isOwner || this.willState !== 'ok') return;
    if (this.role !== 'cowill' && this.role !== 'viewer') return;
    this.touched = true;
    updateDoc(this.personRef(session.myEmail), { name: session.myName, lastSeenAt: serverTimestamp() })
      .catch((e) => console.warn(e));
    if (!openedLogged.has(this.w)) {
      openedLogged.add(this.w);
      logAction(this.w, 'opened', '', 'Opened the will');
    }
  }

  /* ----- people helpers ----- */
  accessPeople() {
    const list = [];
    if (this.will) list.push({ email: this.will.ownerEmail, name: this.will.ownerName || this.will.ownerEmail, role: 'owner' });
    this.people.forEach((p) => list.push({ email: p.email, name: p.name || p.email, role: p.role }));
    return list;
  }
  nameFor(email) {
    if (!email) return '';
    if (this.will && email === this.will.ownerEmail) return this.will.ownerName || email;
    const p = this.people.find((x) => x.email === email);
    return (p && p.name) || email;
  }
  everyoneExceptMe() {
    return this.accessPeople().map((p) => p.email).filter((e) => e && e !== session.myEmail);
  }
  notifyData(type, text, lineId) {
    return { willId: this.w, willOwnerName: (this.will && this.will.ownerName) || '', type, text, lineId: lineId || '' };
  }
  willNameFor(to) {
    return this.will && to === this.will.ownerEmail ? 'your will' : `${this.ownerFirst}'s will`;
  }

  /* ----- hidden parts: load + resolve ----- */
  partsKey(line) {
    return JSON.stringify(line.hidden || {}) + '|' + toMillis(line.updatedAt) + '|' + (this.unlocked ? 1 : 0) + '|' + this.role;
  }

  ensureParts(line, force) {
    const key = this.partsKey(line);
    let e = this.parts.get(line.id);
    if (e && e.key === key && !force && !(e.failed && Date.now() >= e.retryAt)) return e;
    e = { key, loading: true, failed: false, data: {} };
    this.parts.set(line.id, e);
    e.promise = this.loadParts(line, e).then(() => {
      e.loading = false;
      e.failed = Object.values(e.data).some((d) => d.failed);
      if (e.failed) {
        // Not a usable cache entry: the next render after the backoff refetches.
        e.retryAt = Date.now() + RETRY_MS;
        setTimeout(() => { if (this.parts.get(line.id) === e) this.emit(); }, RETRY_MS);
      }
      if (this.parts.get(line.id) === e) this.emit();
    });
    return e;
  }

  async loadParts(line, e) {
    const H = line.hidden || {};
    await Promise.all(hiddenParts(line).map(async (p) => {
      const mode = H[p];
      const d = { mode, secret: null, sealed: null, denied: false, failed: false, plain: null };
      try {
        if (this.canEdit) {
          const [s, z] = await Promise.all([getDoc(this.partRef(line.id, 'secret', p)), getDoc(this.partRef(line.id, 'sealed', p))]);
          d.secret = s.exists() ? s.data() : null;
          d.sealed = z.exists() ? z.data() : null;
        } else if (this.unlocked) {
          const z = await getDoc(this.partRef(line.id, 'sealed', p));
          d.sealed = z.exists() ? z.data() : null;
        } else if (mode !== 'after') {
          const s = await getDoc(this.partRef(line.id, 'secret', p));
          d.secret = s.exists() ? s.data() : null;
        }
      } catch (err) {
        // A viewer may legitimately be refused; anything else (offline, editor errors) is a failed load.
        if (!this.canEdit && err && err.code === 'permission-denied') d.denied = true;
        else d.failed = true;
      }
      if (!this.canEdit && !this.unlocked && mode === 'password' && d.secret && d.secret.enc) {
        const pw = pwCache.get(pk(this.w, line.id, p));
        if (pw) { try { d.plain = await decryptPayload(d.secret.enc, pw); } catch (err) { pwCache.delete(pk(this.w, line.id, p)); } }
      }
      e.data[p] = d;
    }));
  }

  partView(line, p) {
    const mode = line.hidden && line.hidden[p];
    if (!MODES.includes(mode)) return null;
    const e = this.ensureParts(line);
    const d = e.data[p];
    if (!d) return { mode, state: 'loading' };
    if (d.failed) return { mode, state: 'error' };
    if (this.canEdit) {
      if (d.sealed) return { mode, state: 'open', payload: d.sealed.payload || {}, visibleTo: (d.secret && d.secret.visibleTo) || [] };
      return { mode, state: 'missing', visibleTo: (d.secret && d.secret.visibleTo) || [] };
    }
    if (this.unlocked) return d.sealed ? { mode, state: 'open', payload: d.sealed.payload || {} } : { mode, state: 'locked' };
    if (mode === 'after' || d.denied || !d.secret) return { mode, state: 'locked' };
    if (mode === 'only') return { mode, state: 'open', payload: d.secret.payload || {} };
    if (mode === 'tap') return { mode, state: revealed.has(pk(this.w, line.id, p)) ? 'open' : 'tap', payload: d.secret.payload || {} };
    if (mode === 'password') return d.plain ? { mode, state: 'open', payload: d.plain } : { mode, state: 'password', enc: d.secret.enc };
    return { mode, state: 'locked' };
  }

  viewOf(line) {
    const parts = {};
    PARTS.forEach((p) => { parts[p] = this.partView(line, p); });
    const v = {
      parts,
      title: line.title || '', text: line.text || '', contactName: line.contactName || '', contactNumber: line.contactNumber || '',
      assigneeEmail: line.assigneeEmail || '', assigneeName: line.assigneeName || '', direction: line.direction || '',
      textState: 'public', contactState: 'public', assignState: 'public'
    };
    const apply = (pv, keys, states) => {
      if (pv.payload) keys.forEach((k) => { v[k] = pv.payload[k] || ''; });
      states.forEach((s) => { v[s] = pv.state; });
    };
    if (parts.line) apply(parts.line, ['title', 'text', 'contactName', 'contactNumber', 'assigneeEmail', 'assigneeName', 'direction'], ['textState', 'contactState', 'assignState']);
    else {
      if (parts.contact) apply(parts.contact, ['contactName', 'contactNumber'], ['contactState']);
      if (parts.assignment) apply(parts.assignment, ['assigneeEmail', 'assigneeName'], ['assignState']);
    }
    return v;
  }

  assignCat(v) {
    if (v.assignState !== 'public' && v.assignState !== 'open') return 'unknown';
    if (v.assigneeEmail && v.assigneeEmail === session.myEmail) return 'me';
    if (!v.assigneeEmail && !v.assigneeName) return 'none';
    return 'others';
  }

  /* ----- reveal ----- */
  logReveal(line, part) {
    const k = pk(this.w, line.id, part);
    if (this.canEdit || revealLogged.has(k)) return;
    revealLogged.add(k);
    logAction(this.w, 'revealed', line.id, `Revealed ${revealDetail(line, part)}`);
  }

  reveal(line, part) {
    revealed.add(pk(this.w, line.id, part));
    this.logReveal(line, part);
    this.emit();
  }

  async revealPassword(line, part) {
    const e = this.ensureParts(line);
    await e.promise;
    const d = e.data[part];
    if (!d || !d.secret || !d.secret.enc) { toast('This hidden part is not available.', 'error'); return; }
    const pw = await askPassword({
      title: 'Enter password',
      text: `This ${part === 'line' ? 'line' : part === 'contact' ? 'contact' : 'assignee'} is protected with a password. Ask ${this.ownerFirst}'s family for it if you don't have it.`,
      check: async (attempt) => {
        try {
          d.plain = await decryptPayload(d.secret.enc, attempt);
          pwCache.set(pk(this.w, line.id, part), attempt);
          return true;
        } catch (err) { return false; }
      }
    });
    if (pw) { this.logReveal(line, part); this.emit(); }
  }

  /* ----- editor write helpers ----- */
  stamp() {
    return { updatedAt: serverTimestamp(), updatedByName: session.myName, updatedByEmail: session.myEmail };
  }
  commit(ops, onProgress) {
    return this.isOwner ? commitOps(ops, BATCH.owner, BATCH.deletes, onProgress) : commitOps(ops, BATCH.cowill, BATCH.cowill, onProgress);
  }

  // Fields of a brand-new line, shared by Add line and CSV import (must satisfy validLine in the rules).
  newLineData(form, order) {
    const kind = form.tab === 'settlements' ? (form.kind || 'mandatory') : '';
    return {
      tab: form.tab, kind, order,
      ...payloadFor('line', { ...form, direction: tagFor(form.tab, form.direction) }),
      status: form.status,
      statusByName: session.myName, statusByEmail: session.myEmail, statusAt: serverTimestamp(),
      hidden: {},
      commentCount: 0, lastCommentAt: null,
      createdAt: serverTimestamp(),
      ...this.stamp()
    };
  }

  async loadedEntry(line) {
    let e = this.ensureParts(line);
    await e.promise;
    if (e.failed) {
      e = this.ensureParts(line, true);
      await e.promise;
    }
    return e;
  }

  // Editors must have every hidden part's sealed payload before reading or rewriting a line.
  assertLoaded(line, e) {
    const missing = hiddenParts(line).some((p) => !(e.data[p] && e.data[p].sealed && e.data[p].sealed.payload));
    if (e.failed || missing) throw friendlyError(LOAD_ERR);
  }

  async fullValues(line) {
    const v = payloadFor('line', line);
    const e = await this.loadedEntry(line);
    this.assertLoaded(line, e);
    hiddenParts(line).forEach((p) => {
      Object.assign(v, payloadFor(p, { ...v, ...e.data[p].sealed.payload }));
    });
    return v;
  }

  async partOps(lineId, p, mode, payload, { password, visibleTo } = {}) {
    let enc = null;
    if (mode === 'password') {
      if (!password) throw friendlyError('A password is needed to save this hidden part.');
      enc = await encryptPayload(payload, password);
      pwCache.set(pk(this.w, lineId, p), password);
    }
    return [
      {
        t: 'set', g: lineId, ref: this.partRef(lineId, 'secret', p), data: {
          mode,
          visibleTo: mode === 'only' ? (visibleTo || []).map(cleanEmail) : [],
          payload: mode === 'password' ? null : payload,
          enc,
          updatedAt: serverTimestamp()
        }
      },
      { t: 'set', g: lineId, ref: this.partRef(lineId, 'sealed', p), data: { payload, assigneeEmail: payload.assigneeEmail || '', updatedAt: serverTimestamp() } }
    ];
  }

  partDeletes(lineId, p) {
    return [{ t: 'delete', g: lineId, ref: this.partRef(lineId, 'secret', p) }, { t: 'delete', g: lineId, ref: this.partRef(lineId, 'sealed', p) }];
  }

  // items: [{ line, part, enc }]. Asks once for the password; returns a checker.
  async unlockParts(items, text) {
    const ok = new Set();
    const pending = [];
    for (const it of items) {
      const key = pk(this.w, it.line.id, it.part);
      if (!it.enc) { ok.add(key); continue; }
      const pw = pwCache.get(key);
      if (pw) {
        try { await decryptPayload(it.enc, pw); ok.add(key); continue; } catch (err) { pwCache.delete(key); }
      }
      pending.push(it);
    }
    if (pending.length) {
      const pw = await askPassword({
        title: 'Password needed',
        submit: 'Continue',
        text,
        check: async (pw) => {
          let any = false;
          for (const it of pending) {
            const key = pk(this.w, it.line.id, it.part);
            if (ok.has(key)) continue;
            try { await decryptPayload(it.enc, pw); ok.add(key); pwCache.set(key, pw); any = true; } catch (err) { /* wrong for this one */ }
          }
          return any;
        }
      });
      if (pw === null) throw cancelledError();
    }
    return { has: (l, p) => ok.has(pk(this.w, l, p)) };
  }

  pwItems(line, e, parts) {
    const H = line.hidden || {};
    return parts.filter((p) => H[p] === 'password').map((p) => ({ line, part: p, enc: e.data[p] && e.data[p].secret && e.data[p].secret.enc }));
  }

  // quiet: stamp and log only, no notifications.
  async afterEdit(verb, lineId, quiet = false) {
    try {
      await updateDoc(this.willRef(), {
        lastEditedByName: session.myName,
        lastEditedByEmail: session.myEmail,
        lastEditedAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    } catch (e) { console.warn(e); }
    if (this.role === 'cowill') logAction(this.w, 'edited', lineId || '', `${verb[0].toUpperCase()}${verb.slice(1)}`);
    if (!quiet) notifyMany(this.everyoneExceptMe(), this.notifyData('change', (to) => `${session.myName} ${verb} in ${this.willNameFor(to)}.`, lineId));
  }

  async applyHide(lines, choice, mode, password, visibleTo) {
    const entries = await Promise.all(lines.map((l) => this.loadedEntry(l)));
    const plans = [];
    const items = [];
    let ignored = 0;
    lines.forEach((line, i) => {
      const H = line.hidden || {};
      let parts;
      if (choice.line) parts = ['line'];
      else if (H.line) { if (choice.contact || choice.assignment) ignored++; return; }
      else parts = ['contact', 'assignment'].filter((p) => choice[p]);
      if (!parts.length) return;
      const touched = choice.line ? hiddenParts(line) : parts.filter((p) => H[p]);
      items.push(...this.pwItems(line, entries[i], touched));
      plans.push({ line, parts, touched, e: entries[i] });
    });
    plans.forEach((pl) => this.assertLoaded(pl.line, pl.e));
    const gate = items.length ? await this.unlockParts(items, 'Some of these lines are already protected with a password. Enter it to change how they are hidden.') : null;
    const ops = [];
    let done = 0;
    let skipped = 0;
    for (const pl of plans) {
      const { line, parts, touched } = pl;
      const H = line.hidden || {};
      if (gate && touched.some((p) => H[p] === 'password' && !gate.has(line.id, p))) { skipped++; continue; }
      const v = await this.fullValues(line);
      const newH = choice.line ? { line: mode } : { ...H };
      if (!choice.line) parts.forEach((p) => { newH[p] = mode; });
      for (const p of parts) ops.push(...await this.partOps(line.id, p, mode, payloadFor(p, v), { password, visibleTo }));
      ops.push({ t: 'update', g: line.id, ref: this.lineRef(line.id), data: { ...publicFields(v, newH), hidden: newH, ...this.stamp() } });
      if (choice.line) ['contact', 'assignment'].forEach((p) => { if (H[p]) ops.push(...this.partDeletes(line.id, p)); });
      done++;
    }
    if (ops.length) await this.commit(ops);
    return { done, ignored, skipped };
  }

  async applyUnhide(lines) {
    const targets = lines.filter((l) => hiddenParts(l).length);
    const entries = await Promise.all(targets.map((l) => this.loadedEntry(l)));
    targets.forEach((line, i) => this.assertLoaded(line, entries[i]));
    const items = [];
    targets.forEach((line, i) => items.push(...this.pwItems(line, entries[i], hiddenParts(line))));
    const gate = items.length ? await this.unlockParts(items, 'Some of these lines are protected with a password. Enter it to unhide them.') : null;
    const ops = [];
    let done = 0;
    let skipped = 0;
    for (const line of targets) {
      const H = line.hidden || {};
      const parts = hiddenParts(line);
      if (gate && parts.some((p) => H[p] === 'password' && !gate.has(line.id, p))) { skipped++; continue; }
      const v = await this.fullValues(line);
      ops.push({ t: 'update', g: line.id, ref: this.lineRef(line.id), data: { ...publicFields(v, {}), hidden: {}, ...this.stamp() } });
      parts.forEach((p) => ops.push(...this.partDeletes(line.id, p)));
      done++;
    }
    if (ops.length) await this.commit(ops);
    return { done, skipped, none: lines.length - targets.length };
  }

  async applyAssign(lines, person) {
    const email = person ? cleanEmail(person.email) : '';
    const name = person ? (person.name || person.email) : '';
    const entries = await Promise.all(lines.map((l) => this.loadedEntry(l)));
    lines.forEach((line, i) => this.assertLoaded(line, entries[i]));
    const items = [];
    lines.forEach((line, i) => {
      const H = line.hidden || {};
      const part = H.line ? 'line' : (H.assignment ? 'assignment' : null);
      if (part) items.push(...this.pwItems(line, entries[i], [part]));
    });
    const gate = items.length ? await this.unlockParts(items, 'Some of these lines have a password-protected assignment. Enter the password to change it.') : null;
    const ops = [];
    const notifyLines = [];
    let done = 0;
    let skipped = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const H = line.hidden || {};
      const part = H.line ? 'line' : (H.assignment ? 'assignment' : null);
      if (part && H[part] === 'password' && gate && !gate.has(line.id, part)) { skipped++; continue; }
      const v = await this.fullValues(line);
      const oldEmail = v.assigneeEmail;
      v.assigneeEmail = email;
      v.assigneeName = name;
      if (part) {
        const d = entries[i].data[part] || {};
        ops.push(...await this.partOps(line.id, part, H[part], payloadFor(part, v), {
          password: pwCache.get(pk(this.w, line.id, part)),
          visibleTo: (d.secret && d.secret.visibleTo) || []
        }));
        ops.push({ t: 'update', g: line.id, ref: this.lineRef(line.id), data: { ...publicFields(v, H), ...this.stamp() } });
      } else {
        ops.push({ t: 'update', g: line.id, ref: this.lineRef(line.id), data: { assigneeEmail: email, assigneeName: name, ...this.stamp() } });
        if (email && email !== oldEmail) notifyLines.push(line);
      }
      done++;
    }
    if (ops.length) await this.commit(ops);
    if (email && notifyLines.length) {
      notify(email, this.notifyData('assigned',
        `${session.myName} assigned ${notifyLines.length === 1 ? 'a line' : notifyLines.length + ' lines'} to you in ${this.willNameFor(email)}.`,
        notifyLines.length === 1 ? notifyLines[0].id : ''));
    }
    return { done, skipped };
  }

  // Settlements only. A wholly hidden line keeps its tag in the hidden 'line' payload; cancelling the password skips those lines.
  async applyTag(lines, direction) {
    const dir = tagFor('settlements', direction);
    const targets = lines.filter((l) => l.tab === 'settlements');
    const entries = await Promise.all(targets.map((l) => this.loadedEntry(l)));
    targets.forEach((line, i) => this.assertLoaded(line, entries[i]));
    const items = [];
    targets.forEach((line, i) => { if ((line.hidden || {}).line) items.push(...this.pwItems(line, entries[i], ['line'])); });
    let gate = null;
    if (items.length) {
      try {
        gate = await this.unlockParts(items, 'Some of these lines are protected with a password. Enter it to change their tag, or Cancel to skip them.');
      } catch (e) {
        if (!e || !e.cancelled) throw e;
        // Cancel skips only lines that still needed a password; ones already unlocked this session (cached) keep going.
        const okKeys = new Set(items.map((it) => pk(this.w, it.line.id, it.part)).filter((k) => pwCache.has(k)));
        gate = { has: (l, p) => okKeys.has(pk(this.w, l, p)) };
      }
    }
    const ops = [];
    let done = 0;
    let skipped = 0;
    for (let i = 0; i < targets.length; i++) {
      const line = targets[i];
      const H = line.hidden || {};
      if (H.line) {
        if (H.line === 'password' && (!gate || !gate.has(line.id, 'line'))) { skipped++; continue; }
        const v = await this.fullValues(line);
        v.direction = dir;
        const d = entries[i].data.line || {};
        ops.push(...await this.partOps(line.id, 'line', H.line, payloadFor('line', v), {
          password: pwCache.get(pk(this.w, line.id, 'line')),
          visibleTo: (d.secret && d.secret.visibleTo) || []
        }));
        ops.push({ t: 'update', g: line.id, ref: this.lineRef(line.id), data: { ...publicFields(v, H), ...this.stamp() } });
      } else {
        ops.push({ t: 'update', g: line.id, ref: this.lineRef(line.id), data: { direction: dir, ...this.stamp() } });
      }
      done++;
    }
    if (ops.length) await this.commit(ops);
    return { done, skipped };
  }

  // form: { tab, kind, direction, title, text, contactName, contactNumber, assigneeEmail, assigneeName, status }
  // base: { hidden, updatedAt (ms) } of the line as it was when the form loaded.
  async saveLine(line, input, base) {
    const form = { ...input, direction: tagFor(input.tab, input.direction) };
    const kind = form.tab === 'settlements' ? (form.kind || 'mandatory') : '';
    if (!line) {
      const ref = doc(collection(db, 'wills', this.w, 'lines'));
      await setDoc(ref, this.newLineData(form, Date.now()));
      return { id: ref.id, assigneeChanged: !!form.assigneeEmail, assignmentPublic: true };
    }
    const H = line.hidden || {};
    const e = await this.loadedEntry(line);
    this.assertLoaded(line, e);
    const old = await this.fullValues(line);
    const changed = hiddenParts(line).filter((p) => JSON.stringify(payloadFor(p, old)) !== JSON.stringify(payloadFor(p, form)));
    const items = this.pwItems(line, e, changed);
    if (items.length) {
      const gate = await this.unlockParts(items, 'Part of this line is protected with a password. Enter it to save your changes.');
      if (items.some((it) => !gate.has(line.id, it.part))) {
        throw friendlyError("Changes not saved: this line's hidden part is protected with a password. Enter the right password to change it.");
      }
    }
    const ops = [];
    for (const p of changed) {
      const d = e.data[p] || {};
      ops.push(...await this.partOps(line.id, p, H[p], payloadFor(p, form), {
        password: pwCache.get(pk(this.w, line.id, p)),
        visibleTo: (d.secret && d.secret.visibleTo) || []
      }));
    }
    const data = { ...publicFields(form, H), tab: form.tab, kind, ...this.stamp() };
    if (form.status !== line.status) {
      Object.assign(data, { status: form.status, statusByName: session.myName, statusByEmail: session.myEmail, statusAt: serverTimestamp() });
    }
    // Re-read right before writing: refuse if someone hid/unhid or edited the line meanwhile.
    const fresh = await getDoc(this.lineRef(line.id));
    if (!fresh.exists()) throw friendlyError('This line was deleted by someone else.');
    const cur = fresh.data();
    if (!base || hiddenSig(cur.hidden) !== hiddenSig(base.hidden) || hiddenSig(cur.hidden) !== hiddenSig(H)
        || toMillis(cur.updatedAt) !== base.updatedAt) {
      throw friendlyError(STALE_ERR);
    }
    data.hidden = cur.hidden || {};
    ops.push({ t: 'update', g: line.id, ref: this.lineRef(line.id), data });
    await this.commit(ops);
    return { id: line.id, assigneeChanged: form.assigneeEmail !== old.assigneeEmail && !!form.assigneeEmail, assignmentPublic: !H.line && !H.assignment };
  }

  // Comments go first; the line and its hidden parts are deleted together in one batch.
  async deleteLine(line) {
    const ops = [];
    for (const sub of ['comments', 'secret', 'sealed']) {
      const s = await getDocs(collection(db, 'wills', this.w, 'lines', line.id, sub));
      s.forEach((d) => ops.push({ t: 'delete', g: sub === 'comments' ? null : line.id, ref: d.ref }));
    }
    ops.push({ t: 'delete', g: line.id, ref: this.lineRef(line.id) });
    await this.commit(ops);
  }

  async setStatus(line, status) {
    await updateDoc(this.lineRef(line.id), {
      status, statusByName: session.myName, statusByEmail: session.myEmail, statusAt: serverTimestamp()
    });
    if (!this.isOwner) logAction(this.w, 'status', line.id, `Marked ${tabPhrase(line.tab)} as ${STATUS_LABEL[status]}`);
    if (!this.canEdit) {
      notify(this.will.ownerEmail, this.notifyData('status', `${session.myName} marked a line in your will as ${STATUS_LABEL[status]}.`, line.id));
    }
  }

  async addComment(line, text, notifyOwner) {
    const b = writeBatch(db);
    b.set(doc(collection(db, 'wills', this.w, 'lines', line.id, 'comments')), {
      text, authorEmail: session.myEmail, authorName: session.myName, at: serverTimestamp(), notifiedOwner: !!notifyOwner
    });
    b.update(this.lineRef(line.id), { commentCount: increment(1), lastCommentAt: serverTimestamp() });
    await b.commit();
    if (!this.isOwner) {
      logAction(this.w, 'commented', line.id, `Commented on ${tabPhrase(line.tab)}`);
      if (notifyOwner) {
        const snippet = text.length > 140 ? text.slice(0, 140) + '…' : text;
        notify(this.will.ownerEmail, this.notifyData('comment', `${session.myName} commented on a line in your will: "${snippet}"`, line.id));
      }
    }
  }

  async deleteComment(line, commentId) {
    const b = writeBatch(db);
    b.delete(doc(db, 'wills', this.w, 'lines', line.id, 'comments', commentId));
    b.update(this.lineRef(line.id), { commentCount: increment(-1), lastCommentAt: serverTimestamp() });
    await b.commit();
  }

  /* ----- CSV import ----- */
  // lines: planImport(...).lines. Each line is its own batch group. Returns { saved, total, error }.
  async importLines(lines, onProgress) {
    const base = Date.now();
    const ops = lines.map((l, i) => {
      const ref = doc(collection(db, 'wills', this.w, 'lines'));
      return { t: 'set', g: ref.id, ref, data: this.newLineData(l, base + i), line: l };
    });
    let saved = 0;
    let error = null;
    try {
      await this.commit(ops, (n) => { saved = n; if (onProgress) onProgress(n, ops.length); });
    } catch (e) { error = e; }
    if (saved) {
      this.afterEdit(`imported ${saved === 1 ? 'a line' : saved + ' lines'}`, saved === 1 ? ops[0].ref.id : '');
      const per = new Map();
      ops.slice(0, saved).forEach((o) => {
        const em = o.line.assigneeEmail;
        if (em) per.set(em, [...(per.get(em) || []), o.ref.id]);
      });
      per.forEach((ids, em) => notify(em, this.notifyData('assigned',
        `${session.myName} assigned you ${plural(ids.length, 'line')} in ${this.willNameFor(em)}.`, ids.length === 1 ? ids[0] : '')));
    }
    return { saved, total: ops.length, error };
  }

  /* ----- passing confirmations ----- */
  async confirmPassing() {
    this.unlockTried = true;
    try {
      await setDoc(this.confRef(session.myEmail), { email: session.myEmail, name: session.myName, at: serverTimestamp() });
    } catch (e) {
      this.unlockTried = false;
      throw e;
    }
    logAction(this.w, 'confirmed', '', 'Confirmed passing');
    notify(this.will.ownerEmail, this.notifyData('confirm', `${session.myName} confirmed your passing.`, ''));
    await this.tryUnlock();
  }

  async withdrawConfirmation() {
    await deleteDoc(this.confRef(session.myEmail));
    logAction(this.w, 'withdrew', '', 'Withdrew confirmation');
    notify(this.will.ownerEmail, this.notifyData('withdrawn', `${session.myName} withdrew their confirmation of your passing.`, ''));
  }

  checkUnlock() {
    if (this.isOwner || this.unlockTried || !this.will || this.unlocked) return;
    if (this.confirmations.length < NEEDED || !this.myConfirmation) return;
    this.unlockTried = true;
    this.tryUnlock();
  }

  async tryUnlock() {
    try {
      const s = await getDocs(collection(db, 'wills', this.w, 'confirmations'));
      const ids = s.docs.map((d) => d.id);
      const w = await getDoc(this.willRef());
      if (ids.length < NEEDED || !w.exists() || w.data().unlocked) return false;
      const by = ids.includes(session.myEmail)
        ? [session.myEmail, ...ids.filter((x) => x !== session.myEmail)].slice(0, NEEDED)
        : ids.slice(0, NEEDED);
      await updateDoc(this.willRef(), { unlocked: true, unlockedAt: serverTimestamp(), unlockedBy: by });
      logAction(this.w, 'unlocked', '', 'Unlocked the will after 3 confirmations');
      const text = (to) => `${this.willNameFor(to)[0].toUpperCase()}${this.willNameFor(to).slice(1)} was unlocked after ${NEEDED} confirmations. Everything hidden is now visible.`;
      const recipients = this.role === 'cowill' ? this.everyoneExceptMe() : [this.will.ownerEmail];
      notifyMany(recipients, this.notifyData('unlocked', text, ''));
      return true;
    } catch (e) {
      console.warn('unlock failed', e);
      return false;
    }
  }

  /* ----- people (owner) ----- */
  async invite(email, role) {
    const b = writeBatch(db);
    b.set(this.personRef(email), {
      email, role, name: '', trusted: false, invitedAt: serverTimestamp(), invitedByName: session.myName, lastSeenAt: null
    });
    b.set(doc(db, 'access', email, 'wills', this.w), {
      willId: this.w, ownerName: this.will.ownerName, ownerEmail: this.will.ownerEmail, role, invitedAt: serverTimestamp()
    });
    await b.commit();
    notify(email, this.notifyData('invite', `${session.myName} shared their will with you (${ROLE_LABEL[role]}).`, ''));
  }

  async setRole(p, role) {
    const b = writeBatch(db);
    b.update(this.personRef(p.email), { role });
    b.set(doc(db, 'access', p.email, 'wills', this.w), {
      willId: this.w, ownerName: this.will.ownerName, ownerEmail: this.will.ownerEmail, role, invitedAt: p.invitedAt || serverTimestamp()
    });
    await b.commit();
  }

  async setTrusted(p, trusted) {
    const b = writeBatch(db);
    b.update(this.personRef(p.email), { trusted });
    if (!trusted) b.delete(this.confRef(p.email));
    await b.commit();
  }

  async removePerson(p) {
    const b = writeBatch(db);
    b.delete(this.personRef(p.email));
    b.delete(doc(db, 'access', p.email, 'wills', this.w));
    b.delete(this.confRef(p.email));
    await b.commit();
  }
}

let ctx = null;
export function getCtx(w) {
  if (ctx && ctx.w === w && ctx.isOwner === (w === session.uid)) return ctx;
  releaseCtx();
  ctx = new WillCtx(w);
  return ctx;
}
export function releaseCtx() {
  if (ctx) { ctx.destroy(); ctx = null; }
}

// Forget passwords and reveals (called whenever the signed-in user changes).
export function clearSecrets() {
  pwCache.clear();
  revealed.clear();
  revealLogged.clear();
  openedLogged.clear();
}

/* ===== "I'm alive" (owner only) — usable from any screen ===== */
export async function imAlive(w) {
  const ok = await confirmSheet({
    title: "I'm alive — reset and lock again?",
    text: 'This removes every passing confirmation and locks everything hidden again. Everyone with access will get a notification.',
    ok: "Yes, I'm alive"
  });
  if (!ok) return false;
  try {
    const confs = await getDocs(collection(db, 'wills', w, 'confirmations'));
    const ops = confs.docs.map((d) => ({ t: 'delete', ref: d.ref }));
    ops.push({ t: 'update', ref: doc(db, 'wills', w), data: { unlocked: false, unlockedAt: null, unlockedBy: [] } });
    // Confirmation deletes cost no rule lookups; the single will update costs 1.
    await commitOps(ops, BATCH.deletes);
    toast('Reset done. Your will is locked again.');
    logAction(w, 'reset', '', "I'm alive — reset and locked again");
    const people = await getDocs(collection(db, 'wills', w, 'people'));
    notifyMany(people.docs.map((d) => d.id), {
      willId: w, willOwnerName: session.myName, type: 'reset', lineId: '',
      text: `${session.myName} is alive and reset the will. Hidden lines are locked again.`
    });
    return true;
  } catch (e) {
    toastError(e);
    return false;
  }
}

/* =====================================================================
   Shared rendering pieces
   ===================================================================== */
function mount(root, c, build) {
  let inner = null;
  const draw = () => {
    if (c.denied) {
      if (inner && inner.destroy) inner.destroy();
      inner = null;
      root.replaceChildren(c.willState === 'missing' && c.isOwner
        ? messageCard("You haven't created your will yet", session.isApproved === false ? 'Creating a will is by invitation.' : 'Go back home and tap Create my will.', h('button', { class: 'btn btn-primary', type: 'button', onClick: () => go('#/') }, 'Home'))
        : noAccessView(session.myEmail));
      return;
    }
    if (c.willState === 'error' || c.approvalFailed) {
      root.replaceChildren(messageCard("Couldn't load this will", 'Check your internet connection and try again.',
        h('button', { class: 'btn btn-primary', type: 'button', onClick: () => { releaseCtx(); go(location.hash || '#/'); } }, 'Try again')));
      return;
    }
    if (!c.ready) { if (!inner) root.replaceChildren(loadingView()); return; }
    if (!inner) { root.replaceChildren(); inner = build(root) || {}; }
    else if (inner.update) inner.update();
  };
  const off = c.on(draw);
  onLeave(() => { off(); if (inner && inner.destroy) inner.destroy(); });
  draw();
}

function roleChip(c) { return chip(ROLE_LABEL[c.role] || '', ROLE_CHIP[c.role]); }

function lastEdited(will) {
  if (!will || !will.lastEditedByName) return '';
  return `Last edited by ${will.lastEditedByName}${will.lastEditedAt ? ' · ' + fmtTime(will.lastEditedAt) : ''}`;
}

function stop(fn) { return (e) => { e.stopPropagation(); fn(e); }; }

function lockedText(part, mode) {
  if (mode === 'after') return 'Unlocks after passing';
  if (part === 'contact') return 'Contact hidden';
  if (part === 'assignment') return 'Assignee hidden';
  return 'Hidden from you';
}

// Inline hidden value (contact / assignee rows).
function inlineHidden(c, line, part, pv, valueText) {
  if (pv.state === 'loading') return h('span', { class: 'muted' }, 'Loading…');
  if (pv.state === 'missing') return h('span', { class: 'muted' }, 'Hidden value unavailable');
  if (pv.state === 'error') return h('span', { class: 'muted' }, "Couldn't load — retrying…");
  if (pv.state === 'tap') {
    return h('span', { class: 'inline-hidden' },
      h('span', { class: 'blurred', 'aria-hidden': 'true' }, valueText || '••••••'),
      h('button', { class: 'link-btn', type: 'button', onClick: stop(() => c.reveal(line, part)) }, icon('eye'), 'Tap to reveal'));
  }
  if (pv.state === 'password') {
    return h('span', { class: 'inline-hidden' },
      h('span', { class: 'muted' }, part === 'contact' ? 'Contact hidden' : 'Assignee hidden'),
      h('button', { class: 'link-btn', type: 'button', onClick: stop(() => c.revealPassword(line, part)) }, icon('key'), 'Enter password'));
  }
  return h('span', { class: 'muted locked-inline' }, icon(pv.mode === 'after' ? 'hourglass' : 'lock'), lockedText(part, pv.mode));
}

function contactRow(c, line, v) {
  const visible = v.contactState === 'public' || v.contactState === 'open';
  if (visible) {
    if (!v.contactName && !v.contactNumber) return null;
    const num = v.contactNumber ? h('a', { class: 'tel', href: 'tel:' + v.contactNumber.replace(/[^\d+*#]/g, ''), onClick: (e) => e.stopPropagation() }, v.contactNumber) : null;
    return h('div', { class: 'row' }, icon('phone'),
      h('span', { class: 'row-text' }, v.contactName || '', v.contactName && num ? ' · ' : '', num));
  }
  const pv = v.parts.contact;
  return h('div', { class: 'row' }, icon('phone'), inlineHidden(c, line, 'contact', pv, [v.contactName, v.contactNumber].filter(Boolean).join(' · ')));
}

function assignRow(c, line, v) {
  const visible = v.assignState === 'public' || v.assignState === 'open';
  if (visible) {
    const who = v.assigneeEmail === session.myEmail ? `${v.assigneeName || 'You'} (you)` : (v.assigneeName || v.assigneeEmail);
    return h('div', { class: 'row' }, icon('person'), h('span', { class: 'row-text' + (who ? '' : ' muted') }, who || 'Unassigned'));
  }
  return h('div', { class: 'row' }, icon('person'), inlineHidden(c, line, 'assignment', v.parts.assignment, v.assigneeName));
}

// compact: list rows show a one-line "Tap to reveal" (or a short hint) instead of the blurred preview.
function wholeHidden(c, line, v, pv, compact) {
  if (pv.state === 'loading') return h('div', { class: 'hidden-block' }, h('span', { class: 'muted' }, 'Loading…'));
  if (pv.state === 'missing') return h('div', { class: 'hidden-block' }, icon('lock'), h('span', { class: 'muted' }, 'Hidden value unavailable'));
  if (pv.state === 'error') return h('div', { class: 'hidden-block' }, icon('lock'), h('span', { class: 'muted' }, "Couldn't load this hidden line — retrying…"));
  // List rows already say "Hidden" on the right (lineCard), so the left side keeps only the action or hint.
  if (pv.state === 'tap' && compact) {
    return h('button', { class: 'hidden-row', type: 'button', onClick: stop(() => c.reveal(line, 'line')) }, icon('eye'), h('span', {}, 'Tap to reveal'));
  }
  if (compact && pv.state !== 'password') {
    const hint = pv.mode === 'after' ? 'Unlocks after passing' : pv.mode === 'only' ? 'Only for chosen people' : 'Not visible to you';
    return h('div', { class: 'hidden-block' }, icon(pv.mode === 'after' ? 'hourglass' : pv.mode === 'only' ? 'people' : 'lock'), h('span', { class: 'muted' }, hint));
  }
  if (pv.state === 'tap') {
    return h('div', { class: 'blur-wrap' },
      h('div', { class: 'blurred', 'aria-hidden': 'true' },
        h('p', { class: 'line-text' }, v.title || v.text || '••••••••••'),
        v.contactName || v.contactNumber ? h('p', { class: 'small' }, [v.contactName, v.contactNumber].filter(Boolean).join(' · ')) : null),
      h('button', { class: 'reveal-btn', type: 'button', onClick: stop(() => c.reveal(line, 'line')) }, icon('eye'), 'Tap to reveal'));
  }
  if (pv.state === 'password') {
    return h('div', { class: 'hidden-block' }, icon('key'),
      h('span', { class: 'muted' }, 'This line is protected with a password.'),
      h('button', { class: 'btn btn-small btn-secondary', type: 'button', onClick: stop(() => c.revealPassword(line, 'line')) }, 'Enter password'));
  }
  return h('div', { class: 'hidden-block' }, icon(pv.mode === 'after' ? 'hourglass' : 'lock'),
    h('div', {}, h('strong', {}, 'Hidden from you'),
      pv.mode === 'after' ? h('div', { class: 'muted small' }, 'Unlocks after passing') : null));
}

function hiddenChips(c, line, v) {
  if (!c.canEdit) return null;
  const H = line.hidden || {};
  const chips = [];
  hiddenParts(line).forEach((p) => {
    const m = H[p];
    let label = MODE_INFO[m].short;
    if (m === 'only') {
      const pv = v.parts[p];
      const names = ((pv && pv.visibleTo) || []).map((e) => firstName(c.nameFor(e), e));
      label = names.length ? `Only ${names.join(', ')}` : 'Only (no one chosen)';
    }
    const prefix = p === 'line' ? 'Hidden' : p === 'contact' ? 'Contact hidden' : 'Assignee hidden';
    chips.push(chip(`${prefix} · ${label}`, 'chip-hidden', MODE_INFO[m].icon));
  });
  return chips.length ? h('div', { class: 'chips' }, chips) : null;
}

function statusChip(line) {
  return chip(STATUS_LABEL[line.status] || 'Not started', STATUS_CHIP[line.status] || 'chip-ns');
}

// The whole line is hidden from this viewer (not yet revealed, or not theirs to see).
function isLocked(v) { return !!(v.parts.line && v.textState !== 'open'); }

// A settlement this viewer can see is tagged "I owe". Never true while the line is locked to them, so neither the red bar
// nor the line's place in the list can give away a hidden tag.
function iOwe(line, v) { return line.tab === 'settlements' && !isLocked(v) && v.direction === 'owe'; }

// Status is not shown here: list rows show only the assignee, and the full view has its own Status card at the end.
// Mandatory/Optional comes from the public line; the tag comes from the viewer's view and never shows while the line is locked.
function metaChips(line, v) {
  const tag = line.tab === 'settlements' && !isLocked(v) ? tagFor(line.tab, v.direction) : '';
  const kids = [
    line.tab === 'settlements' && line.kind ? chip(line.kind === 'mandatory' ? 'Mandatory' : 'Optional', line.kind === 'mandatory' ? 'chip-mand' : 'chip-opt') : null,
    tag ? chip(TAG_LABEL[tag], TAG_CHIP[tag]) : null,
    line.commentCount > 0 ? h('span', { class: 'comment-count', 'aria-label': plural(line.commentCount, 'comment') }, icon('comment'), String(line.commentCount)) : null
  ].filter(Boolean);
  return kids.length ? h('div', { class: 'chips meta' }, kids) : null;
}

// List rows show only the heading (Header, else the first Description line); the full view shows both.
// open: a list row expanded with its arrow shows the Header and the whole Description. Never set for a locked hidden line.
function lineBody(c, line, v, big, open = false) {
  const out = [];
  if (v.parts.line && v.textState !== 'open') out.push(wholeHidden(c, line, v, v.parts.line, !big));
  else {
    if (!big && !open) {
      const hd = lineHeading(v.title, v.text);
      out.push(h('p', { class: 'line-text ' + (hd.fallback ? 'line-one' : 'line-title') }, hd.text || '(No text)'));
    } else if (!big) {
      const hd = lineHeading(v.title, v.text);
      if (!hd.fallback) out.push(h('p', { class: 'line-text line-title' }, hd.text));
      if (v.text.trim()) out.push(h('p', { class: 'line-text line-full' }, v.text));
      else if (hd.fallback) out.push(h('p', { class: 'line-text line-one' }, '(No text)'));
    } else if (v.title) {
      out.push(h('p', { class: 'line-text big' }, v.title));
      if (v.text) out.push(h('p', { class: 'line-text line-desc' }, v.text));
    } else out.push(h('p', { class: 'line-text big' }, v.text || '(No text)'));
    const cr = contactRow(c, line, v);
    if (cr) out.push(cr);
    out.push(assignRow(c, line, v));
  }
  return out;
}

function lineCard(c, line) {
  const v = c.viewOf(line);
  const sel = c.ui.selecting;
  const selected = c.ui.selected.has(line.id);
  // No arrow while the whole line is hidden from this viewer, so expanding can never show more than the row does.
  const locked = isLocked(v);
  const open = !locked && c.ui.expanded.has(line.id);
  const onActivate = () => {
    if (c.ui.selecting) {
      if (selected) c.ui.selected.delete(line.id); else c.ui.selected.add(line.id);
      c.emit();
    } else go(`#/will/${c.w}/line/${line.id}`);
  };
  const card = h('div', {
    class: 'card line-card' + (iOwe(line, v) ? ' owe' : '') + (selected ? ' selected' : ''),
    tabindex: '0',
    role: sel ? 'checkbox' : 'link',
    'aria-checked': sel ? String(selected) : null,
    onClick: onActivate,
    onKeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === card) { e.preventDefault(); onActivate(); } }
  },
  sel ? h('span', { class: 'sel-box' + (selected ? ' on' : ''), 'aria-hidden': 'true' }, selected ? icon('check') : null) : null,
  h('div', { class: 'line-main' }, lineBody(c, line, v, false, open), metaChips(line, v), hiddenChips(c, line, v)),
  // Where other rows have the arrow: a lock saying Hidden when the whole line is hidden from this viewer (not a button).
  locked ? (c.canEdit ? null : h('span', { class: 'row-lock', role: 'img', 'aria-label': 'Hidden line' }, icon('lock'), h('span', { 'aria-hidden': 'true' }, 'Hidden'))) : h('button', {
    class: 'row-toggle', type: 'button', 'aria-expanded': String(open), 'aria-label': open ? 'Hide details' : 'Show details',
    onClick: (e) => {
      e.stopPropagation();
      if (open) c.ui.expanded.delete(line.id); else c.ui.expanded.add(line.id);
      // Redraw just this row in place (keeps scroll and keyboard focus); later re-renders read c.ui.expanded.
      const fresh = lineCard(c, line);
      card.replaceWith(fresh);
      const t = fresh.querySelector('.row-toggle');
      if (t) t.focus({ preventScroll: true });
    }
  }, icon(open ? 'chevronUp' : 'chevronDown')));
  return card;
}

/* =====================================================================
   Will screen
   ===================================================================== */
export function willScreen(root, c, tabParam) {
  const tab = TABS.includes(tabParam) ? tabParam : 'instructions';
  mount(root, c, (el) => {
    const draw = () => {
      const y = window.scrollY;
      el.replaceChildren(...buildWill(c, tab));
      window.scrollTo(0, y);
    };
    draw();
    return { update: draw };
  });
}

function readOnlyBanner(c) {
  return c.readOnly ? h('div', { class: 'banner warn', role: 'status' }, h('p', {}, READ_ONLY_TEXT)) : null;
}

function bannerBlock(c) {
  const out = [];
  const alive = c.isOwner && !c.readOnly;
  const ro = readOnlyBanner(c);
  if (ro) out.push(ro);
  if (c.unlocked) {
    out.push(h('div', { class: 'banner attention', role: 'status' },
      h('p', {}, `Unlocked after ${NEEDED} confirmations on ${fmtDate(c.will.unlockedAt) || 'a recent date'}. Everything hidden is now visible.`),
      alive ? h('button', { class: 'btn btn-attn', type: 'button', onClick: () => imAlive(c.w) }, "I'm alive — reset and lock again") : null));
  } else if (c.isOwner && c.confirmations.length) {
    const names = c.confirmations.map((x) => x.name || x.email || x.id).join(', ');
    out.push(h('div', { class: 'banner attention', role: 'status' },
      h('p', {}, `${names} confirmed your passing. ${c.confirmations.length} of ${NEEDED}.`),
      alive ? h('button', { class: 'btn btn-attn', type: 'button', onClick: () => imAlive(c.w) }, "I'm alive — reset and lock again") : null));
  }
  return out;
}

function confirmPill(c) {
  if (!c.trusted) return null;
  if (c.myConfirmation) {
    return h('button', { class: 'pill pill-confirmed', type: 'button', onClick: async (e) => {
      const btn = e.currentTarget;
      const ok = await confirmSheet({ title: 'Withdraw your confirmation?', text: c.unlocked ? 'The will stays unlocked. Only the owner can lock it again.' : 'Your confirmation will be removed.', ok: 'Withdraw' });
      if (!ok) return;
      try { await busy(btn, null, () => c.withdrawConfirmation()); toast('Your confirmation was withdrawn.'); } catch (err) { toastError(err); }
    } }, icon('check'), 'You confirmed · Withdraw');
  }
  return h('button', { class: 'pill pill-attn', type: 'button', onClick: async (e) => {
    const btn = e.currentTarget;
    const ok = await confirmSheet({
      title: `Confirm ${c.ownerFirst}'s passing?`,
      text: `Only do this if you know ${c.ownerFirst} has passed away. When ${NEEDED} trusted people confirm, everything hidden in this will unlocks for everyone who has access.`,
      ok: 'Yes, confirm'
    });
    if (!ok) return;
    try { await busy(btn, null, () => c.confirmPassing()); toast('Thank you. Your confirmation was recorded.'); } catch (err) { toastError(err); }
  } }, 'Confirm passing');
}

function buildWill(c, tab) {
  const out = [];
  const actions = [];
  if (c.canWrite) {
    actions.push(h('button', { class: 'pill', type: 'button', 'aria-pressed': String(c.ui.selecting), onClick: () => {
      c.ui.selecting = !c.ui.selecting; c.ui.selected.clear(); c.emit();
    } }, icon('check'), c.ui.selecting ? 'Done' : 'Select'));
  }
  if (c.canEdit) {
    actions.push(h('button', { class: 'pill', type: 'button', onClick: () => go(`#/will/${c.w}/people`) }, icon('people'), 'People'));
  }
  if (c.isOwner) actions.push(h('button', { class: 'pill', type: 'button', onClick: () => go(`#/will/${c.w}/log`) }, icon('doc'), 'Log'));
  if (c.isOwner || c.unlocked) actions.push(h('button', { class: 'pill', type: 'button', onClick: () => go(`#/will/${c.w}/secrets`) }, icon('key'), 'Passwords & secrets'));
  if (c.canWrite) actions.push(h('button', { class: 'pill', type: 'button', onClick: () => importSheet(c) }, icon('upload'), 'Import'));
  const cp = confirmPill(c);
  if (cp) actions.push(cp);

  out.push(topBar({ back: '#/', title: c.title, titleExtra: roleChip(c), sub: lastEdited(c.will) }));
  const page = h('main', { class: 'page with-tabs' + (c.canWrite ? ' with-fab' : '') });
  out.push(page);
  if (actions.length) page.append(h('div', { class: 'action-row' }, actions));
  page.append(...bannerBlock(c));

  const tabLines = linesOf(c, tab);
  const active = activeChoices(c.ui.filters, tab);
  const clearAll = () => { clearFilters(c.ui.filters); c.emit(); };
  page.append(h('div', { class: 'filter-bar', role: 'group', 'aria-label': 'Filter lines' },
    h('button', { class: 'filter-btn', type: 'button', 'aria-haspopup': 'dialog', onClick: () => filterSheet(c, tab) },
      icon('filter'), active.length ? `Filter · ${active.length}` : 'Filter'),
    active.map((a) => h('button', {
      class: 'filter-tag', type: 'button', 'aria-label': `Remove filter ${a.label}`,
      onClick: () => { c.ui.filters[a.group].delete(a.value); c.emit(); }
    }, h('span', {}, a.label), h('span', { class: 'x', 'aria-hidden': 'true' }, '×'))),
    active.length ? h('button', { class: 'link-btn', type: 'button', onClick: clearAll }, 'Clear') : null));

  const shown = tabLines.filter((l) => matchesFilters(factsOf(c, l), c.ui.filters, tab));
  if (!tabLines.length) {
    page.append(emptyState(
      c.canWrite ? `No lines yet. Tap + to add your first ${tab === 'instructions' ? 'instruction' : tab === 'settlements' ? 'settlement' : 'suggestion'}.` : 'Nothing here yet.',
      tab === 'settlements' ? 'Settlements are debts, payments or things to close — mark each one mandatory or optional.' : null));
  } else if (!shown.length) {
    const none = emptyState('No lines match this filter.');
    none.append(h('button', { class: 'btn btn-secondary', type: 'button', onClick: clearAll }, 'Clear filter'));
    page.append(none);
  } else {
    // Settlements: lines the viewer can see they owe come first (Done ones too); each group keeps its order.
    const listed = tab === 'settlements' ? oweFirst(shown, (l) => iOwe(l, c.viewOf(l))) : shown;
    page.append(h('div', { class: 'list' }, listed.map((l) => lineCard(c, l))));
  }

  if (c.canWrite && !c.ui.selecting) {
    out.push(h('button', { class: 'fab', type: 'button', 'aria-label': 'Add a line', onClick: () => go(`#/will/${c.w}/edit/new?tab=${tab}`) }, icon('plus')));
  }
  if (c.ui.selecting && c.canWrite) {
    const n = c.ui.selected.size;
    const selLines = () => c.lines.filter((l) => c.ui.selected.has(l.id));
    const need = (fn) => () => { if (!c.ui.selected.size) { toast('Select one or more lines first.'); return; } fn(selLines()); };
    out.push(h('div', { class: 'selectbar', role: 'toolbar', 'aria-label': 'Selected lines' },
      h('span', { class: 'sel-count' }, `${n} selected`),
      h('div', { class: 'sel-actions' },
        h('button', { class: 'btn btn-small btn-secondary', type: 'button', onClick: need((ls) => assignSheet(c, ls)) }, 'Assign'),
        h('button', { class: 'btn btn-small btn-secondary', type: 'button', onClick: need((ls) => hideSheet(c, ls)) }, 'Hide…'),
        h('button', { class: 'btn btn-small btn-secondary', type: 'button', onClick: need((ls) => doUnhide(c, ls)) }, 'Unhide'),
        tab === 'settlements' ? h('button', { class: 'btn btn-small btn-secondary', type: 'button', onClick: need((ls) => tagSheet(c, ls)) }, 'Tag…') : null,
        h('button', { class: 'btn btn-small btn-ghost', type: 'button', onClick: () => { c.ui.selecting = false; c.ui.selected.clear(); c.emit(); } }, 'Cancel'))));
  }
  out.push(h('nav', { class: 'tabbar', 'aria-label': 'Will sections' },
    TABS.map((t) => h('button', {
      class: 'tab' + (t === tab ? ' active' : ''), type: 'button', 'aria-current': t === tab ? 'page' : null,
      onClick: () => { c.ui.selected.clear(); go(`#/will/${c.w}?tab=${t}`); }
    }, h('span', { class: 'tab-label' }, TAB_LABEL[t]),
    h('span', { class: 'tab-count' }, String(c.lines.filter((l) => (TABS.includes(l.tab) ? l.tab : 'instructions') === t).length))))));
  return out;
}

function endSelect(c) { c.ui.selecting = false; c.ui.selected.clear(); c.emit(); }

function linesOf(c, tab) {
  return c.lines.filter((l) => (TABS.includes(l.tab) ? l.tab : 'instructions') === tab);
}

// What this viewer knows about a line, for the filter (a wholly hidden line has no known tag or assignee).
function factsOf(c, line) {
  const v = c.viewOf(line);
  return lineFacts({ locked: isLocked(v), direction: v.direction, kind: line.kind, status: line.status, assign: c.assignCat(v) });
}

// Changes apply live; the sheet follows the will's data while open.
function filterSheet(c, tab) {
  let off = null;
  openSheet('Filter lines', (close) => {
    const toggles = [];
    const showBtn = h('button', { class: 'btn btn-primary', type: 'button', onClick: close });
    const refresh = () => {
      const facts = linesOf(c, tab).map((l) => factsOf(c, l));
      const counts = countOptions(facts, tab);
      toggles.forEach(({ b, g, k, n }) => {
        b.setAttribute('aria-pressed', String(c.ui.filters[g].has(k)));
        n.textContent = String(counts[g][k]);
      });
      showBtn.textContent = `Show ${plural(facts.filter((f) => matchesFilters(f, c.ui.filters, tab)).length, 'line')}`;
    };
    const groups = groupsFor(tab).map((g) => h('fieldset', { class: 'filter-group' }, h('legend', {}, g.label),
      h('div', { class: 'chips wrap' }, g.options.map(([k, label]) => {
        const n = h('span', { class: 'count' });
        const b = h('button', { class: 'toggle-chip', type: 'button', 'aria-pressed': 'false', onClick: () => {
          const s = c.ui.filters[g.key];
          if (s.has(k)) s.delete(k); else s.add(k);
          refresh();
          c.emit();
        } }, h('span', {}, label), n);
        toggles.push({ b, g: g.key, k, n });
        return b;
      }))));
    refresh();
    off = c.on(refresh);
    return h('div', { class: 'stack' }, groups,
      h('div', { class: 'sheet-actions' },
        h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => { clearFilters(c.ui.filters); refresh(); c.emit(); } }, 'Clear all'),
        showBtn));
  }, { onClose: () => { if (off) off(); } });
}

function tagSheet(c, lines) {
  openSheet(`Tag ${plural(lines.length, 'line')}`, (close) => {
    const apply = async (btn, dir) => {
      try {
        const r = await busy(btn, 'Saving…', () => c.applyTag(lines, dir));
        close();
        endSelect(c);
        let msg = !r.done ? 'Nothing was changed.' : dir ? `Tagged ${plural(r.done, 'line')}.` : `Removed the tag from ${plural(r.done, 'line')}.`;
        if (r.skipped) msg += ` ${plural(r.skipped, 'line')} skipped — ${r.skipped === 1 ? 'it needs' : 'they need'} the password.`;
        toast(msg);
        if (r.done) c.afterEdit(`changed the tag of ${r.done === 1 ? 'a line' : r.done + ' lines'}`, r.done === 1 ? lines[0].id : '', true);
      } catch (e) { toastError(e); }
    };
    const opt = (dir, label) => {
      const b = h('button', { class: 'option', type: 'button' }, h('span', {}, label));
      b.addEventListener('click', () => apply(b, dir));
      return b;
    };
    return h('div', {},
      h('div', { class: 'option-list' }, TAG_VALUES.map((d) => opt(d, TAG_LABEL[d])), opt('', 'Remove tag')),
      h('div', { class: 'sheet-actions' }, h('button', { class: 'btn btn-ghost', type: 'button', onClick: close }, 'Cancel')));
  });
}

function assignSheet(c, lines) {
  openSheet(`Assign ${plural(lines.length, 'line')}`, (close) => {
    const apply = async (btn, person) => {
      try {
        const r = await busy(btn, 'Saving…', () => c.applyAssign(lines, person));
        close();
        endSelect(c);
        let msg = r.done ? `Assigned ${plural(r.done, 'line')}${person ? ' to ' + (person.name || person.email) : ' as Unassigned'}.` : 'Nothing was changed.';
        if (r.skipped) msg += ` ${plural(r.skipped, 'line')} skipped — the password didn't open them.`;
        toast(msg);
        if (r.done) c.afterEdit(`changed the assignment of ${r.done === 1 ? 'a line' : r.done + ' lines'}`, r.done === 1 ? lines[0].id : '');
      } catch (e) { toastError(e); }
    };
    const list = h('div', { class: 'option-list' });
    const unBtn = h('button', { class: 'option', type: 'button' }, icon('person'), h('span', {}, 'Unassigned'));
    unBtn.addEventListener('click', () => apply(unBtn, null));
    list.append(unBtn);
    c.accessPeople().forEach((p) => {
      const b = h('button', { class: 'option', type: 'button' }, icon('person'),
        h('span', { class: 'opt-text' }, h('span', {}, p.name + (p.email === session.myEmail ? ' (you)' : '')), h('span', { class: 'muted small' }, p.email)));
      b.addEventListener('click', () => apply(b, p));
      list.append(b);
    });
    return h('div', {}, list, h('div', { class: 'sheet-actions' }, h('button', { class: 'btn btn-ghost', type: 'button', onClick: close }, 'Cancel')));
  });
}

function hideSheet(c, lines) {
  openSheet(`Hide in ${plural(lines.length, 'line')}`, (close) => {
    const cbLine = h('input', { type: 'checkbox' });
    const cbContact = h('input', { type: 'checkbox' });
    const cbAssign = h('input', { type: 'checkbox' });
    const check = (input, label, sub) => h('label', { class: 'check' }, input, h('span', {}, label, sub ? h('span', { class: 'muted small block' }, sub) : null));
    const radios = {};
    const modeRow = (m, sub) => {
      radios[m] = h('input', { type: 'radio', name: 'hide-mode', value: m, checked: m === 'tap' });
      return h('label', { class: 'check' }, radios[m], icon(MODE_INFO[m].icon), h('span', {}, MODE_INFO[m].label, sub ? h('span', { class: 'muted small block' }, sub) : null));
    };
    const pw = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', placeholder: 'At least 4 characters', 'aria-label': 'Password' });
    const pwBox = h('div', { class: 'sub-box', hidden: true },
      passwordField(pw),
      h('p', { class: 'muted small' }, 'Share this password yourself with the people who should open these lines. It is never stored.'));
    const chosen = new Set();
    const people = c.people;
    const onlyBox = h('div', { class: 'sub-box', hidden: true },
      people.length
        ? h('div', { class: 'chips wrap' }, people.map((p) => {
          const b = h('button', { class: 'person-chip', type: 'button', 'aria-pressed': 'false' }, p.name || p.email);
          b.addEventListener('click', () => {
            if (chosen.has(p.email)) chosen.delete(p.email); else chosen.add(p.email);
            b.setAttribute('aria-pressed', String(chosen.has(p.email)));
          });
          return b;
        }))
        : h('p', { class: 'muted small' }, 'Invite people first (People screen).'));
    const sync = () => {
      pwBox.hidden = !radios.password.checked;
      onlyBox.hidden = !radios.only.checked;
    };
    const err = h('p', { class: 'field-error', role: 'alert' });
    const applyBtn = h('button', { class: 'btn btn-primary', type: 'button' }, 'Apply');
    applyBtn.addEventListener('click', async () => {
      const choice = { line: cbLine.checked, contact: cbContact.checked, assignment: cbAssign.checked };
      const mode = MODES.find((m) => radios[m].checked) || 'tap';
      err.textContent = '';
      if (!choice.line && !choice.contact && !choice.assignment) { err.textContent = 'Choose what to hide.'; return; }
      if (mode === 'password' && pw.value.length < 4) { err.textContent = 'Use a password with at least 4 characters.'; return; }
      if (mode === 'only' && !chosen.size) { err.textContent = 'Choose at least one person.'; return; }
      try {
        const r = await busy(applyBtn, 'Applying…', () => c.applyHide(lines, choice, mode, mode === 'password' ? pw.value : '', [...chosen]));
        close();
        endSelect(c);
        const msgs = [r.done ? `Hidden in ${plural(r.done, 'line')}.` : 'Nothing was changed.'];
        if (r.ignored) msgs.push(`${plural(r.ignored, 'fully hidden line')} kept as ${r.ignored === 1 ? 'it was' : 'they were'} — Contacts/Assignment only apply when Whole line is chosen.`);
        if (r.skipped) msgs.push(`${plural(r.skipped, 'line')} skipped — the password didn't open ${r.skipped === 1 ? 'it' : 'them'}.`);
        toast(msgs.join(' '));
        if (r.done) c.afterEdit(`changed what is hidden in ${r.done === 1 ? 'a line' : r.done + ' lines'}`, r.done === 1 ? lines[0].id : '');
      } catch (e) { toastError(e); }
    });
    const form = h('div', { class: 'stack' },
      h('fieldset', {}, h('legend', {}, 'What to hide'),
        check(cbLine, 'Whole line', 'Text, contact and assignment'),
        check(cbContact, 'Contacts'),
        check(cbAssign, 'Assignment')),
      h('fieldset', {}, h('legend', {}, 'How others can reveal it'),
        modeRow('tap'), modeRow('password'), pwBox, modeRow('after', 'Visible to everyone with access once the will unlocks'), modeRow('only'), onlyBox),
      h('p', { class: 'muted small' }, 'Everyone else sees an icon where something is hidden.'),
      err,
      h('div', { class: 'sheet-actions' }, h('button', { class: 'btn btn-ghost', type: 'button', onClick: close }, 'Cancel'), applyBtn));
    form.addEventListener('change', sync);
    return form;
  });
}

const TAB_COUNT_LABEL = { instructions: 'Instructions', settlements: 'Settlements', suggestions: 'Suggestions' };

function importSheet(c) {
  openSheet('Import lines from Excel', (close) => {
    let plan = null;
    let running = false;
    const step = (t) => h('li', {}, t);
    const file = h('input', { class: 'input', type: 'file', accept: '.csv,text/csv', 'aria-label': 'Choose a CSV file' });
    const err = h('p', { class: 'field-error', role: 'alert' });
    const preview = h('div', { class: 'stack' });
    const progress = h('p', { class: 'muted small', role: 'status' });
    const importBtn = h('button', { class: 'btn btn-primary', type: 'button', hidden: true }, 'Import');

    const showPlan = (warning) => {
      const items = [
        ...plan.skipped.map((x) => ({ row: x.row, text: `skipped — ${x.reason}` })),
        ...plan.warnings.map((x) => ({ row: x.row, text: x.reason }))
      ].sort((a, b) => a.row - b.row);
      const n = plan.lines.length;
      const t = plan.byTab;
      const notes = [];
      if (plan.examples) notes.push(`Skipped ${plural(plan.examples, 'example row')}.`);
      if (plan.duplicates) notes.push(`Skipped ${plural(plan.duplicates, 'duplicate row')}.`);
      preview.replaceChildren(...[
        warning ? h('div', { class: 'banner warn' }, h('p', {}, warning)) : null,
        h('p', {}, h('strong', {}, `Ready to import ${plural(n, 'line')}: ${t.instructions} ${TAB_COUNT_LABEL.instructions}, ${t.settlements} ${TAB_COUNT_LABEL.settlements}, ${t.suggestions} ${TAB_COUNT_LABEL.suggestions}.`)),
        notes.length ? h('p', { class: 'muted small' }, notes.join(' ')) : null,
        items.length ? h('ul', { class: 'plain-list small' },
          items.slice(0, 20).map((x) => h('li', {}, `Row ${x.row}: ${x.text}`)),
          items.length > 20 ? h('li', {}, `…and ${items.length - 20} more`) : null) : null
      ].filter(Boolean));
      importBtn.textContent = `Import ${plural(n, 'line')}`;
      importBtn.hidden = !n;
      importBtn.disabled = !n;
    };

    file.addEventListener('change', async () => {
      err.textContent = '';
      progress.textContent = '';
      preview.replaceChildren();
      importBtn.hidden = true;
      plan = null;
      const f = file.files && file.files[0];
      if (!f) return;
      if (f.size > MAX_FILE_BYTES) { err.textContent = 'This file is larger than 1 MB. Split it into smaller files.'; return; }
      try {
        const { text, warning } = decodeCsvBytes(new Uint8Array(await f.arrayBuffer()));
        const existing = c.lines.map((l) => ({ tab: TABS.includes(l.tab) ? l.tab : 'instructions', title: l.title || '', text: l.text || '' }));
        const p = planImport(text, { existing, assignees: c.accessPeople() });
        if (p.error) { err.textContent = p.error; return; }
        plan = p;
        showPlan(warning);
      } catch (e) {
        console.warn(e);
        err.textContent = "Couldn't read this file. Save it as CSV UTF-8 and try again.";
      }
    });

    importBtn.addEventListener('click', async () => {
      if (running || !plan || !plan.lines.length) return;
      running = true;
      importBtn.disabled = true;
      file.disabled = true;
      err.textContent = '';
      const total = plan.lines.length;
      progress.textContent = `Importing 0 of ${total}…`;
      const r = await c.importLines(plan.lines, (n) => { progress.textContent = `Importing ${n} of ${total}…`; });
      if (r.error) {
        console.warn(r.error);
        const msg = `Imported ${r.saved} of ${r.total}. The rest were not saved.`;
        progress.textContent = '';
        err.textContent = msg;
        toast(msg, 'error');
        // Choosing the file again skips the saved lines as duplicates.
        running = false;
        plan = null;
        importBtn.hidden = true;
        file.disabled = false;
        file.value = '';
        return;
      }
      toast(`Imported ${plural(r.saved, 'line')}.`);
      close();
    });

    return h('div', { class: 'stack' },
      h('ol', { class: 'plain-list' },
        step('Download the template.'),
        step('Fill one line per row in Excel. Tab is Instructions, Settlements or Suggestions; Status is Not started, In progress or Done; Assign to must be the email of you or someone on your People list.'),
        step('Header is the short title shown in the list; Description holds the details. Fill at least one.'),
        step('Type phone numbers with + and spaces, e.g. +974 5555 1234, so Excel keeps them.'),
        step('Save as "CSV UTF-8 (Comma delimited)".'),
        step('Choose the file here.')),
      h('p', { class: 'note' }, 'To hide lines, import them first, then use Select → Hide.'),
      h('a', { class: 'btn btn-secondary', href: 'import-template.csv?v=14', download: 'import-template.csv' }, 'Download template'),
      h('label', { class: 'field' }, h('span', { class: 'label' }, 'CSV file'), file),
      err,
      preview,
      progress,
      h('div', { class: 'sheet-actions' }, h('button', { class: 'btn btn-ghost', type: 'button', onClick: close }, 'Cancel'), importBtn));
  });
}

async function doUnhide(c, lines) {
  try {
    toast('Unhiding…');
    const r = await c.applyUnhide(lines);
    endSelect(c);
    let msg = r.done ? `Unhidden in ${plural(r.done, 'line')}.` : 'Nothing to unhide in the selected lines.';
    if (r.skipped) msg += ` ${plural(r.skipped, 'line')} skipped — the password didn't open ${r.skipped === 1 ? 'it' : 'them'}.`;
    toast(msg);
    if (r.done) c.afterEdit(`unhid ${r.done === 1 ? 'a line' : r.done + ' lines'}`, r.done === 1 ? lines[0].id : '');
  } catch (e) { toastError(e); }
}

/* =====================================================================
   Line details
   ===================================================================== */
export function lineScreen(root, c, lineId) {
  mount(root, c, (el) => {
    const header = h('div');
    const lineBox = h('div');
    const statusBox = h('div');
    const commentsBox = h('div', { class: 'comments', 'aria-live': 'polite' });
    let comments = [];
    let commentsReady = false;
    const line = () => c.lines.find((l) => l.id === lineId);

    const drawHeader = () => {
      const l = line();
      header.replaceChildren(topBar({ back: `#/will/${c.w}?tab=${(l && l.tab) || 'instructions'}`, title: l ? TAB_LABEL[l.tab] || 'Line' : 'Line', sub: c.title }));
    };

    const drawLine = () => {
      const l = line();
      if (!l) {
        lineBox.replaceChildren(h('div', { class: 'card' }, h('p', {}, 'This line was deleted.'),
          h('button', { class: 'btn btn-primary', type: 'button', onClick: () => go(`#/will/${c.w}`) }, 'Back to the will')));
        return;
      }
      const v = c.viewOf(l);
      const parts = [readOnlyBanner(c), h('div', { class: 'card line-detail' }, lineBody(c, l, v, true), metaChips(l, v), hiddenChips(c, l, v))];
      if (c.canWrite) {
        parts.push(h('div', { class: 'btn-row' }, h('button', { class: 'btn btn-secondary', type: 'button', onClick: () => go(`#/will/${c.w}/edit/${l.id}`) }, 'Edit line')));
      }
      lineBox.replaceChildren(...parts.filter(Boolean));
    };

    // Last on the page, below the comments: the segmented control when allowed, else the status read-only.
    const drawStatus = () => {
      const l = line();
      if (!l) { statusBox.replaceChildren(); return; }
      const canStatus = !c.readOnly && (c.canEdit || c.assignCat(c.viewOf(l)) === 'me');
      statusBox.replaceChildren(h('div', { class: 'card' }, h('h2', { class: 'card-title' }, 'Status'),
        canStatus
          ? h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Status' },
            Object.keys(STATUS_LABEL).map((s) => h('button', {
              class: 'seg' + (l.status === s ? ' active' : ''), type: 'button', role: 'radio', 'aria-checked': String(l.status === s),
              onClick: async (e) => {
                if (l.status === s) return;
                try { await busy(e.currentTarget, null, () => c.setStatus(l, s)); toast(`Marked as ${STATUS_LABEL[s]}.`); } catch (err) { toastError(err); }
              }
            }, STATUS_LABEL[s])))
          : h('div', { class: 'chips' }, statusChip(l)),
        l.statusByName ? h('p', { class: 'muted small' }, `Status set by ${l.statusByName}${l.statusAt ? ' · ' + fmtTime(l.statusAt) : ''}`) : null));
    };

    const drawComments = () => {
      const l = line();
      if (!commentsReady) { commentsBox.replaceChildren(h('p', { class: 'muted' }, 'Loading comments…')); return; }
      if (!comments.length) { commentsBox.replaceChildren(h('p', { class: 'muted' }, 'No comments yet.')); return; }
      commentsBox.replaceChildren(...comments.map((cm) => h('div', { class: 'comment' },
        h('div', { class: 'comment-head' },
          h('strong', {}, cm.authorName || cm.authorEmail),
          h('span', { class: 'muted small' }, fmtTime(cm.at)),
          !c.readOnly && (c.canEdit || cm.authorEmail === session.myEmail) && l ? h('button', { class: 'link-btn danger', type: 'button', onClick: async (e) => {
            const btn = e.currentTarget;
            const ok = await confirmSheet({ title: 'Delete this comment?', ok: 'Delete', danger: true });
            if (!ok) return;
            try { await busy(btn, null, () => c.deleteComment(l, cm.id)); toast('Comment deleted.'); } catch (err) { toastError(err); }
          } }, 'Delete') : null),
        h('p', { class: 'comment-text' }, cm.text))));
    };

    const ta = h('textarea', { class: 'input', rows: '3', maxlength: '2000', placeholder: 'Write a comment…', 'aria-label': 'Write a comment' });
    const notifyCb = h('input', { type: 'checkbox', checked: true });
    const sendBtn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Send');
    const composer = h('form', { class: 'card composer' }, ta,
      h('div', { class: 'composer-row' },
        c.isOwner ? h('span') : h('label', { class: 'check inline' }, notifyCb, h('span', {}, `Notify ${c.ownerFirst}`)),
        sendBtn));
    composer.addEventListener('submit', async (e) => {
      e.preventDefault();
      const l = line();
      const text = ta.value.trim();
      if (!l || !text) return;
      try {
        await busy(sendBtn, 'Sending…', () => c.addComment(l, text, !c.isOwner && notifyCb.checked));
        ta.value = '';
        toast('Comment added.');
      } catch (err) { toastError(err); }
    });

    el.append(header, h('main', { class: 'page' }, lineBox, h('h2', { class: 'section-title' }, icon('comment'), 'Comments'), commentsBox, c.readOnly ? null : composer, statusBox));
    drawHeader(); drawLine(); drawComments(); drawStatus();

    const unsub = onSnapshot(query(collection(db, 'wills', c.w, 'lines', lineId, 'comments'), orderBy('at')), (s) => {
      comments = s.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }));
      commentsReady = true;
      drawComments();
    }, (e) => { console.warn(e); commentsReady = true; drawComments(); });

    return {
      update: () => { drawHeader(); drawLine(); drawComments(); drawStatus(); },
      destroy: () => unsub()
    };
  });
}

/* =====================================================================
   Add / Edit line
   ===================================================================== */
export function editScreen(root, c, lineId, tabParam) {
  mount(root, c, (el) => {
    const isNew = lineId === 'new';
    if (!c.canWrite) {
      el.append(messageCard("You can't edit this will", c.readOnly ? READ_ONLY_TEXT : 'Only the owner and co-wills can add or change lines.',
        h('button', { class: 'btn btn-primary', type: 'button', onClick: () => go(`#/will/${c.w}`) }, 'Back')));
      return {};
    }
    const known = isNew ? null : c.lines.find((l) => l.id === lineId);
    if (!isNew && !known) {
      el.append(messageCard('Line not found', 'It may have been deleted.', h('button', { class: 'btn btn-primary', type: 'button', onClick: () => go(`#/will/${c.w}`) }, 'Back')));
      return {};
    }
    const backHash = isNew ? `#/will/${c.w}?tab=${TABS.includes(tabParam) ? tabParam : 'instructions'}` : `#/will/${c.w}/line/${lineId}`;
    el.append(topBar({ back: backHash, title: isNew ? 'Add line' : 'Edit line', sub: c.title }));
    const body = h('main', { class: 'page' }, loadingView());
    el.append(body);
    let alive = true;
    const load = async () => {
      body.replaceChildren(loadingView());
      try {
        let line = null;
        let base = null;
        let vals = payloadFor('line', {});
        if (!isNew) {
          // Fresh server copy: the form's hidden/updatedAt baseline for the stale-write check in saveLine.
          const snap = await getDoc(c.lineRef(lineId));
          if (!snap.exists()) throw friendlyError('This line was deleted by someone else.');
          line = { id: snap.id, ...snap.data() };
          base = { hidden: line.hidden || {}, updatedAt: toMillis(line.updatedAt) };
          vals = await c.fullValues(line);
        }
        if (!alive) return;
        body.replaceChildren(buildEditForm(c, line, vals, tabParam, backHash, base));
      } catch (e) {
        if (!alive) return;
        toastError(e);
        body.replaceChildren(messageCard("Couldn't open this line for editing", errMsgText(e),
          [h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => go(backHash) }, 'Back'),
            h('button', { class: 'btn btn-primary', type: 'button', onClick: load }, 'Try again')]));
      }
    };
    load();
    return { destroy: () => { alive = false; } };
  });
}

function errMsgText(e) {
  return e && e.friendly ? e.message : "Couldn't load the hidden parts of this line. Check your connection and try again.";
}

function buildEditForm(c, line, vals, tabParam, backHash, base) {
  let tab = line ? (TABS.includes(line.tab) ? line.tab : 'instructions') : (TABS.includes(tabParam) ? tabParam : 'instructions');
  let kind = line ? (line.kind || 'mandatory') : 'mandatory';
  const tabSeg = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Tab' });
  const kindSeg = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Type' });
  const kindField = h('div', { class: 'field' }, h('span', { class: 'label' }, 'Type'), kindSeg);
  let direction = tagFor('settlements', vals.direction);
  const tagSeg = h('div', { class: 'segmented wrap', role: 'radiogroup', 'aria-label': 'Tag' });
  const tagField = h('div', { class: 'field' }, h('span', { class: 'label' }, 'Tag'), tagSeg);
  const drawSegs = () => {
    tabSeg.replaceChildren(...TABS.map((t) => h('button', { class: 'seg' + (t === tab ? ' active' : ''), type: 'button', role: 'radio', 'aria-checked': String(t === tab), onClick: () => { tab = t; drawSegs(); } }, TAB_LABEL[t])));
    kindSeg.replaceChildren(...[['mandatory', 'Mandatory'], ['optional', 'Optional']].map(([k, label]) => h('button', { class: 'seg' + (k === kind ? ' active' : ''), type: 'button', role: 'radio', 'aria-checked': String(k === kind), onClick: () => { kind = k; drawSegs(); } }, label)));
    tagSeg.replaceChildren(...[['', 'None'], ...TAG_VALUES.map((d) => [d, TAG_LABEL[d]])].map(([d, label]) => h('button', { class: 'seg' + (d === direction ? ' active' : ''), type: 'button', role: 'radio', 'aria-checked': String(d === direction), onClick: () => { direction = d; drawSegs(); } }, label)));
    kindField.hidden = tab !== 'settlements';
    tagField.hidden = tab !== 'settlements';
  };
  drawSegs();

  const title = h('input', { class: 'input', type: 'text', maxlength: '200', value: vals.title, autocomplete: 'off', placeholder: 'Short title shown in the list' });
  const text = h('textarea', { class: 'input', rows: '5', maxlength: '5000', value: vals.text, placeholder: 'Details' });
  const cName = h('input', { class: 'input', type: 'text', maxlength: '200', value: vals.contactName, autocomplete: 'off', placeholder: 'e.g. Ahmed (lawyer)' });
  const cNum = h('input', { class: 'input', type: 'tel', maxlength: '100', value: vals.contactNumber, autocomplete: 'off', placeholder: 'e.g. +974 5555 1234' });
  const people = c.accessPeople();
  const assign = h('select', { class: 'input', value: vals.assigneeEmail },
    h('option', { value: '' }, 'Unassigned'),
    people.map((p) => h('option', { value: p.email }, `${p.name}${p.email === session.myEmail ? ' (you)' : ''}${p.name !== p.email ? ' — ' + p.email : ''}`)),
    vals.assigneeEmail && !people.some((p) => p.email === vals.assigneeEmail) ? h('option', { value: vals.assigneeEmail }, `${vals.assigneeName || vals.assigneeEmail} (no longer has access)`) : null);
  const status = h('select', { class: 'input', value: line ? line.status : 'not_started' },
    Object.keys(STATUS_LABEL).map((s) => h('option', { value: s }, STATUS_LABEL[s])));
  const field = (label, input, hint) => h('label', { class: 'field' }, h('span', { class: 'label' }, label), input, hint ? h('span', { class: 'muted small' }, hint) : null);

  const H = line ? line.hidden || {} : {};
  const hp = line ? hiddenParts(line) : [];
  const hiddenNote = hp.length ? h('div', { class: 'note' }, icon('lock'),
    h('span', {}, `Hidden here: ${hp.map((p) => `${p === 'line' ? 'whole line' : p === 'contact' ? 'contact' : 'assignment'} (${MODE_INFO[H[p]].short})`).join(', ')}. Your changes stay hidden the same way. To change how it is hidden, use Select → Hide… or Unhide on the will screen.`)) : null;

  const err = h('p', { class: 'field-error', role: 'alert' });
  const saveBtn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save');
  const form = h('form', { class: 'stack' },
    hiddenNote,
    h('div', { class: 'field' }, h('span', { class: 'label' }, 'Tab'), tabSeg),
    kindField,
    tagField,
    field('Header', title),
    field('Description', text),
    field('Contact name', cName),
    field('Contact number', cNum),
    canPickContact() ? contactPickButton(cName, cNum) : null,
    field('Assign to', assign),
    field('Status', status),
    err,
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => go(backHash) }, 'Cancel'),
      saveBtn));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    const ti = title.value.trim();
    const t = text.value.trim();
    if (!ti && !t) { err.textContent = 'Write a header or a description.'; title.focus(); return; }
    const person = people.find((p) => p.email === assign.value);
    const data = {
      tab, kind, direction,
      title: ti,
      text: t,
      contactName: cName.value.trim(),
      contactNumber: cNum.value.trim(),
      assigneeEmail: assign.value || '',
      assigneeName: assign.value ? (person ? person.name : (vals.assigneeName || assign.value)) : '',
      status: status.value
    };
    try {
      const r = await busy(saveBtn, 'Saving…', () => c.saveLine(line, data, base));
      toast(line ? 'Line saved.' : 'Line added.');
      const verb = line ? `edited a line` : 'added a line';
      c.afterEdit(verb, r.id);
      if (r.assigneeChanged && r.assignmentPublic && data.assigneeEmail !== session.myEmail) {
        notify(data.assigneeEmail, c.notifyData('assigned', `${session.myName} assigned a line to you in ${c.willNameFor(data.assigneeEmail)}.`, r.id));
      }
      go(line ? `#/will/${c.w}/line/${r.id}` : `#/will/${c.w}?tab=${tab}`);
    } catch (ex) { toastError(ex); }
  });

  const wrap = h('div', {}, h('div', { class: 'card' }, form));
  if (line) {
    const delBtn = h('button', { class: 'btn btn-danger-ghost', type: 'button' }, 'Delete line');
    delBtn.addEventListener('click', async () => {
      const ok = await confirmSheet({ title: 'Delete this line?', text: 'The line, its hidden parts and its comments will be removed. This cannot be undone.', ok: 'Delete', danger: true });
      if (!ok) return;
      try {
        await busy(delBtn, 'Deleting…', () => c.deleteLine(line));
        toast('Line deleted.');
        c.afterEdit('deleted a line', '');
        go(`#/will/${c.w}?tab=${line.tab}`);
      } catch (ex) { toastError(ex); }
    });
    wrap.append(h('div', { class: 'btn-row center' }, delBtn));
  }
  return wrap;
}

// Only rendered where the Contact Picker API exists (see canPickContact). Reads one contact's name and phone numbers.
function contactPickButton(cName, cNum) {
  const btn = h('button', { class: 'btn btn-secondary', type: 'button' }, icon('person'), 'Pick from contacts');
  let picking = false;
  const fill = (name, num) => {
    const changed = [];
    if (name && cName.value !== name) { cName.value = name; changed.push(cName); }
    if (num != null && cNum.value !== num) { cNum.value = num; changed.push(cNum); }
    changed.forEach((el) => el.dispatchEvent(new Event('input', { bubbles: true })));
  };
  btn.addEventListener('click', async () => {
    if (picking) return;
    picking = true;
    btn.disabled = true;
    let picked = null;
    try {
      // select() needs the tap's user activation, so nothing is awaited before it.
      picked = extractContact(await navigator.contacts.select(['name', 'tel'], { multiple: false }));
    } catch (e) {
      console.warn(e);
      toast("Couldn't open your contacts. Type the contact instead.", 'error');
      return;
    } finally {
      picking = false;
      btn.disabled = false;
    }
    if (!picked || !btn.isConnected) return;
    const { name, numbers } = picked;
    if (!numbers.length) {
      if (name) fill(name, null);
      toast('This contact has no phone number.');
    } else if (numbers.length === 1) {
      fill(name, numbers[0]);
    } else {
      openSheet('Choose a number', (close) => h('div', { class: 'stack' },
        name ? h('p', { class: 'sheet-text' }, name) : null,
        numbers.map((n) => h('button', { class: 'btn btn-secondary', type: 'button', onClick: () => { fill(name, n); close(); } }, n)),
        h('div', { class: 'sheet-actions' }, h('button', { class: 'btn btn-ghost', type: 'button', onClick: close }, 'Cancel'))));
    }
  });
  return btn;
}

/* =====================================================================
   People & unlock
   ===================================================================== */
export function peopleScreen(root, c) {
  mount(root, c, (el) => {
    if (!c.canEdit) {
      el.append(messageCard('Only the owner can manage people', null, h('button', { class: 'btn btn-primary', type: 'button', onClick: () => go(`#/will/${c.w}`) }, 'Back')));
      return {};
    }
    el.append(topBar({ back: `#/will/${c.w}`, title: 'People & unlock', sub: c.title }));
    const page = h('main', { class: 'page' });
    el.append(page);
    if (c.readOnly) page.append(readOnlyBanner(c));
    else if (c.isOwner) page.append(inviteCard(c));
    const listBox = h('div');
    const unlockBox = h('div');
    page.append(listBox, unlockBox);
    const draw = () => {
      listBox.replaceChildren(...peopleList(c));
      unlockBox.replaceChildren(unlockCard(c));
    };
    draw();
    return { update: draw };
  });
}

function inviteCard(c) {
  const email = h('input', { class: 'input', type: 'email', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'name@gmail.com', inputmode: 'email' });
  const role = h('select', { class: 'input', value: 'viewer' },
    h('option', { value: 'viewer' }, ROLE_LABEL.viewer),
    h('option', { value: 'cowill' }, ROLE_LABEL.cowill));
  const err = h('p', { class: 'field-error', role: 'alert' });
  const btn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Invite');
  const form = h('form', { class: 'card stack' },
    h('h2', { class: 'card-title' }, 'Invite someone'),
    h('label', { class: 'field' }, h('span', { class: 'label' }, "Friend's Google email"), email),
    h('label', { class: 'field' }, h('span', { class: 'label' }, 'Access'), role),
    err,
    btn,
    h('p', { class: 'muted small' }, 'No email is sent. Tell them to sign in to Will Keeper with this Google account.'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    const em = cleanEmail(email.value);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) { err.textContent = 'Enter a valid email address.'; return; }
    if (em === session.myEmail) { err.textContent = "That's your own email."; return; }
    if (c.people.some((p) => p.email === em)) { err.textContent = 'This person already has access.'; return; }
    try {
      await busy(btn, 'Inviting…', () => c.invite(em, role.value));
      email.value = '';
      toast(`Invited ${em}. Tell them to sign in to Will Keeper with this Google account.`);
    } catch (ex) { toastError(ex); }
  });
  return form;
}

function peopleList(c) {
  const out = [];
  const trustedCount = c.people.filter((p) => p.trusted).length;
  if (trustedCount < NEEDED) {
    out.push(h('div', { class: 'banner warn' }, h('p', {}, `Pick at least ${NEEDED} trusted people, or the will can never unlock.`)));
  }
  out.push(h('h2', { class: 'section-title' }, icon('people'), `People with access (${c.people.length})`));
  if (!c.people.length) {
    out.push(emptyState('No one has access yet.', c.isOwner && !c.readOnly ? 'Invite your family or friends above by their Google email.' : null));
    return out;
  }
  c.people.forEach((p) => {
    const conf = c.confirmations.find((x) => x.id === p.email);
    const head = h('div', { class: 'person-head' },
      h('div', { class: 'person-names' },
        h('strong', {}, p.name || p.email),
        p.name ? h('span', { class: 'muted small' }, p.email) : h('span', { class: 'muted small' }, "Hasn't opened the will yet")),
      chip(ROLE_LABEL[p.role] || p.role, ROLE_CHIP[p.role]));
    const card = h('div', { class: 'card person' }, head);
    if (conf) card.append(h('p', { class: 'small attn-text' }, `Confirmed passing · ${fmtTime(conf.at)}`));
    if (c.isOwner && !c.readOnly) {
      const trustCb = h('input', { type: 'checkbox', class: 'switch', checked: !!p.trusted, 'aria-label': `Trusted to confirm: ${p.name || p.email}` });
      trustCb.addEventListener('change', async () => {
        trustCb.disabled = true;
        try { await c.setTrusted(p, trustCb.checked); toast(trustCb.checked ? 'Marked as trusted to confirm.' : 'No longer trusted to confirm.'); }
        catch (ex) { trustCb.checked = !trustCb.checked; toastError(ex); }
        finally { trustCb.disabled = false; }
      });
      const roleSel = h('select', { class: 'input input-small', value: p.role, 'aria-label': 'Change role' },
        h('option', { value: 'viewer' }, ROLE_LABEL.viewer), h('option', { value: 'cowill' }, ROLE_LABEL.cowill));
      roleSel.addEventListener('change', async () => {
        roleSel.disabled = true;
        try { await c.setRole(p, roleSel.value); toast('Access updated.'); }
        catch (ex) { roleSel.value = p.role; toastError(ex); }
        finally { roleSel.disabled = false; }
      });
      const rm = h('button', { class: 'btn btn-small btn-danger-ghost', type: 'button' }, 'Remove');
      rm.addEventListener('click', async () => {
        const ok = await confirmSheet({ title: `Remove ${p.name || p.email}?`, text: 'They will no longer see your will. Their passing confirmation, if any, is removed too.', ok: 'Remove', danger: true });
        if (!ok) return;
        try { await busy(rm, 'Removing…', () => c.removePerson(p)); toast('Removed.'); } catch (ex) { toastError(ex); }
      });
      card.append(
        h('label', { class: 'check switch-row' }, h('span', {}, 'Trusted to confirm'), trustCb),
        h('div', { class: 'person-actions' }, roleSel, rm));
    } else if (p.trusted) {
      card.append(h('p', { class: 'small muted' }, 'Trusted to confirm'));
    }
    out.push(card);
  });
  return out;
}

function unlockCard(c) {
  const trusted = c.people.filter((p) => p.trusted);
  const n = c.confirmations.length;
  return h('div', { class: 'card stack' },
    h('h2', { class: 'card-title' }, icon('hourglass'), 'Unlock after passing'),
    h('p', { class: 'muted' }, `When ${NEEDED} trusted people confirm ${c.isOwner ? 'your' : c.ownerFirst + "'s"} passing, everything hidden unlocks for everyone with access — including "After death" and password lines. ${c.isOwner ? 'If someone confirms by mistake, tap "I\'m alive" to reset.' : ''}`),
    h('p', {}, h('strong', {}, 'Trusted to confirm: '), trusted.length ? trusted.map((p) => p.name || p.email).join(', ') : 'No one yet'),
    h('p', {}, h('strong', {}, `${Math.min(n, NEEDED)} of ${NEEDED} confirmed`), c.unlocked ? ` · Unlocked on ${fmtDate(c.will.unlockedAt)}` : ''),
    h('div', { class: 'progress', 'aria-hidden': 'true' }, h('span', { style: `width:${Math.round((Math.min(n, NEEDED) / NEEDED) * 100)}%` })),
    n ? h('ul', { class: 'plain-list' }, c.confirmations.map((x) => h('li', {}, `${x.name || x.email || x.id} · ${fmtTime(x.at)}`))) : null,
    c.isOwner && !c.readOnly && (n || c.unlocked) ? h('button', { class: 'btn btn-attn', type: 'button', onClick: () => imAlive(c.w) }, "I'm alive — reset and lock again") : null);
}

/* =====================================================================
   Access log (owner)
   ===================================================================== */
const LOG_LABEL = {
  opened: 'Opened the will', revealed: 'Revealed', commented: 'Commented', status: 'Changed a status',
  edited: 'Edited', confirmed: 'Confirmed passing', withdrew: 'Withdrew confirmation', unlocked: 'Unlocked the will', reset: "I'm alive — reset"
};
const LOG_GROUPS = [
  ['all', 'All', null], ['visits', 'Visits', ['opened']], ['reveals', 'Reveals', ['revealed']],
  ['comments', 'Comments', ['commented']], ['changes', 'Changes', ['edited', 'status']],
  ['confirm', 'Confirmations', ['confirmed', 'withdrew', 'unlocked', 'reset']]
];

export function logScreen(root, c) {
  mount(root, c, (el) => {
    if (!c.isOwner) {
      el.append(messageCard('Only the owner can see the access log', null, h('button', { class: 'btn btn-primary', type: 'button', onClick: () => go(`#/will/${c.w}`) }, 'Back')));
      return {};
    }
    el.append(topBar({ back: `#/will/${c.w}`, title: 'Access log', sub: 'Who opened, revealed, commented or changed what' }));
    const page = h('main', { class: 'page' }, loadingView());
    el.append(page);
    let entries = [];
    let group = 'all';
    const draw = () => {
      const g = LOG_GROUPS.find((x) => x[0] === group);
      const rows = g[2] ? entries.filter((x) => g[2].includes(x.action)) : entries;
      page.replaceChildren(
        h('div', { class: 'filters', role: 'group', 'aria-label': 'Filter log' }, LOG_GROUPS.map(([k, label]) =>
          h('button', { class: 'filter-chip' + (group === k ? ' active' : ''), type: 'button', 'aria-pressed': String(group === k), onClick: () => { group = k; draw(); } }, label))),
        rows.length
          ? h('div', { class: 'card table-card' }, h('table', { class: 'log-table' },
            h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Who'), h('th', { scope: 'col' }, 'What'), h('th', { scope: 'col' }, 'When'))),
            h('tbody', {}, rows.map((x) => h('tr', {},
              h('td', {}, h('div', {}, x.name || x.email), x.name ? h('div', { class: 'muted small' }, x.email) : null),
              h('td', {}, h('div', {}, LOG_LABEL[x.action] || x.action), x.detail && x.detail !== LOG_LABEL[x.action] ? h('div', { class: 'muted small' }, x.detail) : null),
              h('td', { class: 'nowrap small' }, fmtTime(x.at)))))))
          : emptyState('Nothing logged here yet.', 'Visits, reveals, comments and confirmations by the people you invite appear here.'),
        h('p', { class: 'muted small center' }, 'Showing the latest 300 entries.'));
    };
    getDocs(query(collection(db, 'wills', c.w, 'log'), orderBy('at', 'desc'), limit(300)))
      .then((s) => { entries = s.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) })); draw(); })
      .catch((e) => { page.replaceChildren(messageCard("Couldn't load the log", null)); toastError(e); });
    return {};
  });
}

/* =====================================================================
   Passwords & secrets (owner; everyone with access once unlocked)
   No notifications, log entries or will-doc updates: nothing about this
   section may be visible to a co-will before the will unlocks.
   ===================================================================== */
const SECRET_MAX = { title: 200, username: 320, secret: 2000, notes: 5000 };
const MASK = '••••••••';

export function secretsScreen(root, c) {
  mount(root, c, (el) => {
    let unsub = null;
    let entries = null;
    let failed = false;
    const shown = new Set();
    const allowed = () => c.isOwner || c.unlocked;
    const stopListening = () => { if (unsub) { unsub(); unsub = null; } };
    const listen = () => {
      if (unsub) return;
      failed = false;
      unsub = onSnapshot(query(collection(db, 'wills', c.w, 'secrets'), orderBy('order', 'asc')), (s) => {
        entries = s.docs.map((d) => ({ id: d.id, ...d.data() }));
        draw();
      }, (e) => {
        console.warn(e);
        unsub = null;
        entries = null;
        failed = true;
        draw();
      });
    };
    const draw = () => {
      if (!allowed()) {
        stopListening();
        entries = null;
        failed = false;
        shown.clear();
        el.replaceChildren(messageCard('Passwords & secrets', 'This section opens only after the will is unlocked.',
          h('button', { class: 'btn btn-primary', type: 'button', onClick: () => go(`#/will/${c.w}`) }, 'Back')));
        return;
      }
      if (!failed) listen();
      const y = window.scrollY;
      const canAdd = c.isOwner && c.canWrite;
      const page = h('main', { class: 'page' + (canAdd ? ' with-tabs' : '') },
        c.isOwner
          ? h('div', { class: 'note' }, icon('lock'), h('span', {}, `Only you can see this section. Your co-will and the people you invite can't see it until ${NEEDED} trusted people confirm your passing.`))
          : h('div', { class: 'note' }, icon('key'), h('span', {}, `This section unlocked after ${NEEDED} trusted people confirmed ${c.ownerFirst}'s passing.`)),
        readOnlyBanner(c),
        failed
          ? h('div', { class: 'banner warn', role: 'alert' }, h('p', {}, "Couldn't load this section. Check your internet connection and try again."),
            h('button', { class: 'btn btn-primary', type: 'button', onClick: () => { failed = false; draw(); } }, 'Try again'))
          : entries === null ? loadingView()
            : !entries.length ? emptyState(canAdd ? 'Nothing saved yet. Tap + to add a password or secret.' : 'Nothing saved yet.')
              : h('div', { class: 'list' }, entries.map((x) => secretCard(c, x, shown, canAdd))));
      el.replaceChildren(...[
        topBar({ back: `#/will/${c.w}`, title: 'Passwords & secrets', sub: c.title }),
        page,
        canAdd ? h('button', { class: 'fab', type: 'button', 'aria-label': 'Add a password or secret', onClick: () => secretSheet(c, null) }, icon('plus')) : null
      ].filter(Boolean));
      window.scrollTo(0, y);
    };
    draw();
    return { update: draw, destroy: stopListening };
  });
}

function secretCard(c, x, shown, canAdd) {
  const title = String(x.title || '');
  const value = h('span', { class: 'row-text' });
  const label = h('span');
  const toggle = h('button', { class: 'btn btn-small btn-ghost', type: 'button', onClick: () => {
    if (shown.has(x.id)) shown.delete(x.id); else shown.add(x.id);
    paint();
  } }, icon('eye'), label);
  const paint = () => {
    const open = shown.has(x.id);
    value.textContent = open ? x.secret : MASK;
    label.textContent = open ? 'Hide' : 'Show';
    toggle.setAttribute('aria-pressed', String(open));
    toggle.setAttribute('aria-label', `${open ? 'Hide' : 'Show'} secret: ${title}`);
  };
  paint();
  return h('div', { class: 'card stack' },
    h('div', { class: 'person-head' },
      h('strong', { class: 'row-text' }, title),
      canAdd ? h('button', { class: 'btn btn-small btn-secondary', type: 'button', 'aria-label': `Edit ${title}`, onClick: () => secretSheet(c, x) }, 'Edit') : null),
    x.username ? h('div', { class: 'row' }, icon('person'), h('span', { class: 'row-text' }, x.username)) : null,
    x.secret ? h('div', { class: 'row' }, icon('key'), value, toggle) : null,
    x.notes ? h('p', { class: 'comment-text muted small' }, x.notes) : null);
}

function secretSheet(c, x) {
  openSheet(x ? 'Edit password or secret' : 'Add a password or secret', (close) => {
    const noAuto = { autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' };
    const title = h('input', { class: 'input', type: 'text', maxlength: String(SECRET_MAX.title), value: x ? x.title || '' : '', placeholder: 'e.g. Bank app, phone PIN, email' });
    const username = h('input', { class: 'input', type: 'text', maxlength: String(SECRET_MAX.username), value: x ? x.username || '' : '', ...noAuto });
    const secret = h('input', { class: 'input', type: 'text', maxlength: String(SECRET_MAX.secret), value: x ? x.secret || '' : '', ...noAuto });
    const notes = h('textarea', { class: 'input', rows: '4', maxlength: String(SECRET_MAX.notes), value: x ? x.notes || '' : '' });
    const field = (label, input) => h('label', { class: 'field' }, h('span', { class: 'label' }, label), input);
    const err = h('p', { class: 'field-error', role: 'alert' });
    const saveBtn = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save');
    const delBtn = x ? h('button', { class: 'btn btn-danger-ghost', type: 'button' }, 'Delete') : null;
    const form = h('form', { class: 'stack' },
      field("What it's for", title),
      field('Username or email', username),
      field('Password, PIN or secret', secret),
      field('Notes', notes),
      err,
      h('div', { class: 'sheet-actions' },
        h('button', { class: 'btn btn-ghost', type: 'button', onClick: close }, 'Cancel'),
        saveBtn),
      delBtn);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      const data = {
        title: title.value.trim(),
        username: username.value.trim(),
        secret: secret.value,
        notes: notes.value.trim()
      };
      if (!data.title) { err.textContent = "Enter what it's for."; title.focus(); return; }
      try {
        await busy(saveBtn, 'Saving…', () => (x
          ? updateDoc(doc(db, 'wills', c.w, 'secrets', x.id), { ...data, updatedAt: serverTimestamp() })
          : setDoc(doc(collection(db, 'wills', c.w, 'secrets')), { ...data, order: Date.now(), createdAt: serverTimestamp(), updatedAt: serverTimestamp() })));
        close();
        toast('Saved.');
      } catch (ex) { toastError(ex); }
    });
    if (delBtn) {
      delBtn.addEventListener('click', async () => {
        const ok = await confirmSheet({ title: `Delete "${x.title}"?`, text: 'This password or secret will be permanently deleted.', ok: 'Delete', danger: true });
        if (!ok) return;
        try {
          await busy(delBtn, 'Deleting…', () => deleteDoc(doc(db, 'wills', c.w, 'secrets', x.id)));
          close();
          toast('Password or secret deleted.');
        } catch (ex) { toastError(ex); }
      });
    }
    return form;
  });
}
