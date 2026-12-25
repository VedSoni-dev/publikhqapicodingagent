// transcript.js — the conversation log: messages, thinking blocks, tool cards, approvals, per-task cost, and the composer's chips.
import { $, el, short, fine, money, dollars } from './util.js';
import { getState, setState, subscribe } from './store.js';
import { act } from './home.js';
import { toolCard, toolBody, approvalBar, expiredNote } from './tools.js';
import { classify, noticeEl } from './notice.js';
import { refreshSessions } from './sessions.js';

const log = $('log');
let currentText = null;
let currentThinking = null;
let costLine = null;
const toolCards = new Map();
let firstUserText = null;
/** The chat's name, or what it began with until it has one. */
function showTitle() { $('ws-name').textContent = getState().sessionName || (firstUserText ? short(firstUserText.replace(/\s+/g, ' ').trim(), 60) : 'New chat'); }

/** Keep the "Working" row last while a task runs, and the newest content in view. */
function scroll() {
  if (getState().streaming) {
    let row = $('working');
    if (!row) { row = el('div', 'working'); row.id = 'working'; row.setAttribute('role', 'status'); row.append(el('span', 'spinner'), el('span', 'label')); }
    row.lastChild.textContent = log.querySelector('.approve') ? 'Waiting for your answer' : 'Working';
    log.append(row);
  }
  log.scrollTop = log.scrollHeight;
}

export function setStreaming(on) {
  setState({ streaming: on });
  $('abort').hidden = !on; $('workspace').classList.toggle('busy', on);
  // A turn that ended (finished, stopped, or the session was replaced) cannot be waiting on anyone: drop stale Allow/Decline bars.
  if (!on) { for (const bar of log.querySelectorAll('.approve')) { bar.closest('.tool')?.classList.remove('asking'); bar.remove(); } $('working')?.remove(); }
  else scroll();
}

/** Fenced code blocks and `inline code` only; everything else stays plain text (never HTML). */
function renderRich(body) {
  const raw = body.dataset.raw ?? '';
  body.replaceChildren();
  const parts = raw.split(/(```[\s\S]*?(?:```|$))/g);
  let afterFence = false;
  for (const part of parts) {
    if (part.startsWith('```')) {
      const inner = part.replace(/^```[^\n]*\n?/, '').replace(/```$/, '').replace(/\n$/, '');
      const pre = el('pre'); pre.append(el('code', null, inner)); body.append(pre); afterFence = true; continue;
    }
    const text = afterFence ? part.replace(/^\n/, '') : part;
    afterFence = false;
    text.split(/(`[^`\n]+`)/g).forEach(piece => body.append(/^`[^`\n]+`$/.test(piece) ? el('code', null, piece.slice(1, -1)) : document.createTextNode(piece)));
  }
}
function appendAssistant(body, delta) { body.dataset.raw = (body.dataset.raw ?? '') + delta; renderRich(body); }

export function addMessage(role, text, images = []) {
  $('empty').hidden = true;
  if (role === 'error') { const n = noticeEl({ title: null, body: text }); log.append(n); scroll(); return n; }
  const m = el('div', `msg ${role}`); const body = el('div', 'body'); m.append(body);
  if (role === 'assistant') appendAssistant(body, text); else body.textContent = text;
  if (role === 'user' && !firstUserText && text) { firstUserText = text; showTitle(); }
  if (images.length) {
    const row = el('div', 'thumbs');
    for (const src of images) { const img = el('img', 'thumb'); img.src = src; img.alt = 'Attached image'; row.append(img); }
    m.append(row);
  }
  log.append(m); scroll(); return body;
}
/** A new task begins: the next cost event gets a fresh line. */
export function startTurn() { currentText = null; currentThinking = null; costLine = null; }

function getCard(id, tool, input, preview) {
  $('empty').hidden = true; currentText = null; currentThinking = null;
  let card = toolCards.get(id);
  if (card) return card;
  card = toolCard(tool, input, preview);
  log.append(card); toolCards.set(id, card); scroll();
  return card;
}
function setCardState(card, text) { card.querySelector('.state').textContent = text; }

