// diff.js — a unified diff: file path header, line-number gutters, add/remove tinting, and a collapse for long ones.
// Rows are plain data first ({ kind, old, nw, text }) so the logic is testable without a DOM.
import { el } from './util.js';

const MAX_CELLS = 250_000; // above this the LCS table is too big; fall back to "all removed, all added"
const COLLAPSE_OVER = 30;  // more rows than this start collapsed ...
const COLLAPSED_ROWS = 16; // ... showing this many
const MAX_ROWS = 600;

/** Split text into lines the way an editor counts them: a final newline does not start another line. */
export function lines(text) {
  const all = String(text ?? '').split('\n');
  if (all.length > 1 && all[all.length - 1] === '') all.pop();
  return all;
}

/** Line diff of two arrays: [{ t: 'ctx' | 'del' | 'add', text }]. Common head and tail are kept; the middle uses an LCS. */
export function diffOps(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const ops = [];
  for (let i = 0; i < start; i++) ops.push({ t: 'ctx', text: a[i] });
  const midA = a.slice(start, endA), midB = b.slice(start, endB);
  if (midA.length * midB.length > MAX_CELLS) {
    for (const text of midA) ops.push({ t: 'del', text });
    for (const text of midB) ops.push({ t: 'add', text });
  } else {
    const n = midA.length, m = midB.length, w = m + 1;
    const table = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      table[i * w + j] = midA[i] === midB[j] ? table[(i + 1) * w + j + 1] + 1 : Math.max(table[(i + 1) * w + j], table[i * w + j + 1]);
    }
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) { ops.push({ t: 'ctx', text: midA[i] }); i++; j++; }
      else if (table[(i + 1) * w + j] >= table[i * w + j + 1]) ops.push({ t: 'del', text: midA[i++] });
      else ops.push({ t: 'add', text: midB[j++] });
    }
    while (i < n) ops.push({ t: 'del', text: midA[i++] });
    while (j < m) ops.push({ t: 'add', text: midB[j++] });
  }
  for (let i = endA; i < a.length; i++) ops.push({ t: 'ctx', text: a[i] });
  return ops;
}

/** Give each op its old/new line numbers (null where the side has no such line, or the position is unknown). */
export function number(ops, oldStart, newStart) {
  let old = oldStart, nw = newStart;
  return ops.map(op => {
    if (op.t === 'ctx') return { kind: 'ctx', old: old == null ? null : old++, nw: nw == null ? null : nw++, text: op.text };
    if (op.t === 'del') return { kind: 'del', old: old == null ? null : old++, nw: null, text: op.text };
    return { kind: 'add', old: null, nw: nw == null ? null : nw++, text: op.text };
  });
}

/** Keep changed rows and `context` rows around them; replace long unchanged stretches with a gap row. */
export function hunks(rows, context = 3) {
  const keep = new Array(rows.length).fill(false);
  rows.forEach((r, i) => { if (r.kind !== 'ctx') for (let k = Math.max(0, i - context); k <= Math.min(rows.length - 1, i + context); k++) keep[k] = true; });
  const out = [];
  let hidden = 0;
  rows.forEach((r, i) => {
    if (keep[i]) { if (hidden) { out.push({ kind: 'gap', text: `${hidden} unchanged line${hidden === 1 ? '' : 's'}` }); hidden = 0; } out.push(r); }
    else hidden++;
  });
  if (hidden && out.length) out.push({ kind: 'gap', text: `${hidden} unchanged line${hidden === 1 ? '' : 's'}` });
  return out;
}

