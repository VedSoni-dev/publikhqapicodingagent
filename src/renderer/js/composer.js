// composer.js — the message box: send, attach/paste/drop images, and the "/" command menu.
import { $, el, clearError } from './util.js';
import { getState } from './store.js';
import { act } from './home.js';
import { addMessage, setStreaming, startTurn } from './transcript.js';
import { toggleSessions } from './sessions.js';

const MAX_IMAGES = 4;
const MAX_EDGE = 1568; // longest side after downscaling; keeps a retina screenshot to a few hundred KB
let attachments = []; // { mimeType, data (base64), url (data URL for the thumbnail) }

// ---- Images ----
function readFile(file) {
  return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(new Error('Could not read that image.')); r.readAsDataURL(file); });
}
/** Downscale to MAX_EDGE and re-encode: a pasted retina screenshot can be many MB as PNG. */
async function prepare(file) {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Error('Attach a PNG, JPEG, WebP or GIF image.');
  const source = await readFile(file);
  const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error('That image could not be opened.')); i.src = source; });
  const scale = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); // JPEG has no transparency
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL('image/jpeg', 0.85);
  return { mimeType: 'image/jpeg', data: url.split(',')[1], url };
}
async function addFiles(files) {
  clearError();
  for (const file of files) {
    if (attachments.length >= MAX_IMAGES) { addMessage('error', `Attach up to ${MAX_IMAGES} images per message.`); break; }
    try { attachments.push(await prepare(file)); } catch (error) { addMessage('error', error.message); }
  }
  renderAttachments();
}
function renderAttachments() {
  const box = $('attachments'); box.replaceChildren(); box.hidden = attachments.length === 0;
  attachments.forEach((a, index) => {
    const wrap = el('span', 'attached'); const img = el('img', 'thumb'); img.src = a.url; img.alt = `Attached image ${index + 1}`;
    const remove = el('button', null, '×'); remove.type = 'button'; remove.setAttribute('aria-label', `Remove image ${index + 1}`);
    remove.onclick = () => { attachments.splice(index, 1); renderAttachments(); };
    wrap.append(img, remove); box.append(wrap);
  });
}

// ---- Sending ----
export function sendPrompt(text) {
  if (!text.trim() && !attachments.length) return;
  const images = attachments.map(({ mimeType, data }) => ({ mimeType, data }));
  addMessage('user', text, attachments.map(a => a.url)); startTurn(); setStreaming(true);
  $('input').value = ''; fit(); attachments = []; renderAttachments(); closeMenu();
  window.publik.prompt(text, images).catch(error => { addMessage('error', error.message); setStreaming(false); });
}