function approval(event) {
  const card = getCard(event.id, event.tool, event.input, event.preview);
  // The card may already exist from tool_start without line numbers: redraw its body with what the main process read from disk.
  if (event.preview && card.querySelector(':scope > .diff')) card.querySelector(':scope > .diff').replaceWith(toolBody(event.tool, event.input, event.preview));
  card.open = true; card.classList.add('asking'); setCardState(card, 'waiting for you');
  const input = $('input');
  // Take the keyboard only when nobody is typing, so a Return meant for the composer can never answer this card.
  const idle = !input.value && (document.activeElement === document.body || document.activeElement === input);
  const bar = approvalBar(event, {
    focusNow: idle,
    onDecide: (ok, always) => {
      bar.remove(); card.classList.remove('asking'); setCardState(card, ok ? 'allowed' : 'declined');
      if (!ok) input.focus();
      void window.publik.approve(event.id, ok, always);
      scroll();
    },
  });
  card.append(bar); scroll(); bar.scrollIntoView({ block: 'nearest' });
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

function onError(message) {
  const payment = getState().payment;
  // An out-of-credit reply is shown once, above the composer, with only the service's own message and link.
  if (payment && (/\b402\b/.test(message) || message.includes(payment.message))) return;
  const c = classify(message);
  log.append(noticeEl(c.kind === 'other' ? { title: null, body: message } : c)); scroll();
}

function onEngine(event) {
  switch (event.type) {
    case 'text': currentThinking = null; if (!currentText) currentText = addMessage('assistant', ''); appendAssistant(currentText, event.delta); scroll(); break;
    case 'thinking': if (!currentThinking) currentThinking = thinkingBlock(); currentThinking.textContent += event.delta; scroll(); break;
    case 'tool_start': getCard(event.id, event.tool, event.input); break;
    case 'approval': approval(event); break;
    case 'approval_expired': {
      const card = toolCards.get(event.id);
      if (!card) break;
      card.querySelector(':scope > .approve')?.remove(); card.classList.remove('asking'); setCardState(card, 'timed out');
      card.append(expiredNote(event.afterMs)); scroll();
      break;
    }
    case 'tool_end': {
      const card = getCard(event.id, event.tool, null);
      const state = card.querySelector('.state'); if (state.textContent !== 'declined' && state.textContent !== 'timed out') state.textContent = event.isError ? 'failed' : 'done';
      card.classList.toggle('error', event.isError);
      if (event.output) card.append(el('pre', 'output', short(event.output, 6000)));
      if (event.isError) { const c = classify(event.output, true); if (c.kind === 'access') card.append(el('p', 'tool-note', c.body)); }
      break;
    }
    case 'turn_end': currentText = null; currentThinking = null; break;
    case 'cost': showCost(event); break;
    case 'compaction': addMessage('system', { start: 'Compacting the conversation to fit the model context…', end: 'Conversation compacted.', failed: 'Compaction did not run.' }[event.phase]); break;
    case 'retry': addMessage('system', `Retrying (${event.attempt}/${event.maxAttempts})…`); break;
    case 'error': onError(event.message); break;
    case 'settled': setStreaming(false); currentText = null; currentThinking = null; refreshSessions(); break;
  }
}

function onHistory(messages) {
  for (const n of [...log.querySelectorAll('.msg,.tool,.thinking')]) n.remove();
  toolCards.clear(); startTurn(); setStreaming(false); firstUserText = null; showTitle();
  const shown = messages.filter(m => m.role === 'user' || m.role === 'assistant');
  $('empty').hidden = shown.length > 0;
  const textOf = c => typeof c === 'string' ? c : (c || []).filter(p => p.type === 'text').map(p => p.text).join('');
  const imagesOf = c => Array.isArray(c) ? c.filter(p => p.type === 'image' && p.data).map(p => `data:${p.mimeType};base64,${p.data}`) : [];
  for (const m of shown) {
    if (m.role === 'user') addMessage('user', textOf(m.content), imagesOf(m.content));
    else for (const part of m.content || []) {
      if (part.type === 'thinking' && part.thinking) thinkingBlock(part.thinking);
      else if (part.type === 'text' && part.text) addMessage('assistant', part.text);
      else if (part.type === 'toolCall') setCardState(getCard(part.id, part.name, part.arguments), 'done');
    }
  }
  log.scrollTop = log.scrollHeight;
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
  showTitle();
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
  const offline = () => { $('ws-offline').hidden = navigator.onLine; };
  window.addEventListener('offline', () => { $('ws-offline').hidden = false; });
  window.addEventListener('online', () => { $('ws-offline').hidden = true; });
  offline();
}
export { THINK_NAMES };