/** Rows for an `edit` tool call. `preview` (from the main process) says where each edit sits in the file, when it could tell. */
export function editRows(input, preview) {
  const edits = (Array.isArray(input?.edits) ? input.edits : []).map((e, i) => ({ e, p: preview?.edits?.[i] ?? null }));
  edits.sort((x, y) => (x.p ? x.p.line : Infinity) - (y.p ? y.p.line : Infinity));
  const rows = [];
  let delta = 0;
  let lastOld = null; // the last old-file line already shown, so neighbouring edits share their context instead of repeating it
  for (const { e, p } of edits) {
    const oldLines = lines(e?.oldText), newLines = lines(e?.newText);
    const before = p ? p.before.map((text, k) => ({ text, at: p.contextStart + k })).filter(b => lastOld == null || b.at > lastOld) : [];
    const touching = p && lastOld != null && (before.length ? before[0].at : p.line) <= lastOld + 1;
    if (rows.length && !touching) rows.push({ kind: 'gap', text: '' });
    if (p) {
      before.forEach(b => rows.push({ kind: 'ctx', old: b.at, nw: b.at + delta, text: b.text }));
      rows.push(...number(diffOps(oldLines, newLines), p.line, p.line + delta));
      const next = p.line + oldLines.length;
      p.after.forEach((text, k) => rows.push({ kind: 'ctx', old: next + k, nw: next + k + delta + newLines.length - oldLines.length, text }));
      delta += newLines.length - oldLines.length;
      lastOld = next + p.after.length - 1;
    } else rows.push(...number(diffOps(oldLines, newLines), null, null));
  }
  return rows;
}

/** Rows for a `write` tool call: a new file is all additions; an existing one is diffed against what is on disk. */
export function writeRows(input, preview) {
  const next = lines(input?.content);
  if (preview?.exists && typeof preview.before === 'string') return hunks(number(diffOps(lines(preview.before), next), 1, 1));
  return number(next.map(text => ({ t: 'add', text })), 1, 1);
}

const split = path => { const at = String(path).lastIndexOf('/'); return at < 0 ? ['', String(path)] : [path.slice(0, at + 1), path.slice(at + 1)]; };
const cell = (cls, text) => el('span', cls, text);

/** The diff element: path header with +/- counts, gutters, tinted rows, "Show N more lines" when long. */
export function diffView(path, rows, note) {
  const box = el('div', 'diff');
  const head = el('div', 'diff-head');
  const [dir, base] = split(path || 'file');
  const where = el('span', 'path'); where.title = path || '';
  where.append(el('span', 'dir', dir), el('span', 'base', base));
  const added = rows.filter(r => r.kind === 'add').length, removed = rows.filter(r => r.kind === 'del').length;
  head.append(where);
  if (note) head.append(el('span', 'badge', note));
  const stat = el('span', 'stat'); stat.append(el('span', 'a', `+${added}`), document.createTextNode(' '), el('span', 'd', `−${removed}`));
  head.append(stat);
  box.append(head);
  const body = el('div', 'diff-body');
  const shown = rows.slice(0, MAX_ROWS);
  shown.forEach((r, i) => {
    const row = el('div', `dl ${r.kind}${i >= COLLAPSED_ROWS ? ' late' : ''}`);
    row.append(cell('n', r.old ?? ''), cell('n', r.nw ?? ''), cell('sign', r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : r.kind === 'gap' ? '⋯' : ''), cell('code', r.text));
    body.append(row);
  });
  if (rows.length > MAX_ROWS) { const row = el('div', 'dl gap'); row.append(cell('n', ''), cell('n', ''), cell('sign', ''), cell('code', `${rows.length - MAX_ROWS} more lines not shown`)); body.append(row); }
  if (!rows.length) { const row = el('div', 'dl gap'); row.append(cell('n', ''), cell('n', ''), cell('sign', ''), cell('code', 'No changes')); body.append(row); }
  box.append(body);
  if (shown.length > COLLAPSE_OVER) {
    box.classList.add('collapsed');
    const more = el('button', 'diff-more', `Show ${shown.length - COLLAPSED_ROWS} more lines`); more.type = 'button';
    more.onclick = () => {
      const open = box.classList.toggle('collapsed');
      more.textContent = open ? `Show ${shown.length - COLLAPSED_ROWS} more lines` : 'Show fewer lines';
    };
    box.append(more);
  }
  return box;
}

/** The diff for an edit or write call, or null for other tools. */
export function toolDiff(tool, input, preview) {
  if (tool === 'edit') return diffView(input?.path, editRows(input, preview));
  if (tool === 'write') {
    const rows = writeRows(input, preview);
    return diffView(input?.path, rows, preview?.exists === false ? 'New file' : preview?.exists ? 'Replaces file' : null);
  }
  return null;
}
