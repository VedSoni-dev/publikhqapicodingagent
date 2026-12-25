// tools.js — tool cards and the inline approval card: what will happen, how risky a command looks, and Return / Esc.
import { el, short, icon } from './util.js';
import { toolDiff } from './diff.js';

export function toolTitle(tool, input) {
  const i = input || {};
  if (tool === 'read') return ['Read', i.path];
  if (tool === 'edit') return ['Edit', i.path];
  if (tool === 'write') return ['Write', i.path];
  if (tool === 'bash') return ['Run', i.command];
  if (tool === 'ls') return ['List', i.path || '.'];
  if (tool === 'find' || tool === 'grep') return [tool === 'grep' ? 'Search' : 'Find', i.pattern];
  return [tool, JSON.stringify(i)];
}

/** A hint about what a shell command can do. A reading aid, not a safety check: approvals are not a sandbox. */
export function bashRisk(command) {
  const c = String(command ?? '');
  const rules = [
    [/\bsudo\b/, 'high', 'Runs with administrator rights.'],
    [/\brm\s+(?:-\S*\s+)*-\S*[rRfF]|\brm\s+(?:-\S*\s+)*--(?:recursive|force)|\bfind\b[^\n]*-delete\b|\bshred\b|\bdiskutil\s+erase|\bmkfs\b|\bdd\s+[^\n]*\bof=/, 'high', "Deletes or overwrites files. Deleted files don't go to the Trash."],
    [/\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/, 'high', 'Downloads a script and runs it.'],
    [/\bgit\s+(?:push\b[^\n]*(?:--force|-f\b)|reset\s+--hard|clean\s+-\S*f|checkout\s+--\s|restore\b)/, 'high', 'Can discard work or rewrite git history.'],
    [/\b(?:chmod|chown)\s+-\S*R/, 'high', 'Changes permissions on many files.'],
    [/\b(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|publish)\b|\bpip3?\s+install\b|\bbrew\s+(?:install|upgrade)\b|\bgem\s+install\b|\bcargo\s+install\b/, 'medium', 'Installs or publishes packages, which can run their own scripts.'],
    [/\b(?:curl|wget|scp|rsync|ssh|sftp|nc)\b/, 'medium', 'Sends or fetches data over the network.'],
    [/\b(?:rm|mv|cp|truncate)\b|(?:^|[^>&0-9])>\s*[^&\s]/, 'medium', 'Changes or overwrites files.'],
  ];
  for (const [pattern, level, text] of rules) if (pattern.test(c)) return { level, text };
  return { level: 'low', text: "Runs with your account's permissions, like a command you type in Terminal." };
}

/** The body of a tool card, by tool. */
export function toolBody(tool, input, preview) {
  const diff = toolDiff(tool, input, preview);
  if (diff) return diff;
  const cmd = el('div', 'cmd');
  if (tool === 'bash') cmd.append(el('span', 'prompt', '$'), document.createTextNode(String(input?.command ?? '')));
  else cmd.textContent = JSON.stringify(input, null, 2);
  return cmd;
}

/** Everything except read-only built-ins shows what it will do; reads show nothing until they finish. */
export function toolCard(tool, input, preview) {
  const [verb, target] = toolTitle(tool, input);
  const card = el('details', `tool ${tool}`);
  const label = tool === 'edit' || tool === 'write' ? String(target ?? '').split('/').pop() : target;
  const summary = el('summary'); summary.append(el('span', 'verb', verb), el('code', 'target', short(label, 90)), el('span', 'state', 'running'));
  card.append(summary);
  if (!['read', 'ls', 'find', 'grep'].includes(tool)) card.append(toolBody(tool, input, preview));
  return card;
}

const QUESTION = { edit: 'Apply this edit?', write: 'Write this file?', bash: 'Run this command?' };
const SESSION = {
  edit: ['Allow all edits for this session', 'Later edits to any file are applied without asking, until you close the project.'],
  write: ['Allow all file writes for this session', 'Later writes to any file happen without asking, until you close the project.'],
  bash: ['Allow every command for this session', "Later commands, including ones that delete files or install software, run without asking until you close the project."],
};

/** The inline Allow / Decline card. Return allows and Esc declines only while this card has the keyboard. */
export function approvalBar(event, { onDecide, focusNow }) {
  const bar = el('div', 'approve'); bar.tabIndex = 0; bar.setAttribute('role', 'group');
  const question = QUESTION[event.tool] || `Allow ${event.tool}?`;
  bar.setAttribute('aria-label', question);
  const q = el('p', 'q', question);
  bar.append(q);
  if (event.tool === 'bash') {
    const risk = bashRisk(event.input?.command);
    const line = el('p', `risk ${risk.level}`); line.append(icon(risk.level === 'low' ? 'info' : 'warn'), el('span', null, risk.text));
    bar.append(line);
  }
  const wide = event.tool === 'bash';
  const [headline, detail] = SESSION[event.tool] || [`Allow ${event.tool} for this session`, 'Later calls to this tool run without asking, until you close the project.'];
  const always = el('label', `check${wide ? ' wide' : ''}`); const box = el('input'); box.type = 'checkbox';
  const words = el('span'); words.append(headline); if (wide) words.append(el('em', null, detail));
  always.append(box, words);
  const yes = el('button', 'btn primary', 'Allow'); yes.type = 'button';
  const no = el('button', 'btn', 'Decline'); no.type = 'button';
  const foot = el('div', 'approve-foot');
  const actions = el('div', 'approve-actions'); actions.append(no, yes);
  foot.append(el('span', 'keys', 'Select this card: Return allows, Esc declines.'), actions);
  bar.append(always, foot);
  let decided = false;
  const decide = ok => { if (decided) return; decided = true; onDecide(ok, box.checked); };
  yes.onclick = () => decide(true); no.onclick = () => decide(false);
  const shownAt = performance.now();
  // The handler lives on the card, so typing in the composer can never reach it. A key held down, or pressed in the
  // first moments after the card appears, is ignored.
  bar.addEventListener('keydown', e => {
    if (e.isComposing || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); decide(false); return; }
    if (e.key === 'Enter' && e.target === bar && performance.now() - shownAt > 500) { e.preventDefault(); decide(true); }
  });
  if (focusNow) bar.focus({ preventScroll: true });
  return bar;
}

/** What replaces the card when nobody answered in time. */
export function expiredNote(afterMs) {
  const note = el('div', 'tool-expired');
  const secs = Math.round(afterMs / 1000);
  const span = secs >= 90 ? `${Math.round(secs / 60)} minutes` : secs === 60 ? '1 minute' : `${secs} seconds`;
  note.append(document.createTextNode('Timed out waiting for you. '), el('span', null, `Nothing ran: this was declined after ${span} with no answer. Ask again if you still want it.`));
  return note;
}
