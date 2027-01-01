// Will-list filter: matching and counting only (no imports, so node can test it).
// A line is described by its facts: { tag, kind, status, assign }. A fact is null when the viewer
// cannot know it (e.g. the whole line is hidden from them); a null fact matches no choice.

export const TAG_VALUES = ['owe', 'owed', 'return'];
export const TAG_LABEL = { owe: 'I owe', owed: 'Owed to me', return: 'To return' };

export const FILTER_GROUPS = [
  { key: 'tag', label: 'Tag', settlementsOnly: true, options: [['owe', 'I owe'], ['owed', 'Owed to me'], ['return', 'To return'], ['none', 'No tag']] },
  { key: 'kind', label: 'Type', settlementsOnly: true, options: [['mandatory', 'Mandatory'], ['optional', 'Optional']] },
  { key: 'status', label: 'Status', options: [['not_started', 'Not started'], ['in_progress', 'In progress'], ['done', 'Done']] },
  { key: 'assign', label: 'Assigned', options: [['me', 'For me'], ['none', 'Unassigned'], ['others', 'For others']] }
];

export function emptyFilters() {
  return { tag: new Set(), kind: new Set(), status: new Set(), assign: new Set() };
}

export function clearFilters(filters) {
  Object.values(filters).forEach((s) => s.clear());
}

// The groups that show and apply on a tab: Tag and Type only on Settlements.
export function groupsFor(tab) {
  return FILTER_GROUPS.filter((g) => !g.settlementsOnly || tab === 'settlements');
}

// Normalises what the viewer knows about a line. locked: the whole line is hidden from the viewer.
export function lineFacts({ locked, direction, kind, status, assign }) {
  const known = (g, v) => (FILTER_GROUPS.find((x) => x.key === g).options.some(([k]) => k === v) ? v : null);
  return {
    tag: locked ? null : (direction ? known('tag', direction) : 'none'),
    kind: known('kind', kind),
    status: known('status', status),
    assign: known('assign', assign)
  };
}

// Several choices in one group: OR. Groups: AND. An empty group does not filter.
export function matchesFilters(facts, filters, tab) {
  return groupsFor(tab).every((g) => {
    const s = filters[g.key];
    return !s || !s.size || (facts[g.key] != null && s.has(facts[g.key]));
  });
}

// { group: { value: number of lines with that value } } over every line given (the whole tab).
export function countOptions(factsList, tab) {
  const out = {};
  groupsFor(tab).forEach((g) => {
    out[g.key] = {};
    g.options.forEach(([k]) => { out[g.key][k] = factsList.filter((f) => f[g.key] === k).length; });
  });
  return out;
}

// Active choices that apply on this tab, in sheet order: [{ group, value, label }].
export function activeChoices(filters, tab) {
  const out = [];
  groupsFor(tab).forEach((g) => {
    g.options.forEach(([k, label]) => { if (filters[g.key] && filters[g.key].has(k)) out.push({ group: g.key, value: k, label }); });
  });
  return out;
}

// Stable partition: items where isOwe(item) is true first, then the rest; both keep their order.
export function oweFirst(items, isOwe) {
  const owe = [];
  const rest = [];
  items.forEach((x) => (isOwe(x) ? owe : rest).push(x));
  return owe.concat(rest);
}
