// transcript.js — the conversation log: messages, thinking blocks, tool cards, approvals, per-task cost, and the workspace bar.
import { $, el, short, fine, money, dollars } from './util.js';
import { getState, setState, subscribe } from './store.js';
import { act } from './home.js';

const log = $('log');
let currentText = null;
let currentThinking = null;
let costLine = null;
const toolCards = new Map();
const scroll = () => { log.scrollTop = log.scrollHeight; };

export function setStreaming(on) {
  setState({ streaming: on });
  $('abort').hidden = !on; $('workspace').classList.toggle('busy', on);
  // A turn that ended (finished, stopped, or the session was replaced) cannot be waiting on anyone: drop stale Allow/Decline bars.
  if (!on) for (const bar of log.querySelectorAll('.approve')) { bar.closest('.tool')?.classList.remove('asking'); bar.remove(); }
}
export function addMessage(role, text, images = []) {
  $('empty').hidden = true;
  const m = el('div', `msg ${role}`); const body = el('div', 'body', text); m.append(body);
  if (images.length) {
    const row = el('div', 'thumbs');
    for (const src of images) { const img = el('img', 'thumb'); img.src = src; img.alt = 'Attached image'; row.append(img); }
    m.append(row);
  }
  log.append(m); scroll(); return body;
}
/** A new task begins: the next cost event gets a fresh line. */
export function startTurn() { currentText = null; currentThinking = null; costLine = null; }

function toolTitle(tool, input) {
  const i = input || {};
  if (tool === 'read') return ['Read', i.path];
  if (tool === 'edit') return ['Edit', i.path];
  if (tool === 'write') return ['Write', i.path];
  if (tool === 'bash') return ['Run', i.command];
  if (tool === 'ls') return ['List', i.path || '.'];
  if (tool === 'find' || tool === 'grep') return [tool === 'grep' ? 'Search' : 'Find', i.pattern];
  return [tool, JSON.stringify(i)];
}
function diffView(tool, input) {
  const box = el('div', 'diff');
  const line = (cls, text) => box.append(el('div', `ln ${cls}`, text));
  if (tool === 'edit') for (const e of input?.edits || []) {
    for (const l of String(e.oldText).split('\n')) line('del', '- ' + l);
    for (const l of String(e.newText).split('\n')) line('add', '+ ' + l);
    box.append(el('div', 'ln sep', '⋯'));
  } else if (tool === 'write') {
    const lines = String(input?.content ?? '').split('\n');
    for (const l of lines.slice(0, 200)) line('add', '+ ' + l);
    if (lines.length > 200) line('sep', `… ${lines.length - 200} more lines`);
  } else if (tool === 'bash') line('cmd', '$ ' + (input?.command ?? ''));
  else line('cmd', JSON.stringify(input, null, 2));
  return box;
}
function toolCard(id, tool, input) {
  $('empty').hidden = true; currentText = null; currentThinking = null;
  let card = toolCards.get(id);
  if (card) return card;
  const [verb, target] = toolTitle(tool, input);
  card = el('details', `tool ${tool}`);
  const sum = el('summary'); sum.append(el('span', 'verb', verb), el('code', 'target', short(target, 90)), el('span', 'state', '…'));
  card.append(sum);
  // Anything that is not a read-only built-in (an extension or MCP tool) shows its arguments like a command does.
  if (!['read', 'ls', 'find', 'grep'].includes(tool)) card.append(diffView(tool, input));
  log.append(card); toolCards.set(id, card); scroll();
  return card;
}
function approval(event) {
  const card = toolCard(event.id, event.tool, event.input);
  card.open = true; card.classList.add('asking');
  const bar = el('div', 'approve');
  const label = { edit: 'Apply this edit?', write: 'Write this file?', bash: 'Run this command?' }[event.tool] || `Allow ${event.tool}?`;
  const always = el('label', 'check'); const box = el('input'); box.type = 'checkbox'; always.append(box, document.createTextNode(` Allow ${event.tool} for this session`));
  const yes = el('button', 'primary dark small', 'Allow'); const no = el('button', 'quiet danger', 'Decline');
  const done = ok => { bar.remove(); card.classList.remove('asking'); card.querySelector('.state').textContent = ok ? 'allowed' : 'declined'; void window.publik.approve(event.id, ok, box.checked); };
  yes.onclick = () => done(true); no.onclick = () => done(false);
  bar.append(el('span', 'q', label), always, no, yes);
  card.append(bar); scroll(); yes.focus();
}
function thinkingBlock(text = '') {
  $('empty').hidden = true;
  const block = el('details', 'thinking'); block.append(el('summary', null, 'Thinking'));
  const body = el('div', 'body', text); block.append(body);
  log.append(block); scroll();
  return body;
}
function showCost(event) {
  if (event.turnMicros === null) return;
  if (!costLine) { costLine = el('div', 'msg system turn-cost'); log.append(costLine); }
  const balance = event.balanceMicros !== null ? ` · balance ${dollars(event.balanceMicros)}` : '';
  costLine.textContent = `This task ${fine(event.turnMicros)} (${event.calls} model ${event.calls === 1 ? 'call' : 'calls'})${balance}`;
  scroll();
}