// ---- Slash commands ----
const TIER_ARGS = [['fast', 'publik-fast', 'Fast: simple tasks, lowest cost'], ['balanced', 'publik-balanced', 'Balanced: everyday coding'], ['smart', 'publik-smart', 'Smart: harder tasks']];
const THINK_ARGS = [['off', 'off', 'No extended thinking'], ['low', 'low', 'A little thinking'], ['high', 'high', 'Think hard (costs more)']];
const COMMANDS = [
  { name: 'new', hint: 'Start a fresh chat', run: () => act(() => window.publik.newChat()) },
  { name: 'compact', hint: 'Summarize the chat to free up context', run: async () => {
    if (getState().streaming) return addMessage('system', 'Wait for the current task to finish, or press Stop, before compacting.');
    await act(async () => { const r = await window.publik.compact(); if (!r.compacted) addMessage('system', 'Nothing to compact yet: the chat is still short.'); });
  } },
  { name: 'model', arg: 'tier', args: TIER_ARGS, hint: 'Switch tier: fast, balanced or smart', run: arg => {
    const hit = TIER_ARGS.find(([k, v]) => k === arg || v === arg);
    if (!hit) return addMessage('error', 'Use /model fast, /model balanced or /model smart.');
    if (getState().provider === 'own') return addMessage('system', 'Your own API uses the model you saved; open Account to change it.');
    return act(() => window.publik.setTier(hit[1]));
  } },
  { name: 'name', arg: 'text', hint: 'Name this chat', run: arg => {
    if (!arg) return addMessage('error', 'Use /name followed by a name.');
    return act(() => window.publik.setName(arg));
  } },
  { name: 'think', arg: 'level', args: THINK_ARGS, hint: 'Thinking level: off, low or high', run: arg => {
    if (!THINK_ARGS.some(([k]) => k === arg)) return addMessage('error', 'Use /think off, /think low or /think high.');
    return act(() => window.publik.setThink(arg));
  } },
  { name: 'chats', hint: 'Show saved chats for this project', run: () => toggleSessions(true) },
];
let items = []; let active = 0;
/** Grow the box with its text, up to a few lines. */
function fit() { const box = $('input'); box.style.height = 'auto'; box.style.height = `${Math.min(box.scrollHeight, 200)}px`; }
function closeMenu() { items = []; $('slash-menu').hidden = true; $('slash-menu').replaceChildren(); }
/** What the menu should offer for the text typed so far. */
export function menuItems(value) {
  const head = /^\/([a-z]*)$/.exec(value);
  if (head) return COMMANDS.filter(c => c.name.startsWith(head[1])).map(c => ({ label: `/${c.name}${c.arg ? ` <${c.arg}>` : ''}`, hint: c.hint, fill: `/${c.name}${c.arg ? ' ' : ''}`, run: c.arg ? null : () => c.run('') }));
  const tail = /^\/(model|think)\s+([a-z-]*)$/.exec(value);
  if (tail) { const c = COMMANDS.find(x => x.name === tail[1]); return c.args.filter(([k]) => k.startsWith(tail[2])).map(([k, , hint]) => ({ label: `/${c.name} ${k}`, hint, run: () => c.run(k) })); }
  return [];
}
function renderMenu() {
  const menu = $('slash-menu'); menu.replaceChildren();
  items.forEach((item, i) => {
    const li = el('li', i === active ? 'active' : ''); li.setAttribute('role', 'option'); li.append(el('code', null, item.label), el('span', 'hint', item.hint));
    li.onmousedown = event => { event.preventDefault(); choose(item); };
    menu.append(li);
  });
  menu.hidden = items.length === 0;
}
function choose(item) {
  if (item.run) { $('input').value = ''; fit(); closeMenu(); void item.run(); }
  else { $('input').value = item.fill; refreshMenu(); $('input').focus(); }
}
function refreshMenu() { items = menuItems($('input').value); active = 0; renderMenu(); }
/** Runs "/name Fix login" style input. Returns false when the text is not a command, so it is sent as a message. */
export function runCommandLine(text) {
  const m = /^\/([a-z]+)(?:\s+(.*))?$/s.exec(text.trim());
  const command = m && COMMANDS.find(c => c.name === m[1]);
  if (!command) return false;
  $('input').value = ''; fit(); closeMenu();
  void command.run((m[2] || '').trim());
  return true;
}

export function initComposer() {
  const input = $('input');
  const submit = () => { if (!runCommandLine(input.value)) sendPrompt(input.value); };
  $('composer').onsubmit = e => { e.preventDefault(); submit(); };
  input.oninput = () => { fit(); refreshMenu(); };
  input.onkeydown = e => {
    if (items.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); active = (active + 1) % items.length; renderMenu(); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); active = (active + items.length - 1) % items.length; renderMenu(); return; }
      if (e.key === 'Escape') { e.preventDefault(); closeMenu(); return; }
      if ((e.key === 'Enter' && !e.shiftKey && !e.isComposing) || e.key === 'Tab') { e.preventDefault(); choose(items[active]); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
  };
  for (const chip of document.querySelectorAll('.chip')) chip.onclick = () => sendPrompt(chip.textContent);
  // Images: paste, drop, or the Attach button.
  input.addEventListener('paste', e => {
    const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); void addFiles(files); }
  });
  const composer = $('composer');
  composer.addEventListener('dragover', e => { if ([...(e.dataTransfer?.items || [])].some(i => i.kind === 'file')) { e.preventDefault(); composer.classList.add('dropping'); } });
  composer.addEventListener('dragleave', () => composer.classList.remove('dropping'));
  composer.addEventListener('drop', e => {
    composer.classList.remove('dropping');
    const files = [...(e.dataTransfer?.files || [])];
    if (files.length) { e.preventDefault(); void addFiles(files.filter(f => f.type.startsWith('image/'))); }
  });
  $('attach').onclick = () => $('file').click();
  $('file').onchange = () => { void addFiles([...$('file').files]); $('file').value = ''; };
  // A session replace (new chat, resume) drops half-typed attachments with the old conversation.
  window.publik.onHistory(() => { attachments = []; renderAttachments(); });
}
