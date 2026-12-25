// sessions.js — the sidebar: project name, and saved chats for the open project (resume, fork, rename).
import { $, el, icon, showError } from './util.js';
import { act } from './home.js';
import { subscribe } from './store.js';

const ago = ms => {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'Just now';
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
let loadToken = 0;

async function load() {
  const token = ++loadToken;
  const list = $('sessions-list');
  let data;
  try { data = await window.publik.sessions(); } catch (error) { if (token === loadToken) list.replaceChildren(el('li', 'hint', error.message)); return; }
  if (token !== loadToken) return;
  list.replaceChildren();
  if (!data.sessions.length) list.append(el('li', 'hint', 'No saved chats yet. A chat is saved once you send your first message.'));
  for (const s of data.sessions) {
    const row = el('li', 'session'); row.dataset.path = s.path;
    const current = s.path === data.current;
    if (current) row.classList.add('current');
    const main = el('button', 'session-main'); main.type = 'button';
    main.setAttribute('aria-label', current ? `${s.title}, open now` : `Resume ${s.title}`);
    if (current) main.setAttribute('aria-current', 'true');
    const title = el('span', 'title', s.title);
    main.append(title, el('span', 'meta', `${ago(s.modified)} · ${s.messages} message${s.messages === 1 ? '' : 's'}${s.forked ? ' · fork' : ''}`));
    main.onclick = () => { if (!current) void act(() => window.publik.resumeSession(s.path)); };
    const actions = el('span', 'actions');
    const fork = el('button', 'icon-btn small'); fork.type = 'button'; fork.setAttribute('aria-label', `Fork ${s.title}`); fork.title = 'Fork: start a new chat from this one'; fork.append(icon('fork'));
    const rename = el('button', 'icon-btn small'); rename.type = 'button'; rename.setAttribute('aria-label', `Rename ${s.title}`); rename.title = 'Rename'; rename.append(icon('pencil'));
    fork.onclick = () => act(() => window.publik.forkSession(s.path));
    rename.onclick = () => {
      const edit = el('div', 'session-edit');
      const field = el('input'); field.value = s.name || ''; field.setAttribute('aria-label', 'Chat name'); field.maxLength = 120;
      const save = async () => { const name = field.value.trim(); if (name) await window.publik.renameSession(s.path, name).catch(e => showError(e.message)); await load(); };
      field.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); field.onblur = null; void save(); } else if (e.key === 'Escape') void load(); };
      field.onblur = () => void load();
      edit.append(field); main.replaceWith(edit); actions.remove(); field.focus(); field.select();
    };
    actions.append(fork, rename);
    row.append(main, actions);
    list.append(row);
  }
}

/** Reload the list (after a task settles, a chat is named, or the conversation is replaced). */
export function refreshSessions() { if (!$('workspace').hidden) void load(); }

/** Show the chats sidebar (the /chats command). */
export function toggleSessions(force) {
  const space = $('workspace');
  const hide = force === undefined ? !space.classList.contains('sidebar-hidden') : !force;
  space.classList.toggle('sidebar-hidden', hide);
  if (!hide) void load();
}

const baseName = path => String(path || '').replace(/\/+$/, '').split(/[\\/]/).pop() || String(path || '');
export function initSessions() {
  $('sessions-btn').onclick = () => toggleSessions();
  let lastName = null; let lastWorkspace = null;
  subscribe(state => {
    if (!state.provider) return;
    $('project').textContent = state.workspace ? baseName(state.workspace) : '';
    $('ws-path').textContent = (state.workspace || '').replace(/^\/Users\/[^/]+/, '~'); $('ws-path').title = state.workspace || '';
    if (state.sessionName !== lastName || state.workspace !== lastWorkspace) { lastName = state.sessionName; lastWorkspace = state.workspace; refreshSessions(); }
  });
  // A new, resumed or forked session replaces the conversation: the list changes with it.
  window.publik.onHistory(() => refreshSessions());
  // On a narrow window the chats list floats over the transcript, so it starts closed and follows the window size.
  const narrow = window.matchMedia('(max-width: 820px)');
  narrow.addEventListener('change', () => { if (!$('workspace').hidden) toggleSessions(!narrow.matches); });
  window.publik.onWorkspace(() => {
    toggleSessions(window.innerWidth > 820);
    refreshSessions();
  });
}
