// CSV import of will lines: decoding, parsing and validation. Pure functions, no DOM and no Firebase.

export const TEMPLATE_HEADER = ['Tab', 'Header', 'Description', 'Contact name', 'Contact number', 'Assign to (email)', 'Status'];
export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_IMPORT_ROWS = 500;
// Same limits as validLine in firestore.rules.
export const LIMITS = { title: 200, text: 5000, contactName: 200, contactNumber: 100, assigneeEmail: 320 };
export const DECODE_WARNING = 'Some letters may be wrong. Save as CSV UTF-8 next time.';
export const BAD_HEADER = "This doesn't look like the Will Keeper template";

const FIELD_BY_HEADER = {
  'tab': 'tab',
  'header': 'title',
  'heading': 'title',
  'title': 'title',
  'description': 'text',
  'line text': 'text',
  'contact name': 'contactName',
  'contact number': 'contactNumber',
  'assign to (email)': 'assignee',
  'status': 'status'
};
const TAB_BY_NAME = {
  instructions: 'instructions', instruction: 'instructions',
  settlements: 'settlements', settlement: 'settlements',
  suggestions: 'suggestions', suggestion: 'suggestions'
};
const STATUS_BY_NAME = { 'not started': 'not_started', 'in progress': 'in_progress', 'done': 'done' };
const EXAMPLE = '[example]';

const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();

// bytes: Uint8Array. UTF-8 (BOM stripped) when valid, else windows-1252 with a warning.
export function decodeCsvBytes(bytes) {
  let b = bytes;
  if (b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) b = b.subarray(3);
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(b), warning: '' };
  } catch (e) {
    return { text: new TextDecoder('windows-1252').decode(b), warning: DECODE_WARNING };
  }
}

// Picks comma, semicolon or tab: whichever appears most in the header line (outside quotes).
export function detectDelimiter(text) {
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let q = false;
  for (const ch of text) {
    if (ch === '"') q = !q;
    else if (!q && (ch === '\n' || ch === '\r')) break;
    else if (!q && ch in counts) counts[ch]++;
  }
  return Object.keys(counts).reduce((a, k) => (counts[k] > counts[a] ? k : a), ',');
}

// RFC 4180-style parser: quoted fields with delimiters, doubled quotes and line breaks; CRLF or LF.
export function parseCsv(text, delim) {
  const s = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let field = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(field); field = ''; }
    else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// text: decoded file. opts.existing: [{ tab, title, text }] visible lines; opts.assignees: [{ email, name }] (owner + People).
export function planImport(text, { existing = [], assignees = [] } = {}) {
  const rows = parseCsv(text, detectDelimiter(text));
  const out = { error: '', lines: [], skipped: [], warnings: [], examples: 0, duplicates: 0, byTab: { instructions: 0, settlements: 0, suggestions: 0 } };
  if (!rows.length) { out.error = BAD_HEADER; return out; }
  const col = {};
  rows[0].forEach((hd, i) => {
    const f = FIELD_BY_HEADER[norm(hd)];
    if (f && col[f] === undefined) col[f] = i;
  });
  if (col.text === undefined && col.title === undefined) { out.error = BAD_HEADER; return out; }

  const people = new Map(assignees.map((p) => [norm(p.email), p]));
  const key = (tab, title, text) => `${tab}\u0000${title}\u0000${text}`;
  const seen = new Set(existing.map((l) => key(l.tab, String(l.title || '').trim(), String(l.text || '').trim())));
  for (let r = 1; r < rows.length; r++) {
    const rowNo = r + 1;
    const cell = (f) => (col[f] === undefined ? '' : String(rows[r][col[f]] ?? '').trim());
    if (rows[r].every((v) => String(v).trim() === '')) continue;
    const v = {
      title: cell('title'), text: cell('text'), contactName: cell('contactName'), contactNumber: cell('contactNumber'),
      assignee: cell('assignee'), tab: cell('tab'), status: cell('status')
    };
    if (v.title.toLowerCase().startsWith(EXAMPLE) || v.text.toLowerCase().startsWith(EXAMPLE)) { out.examples++; out.skipped.push({ row: rowNo, reason: 'Example row' }); continue; }
    const problems = [];
    if (!v.title && !v.text) problems.push('Header and Description are both empty');
    const tab = v.tab === '' ? 'instructions' : TAB_BY_NAME[norm(v.tab)];
    if (!tab) problems.push(`Unknown tab "${v.tab}" (use Instructions, Settlements or Suggestions)`);
    const status = v.status === '' ? 'not_started' : STATUS_BY_NAME[norm(v.status).replace(/[_-]/g, ' ')];
    if (!status) problems.push(`Unknown status "${v.status}" (use Not started, In progress or Done)`);
    if (v.title.length > LIMITS.title) problems.push(`Header is longer than ${LIMITS.title} characters`);
    if (v.text.length > LIMITS.text) problems.push(`Description is longer than ${LIMITS.text} characters`);
    if (v.contactName.length > LIMITS.contactName) problems.push(`Contact name is longer than ${LIMITS.contactName} characters`);
    if (v.contactNumber.length > LIMITS.contactNumber) problems.push(`Contact number is longer than ${LIMITS.contactNumber} characters`);
    if (v.assignee.length > LIMITS.assigneeEmail) problems.push(`Assign to is longer than ${LIMITS.assigneeEmail} characters`);
    if (problems.length) { out.skipped.push({ row: rowNo, reason: problems.join('; ') }); continue; }
    const k = key(tab, v.title, v.text);
    if (seen.has(k)) { out.duplicates++; out.skipped.push({ row: rowNo, reason: 'Same tab, header and description as a line already in the will or earlier in the file' }); continue; }
    seen.add(k);
    let assigneeEmail = '';
    let assigneeName = '';
    if (v.assignee) {
      const p = people.get(norm(v.assignee));
      if (p) { assigneeEmail = norm(p.email); assigneeName = p.name || p.email; }
      else out.warnings.push({ row: rowNo, reason: `${v.assignee} is not you or on the People list — imported unassigned` });
    }
    out.lines.push({ row: rowNo, tab, status, title: v.title, text: v.text, contactName: v.contactName, contactNumber: v.contactNumber, assigneeEmail, assigneeName });
    out.byTab[tab]++;
  }
  if (out.lines.length > MAX_IMPORT_ROWS) {
    out.error = `This file has ${out.lines.length} lines to import. The most at one time is ${MAX_IMPORT_ROWS}; split it into smaller files.`;
  }
  return out;
}