function onEngine(event) {
  switch (event.type) {
    case 'text': currentThinking = null; if (!currentText) currentText = addMessage('assistant', ''); currentText.textContent += event.delta; scroll(); break;
    case 'thinking': if (!currentThinking) currentThinking = thinkingBlock(); currentThinking.textContent += event.delta; scroll(); break;
    case 'tool_start': toolCard(event.id, event.tool, event.input); break;
    case 'approval': approval(event); break;
    case 'tool_end': {
      const card = toolCard(event.id, event.tool, null);
      const state = card.querySelector('.state'); if (state.textContent !== 'declined') state.textContent = event.isError ? 'failed' : 'done';
      card.classList.toggle('error', event.isError);
      if (event.output) card.append(el('pre', 'output', short(event.output, 6000)));
      break;
    }
    case 'turn_end': currentText = null; currentThinking = null; break;
    case 'cost': showCost(event); break;
    case 'compaction': addMessage('system', { start: 'Compacting the conversation to fit the model context…', end: 'Conversation compacted.', failed: 'Compaction did not run.' }[event.phase]); break;
    case 'retry': addMessage('system', `Retrying (${event.attempt}/${event.maxAttempts})…`); break;
    case 'error': addMessage('error', event.message); break;
    case 'settled': setStreaming(false); currentText = null; currentThinking = null; break;
  }
}

function onHistory(messages) {
  for (const n of [...log.querySelectorAll('.msg,.tool,.thinking')]) n.remove();
  toolCards.clear(); startTurn(); setStreaming(false);
  const shown = messages.filter(m => m.role === 'user' || m.role === 'assistant');
  $('empty').hidden = shown.length > 0;
  const textOf = c => typeof c === 'string' ? c : (c || []).filter(p => p.type === 'text').map(p => p.text).join('');
  const imagesOf = c => Array.isArray(c) ? c.filter(p => p.type === 'image' && p.data).map(p => `data:${p.mimeType};base64,${p.data}`) : [];
  for (const m of shown) {
    if (m.role === 'user') addMessage('user', textOf(m.content), imagesOf(m.content));
    else for (const part of m.content || []) {
      if (part.type === 'thinking' && part.thinking) thinkingBlock(part.thinking);
      else if (part.type === 'text' && part.text) addMessage('assistant', part.text);
      else if (part.type === 'toolCall') toolCard(part.id, part.name, part.arguments).querySelector('.state').textContent = 'done';
    }
  }
  scroll();
}

const THINK_NAMES = { off: 'Off', low: 'Low', high: 'High' };
function renderBar(next) {
  if (!next.provider) return;
  $('ws-provider').textContent = next.provider === 'own' ? `Your API · ${next.own?.model ?? ''}` : 'Publik';
  $('ws-tier').hidden = next.provider === 'own';
  if (next.tier) $('ws-tier').value = next.tier;
  $('ws-think').value = next.thinking || 'off';
  $('ws-think-note').hidden = !(next.provider === 'publik' && next.tier === 'publik-fast' && (next.thinking || 'off') !== 'off');
  $('ws-balance').textContent = next.provider === 'publik' ? (next.balanceHeader ? `Balance ${money(next.balanceHeader)}` : next.balanceMicros != null ? `Balance ${dollars(next.balanceMicros)}` : '') : '';
  $('ws-cost').textContent = next.cost || '';
  $('ws-name').textContent = next.sessionName || '';
  $('ws-name').hidden = !next.sessionName;
  const files = next.contextFiles || [];
  $('ws-context').hidden = files.length === 0;
  $('ws-context').textContent = files.length ? `Context loaded: ${files.map(f => f.replace(/^.*\//, '')).join(', ')}` : '';
  $('ws-context').title = files.join('\n');
  $('ws-payment').hidden = !next.payment;
  $('ws-payment-message').textContent = next.payment?.message || '';
  $('ws-payment-link').hidden = !next.payment?.url;
}

export function initTranscript() {
  window.publik.onEngine(onEngine);
  window.publik.onHistory(onHistory);
  subscribe(renderBar);
  $('abort').onclick = () => window.publik.abort();
  $('new-chat').onclick = () => act(() => window.publik.newChat());
  $('ws-stop').onclick = () => act(() => window.publik.stop());
  // Read the choice before act(): act() re-renders the bar from saved state, which would put the old value back.
  $('ws-tier').onchange = () => { const value = $('ws-tier').value; void act(() => window.publik.setTier(value)); };
  $('ws-think').onchange = () => { const value = $('ws-think').value; void act(() => window.publik.setThink(value)); };
  $('ws-payment-link').onclick = () => act(() => window.publik.openLink('payment'));
}
export { THINK_NAMES };
