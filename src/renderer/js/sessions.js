// sessions.js — saved chats for the open project: list, resume, fork, rename.
import { $, el } from './util.js';
import { act } from './home.js';

const ago = ms => {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  return new Date(ms).toLocaleDateString();
};

async function load() {
  const panel = $('sessions-panel'); const list = $('sessions-list');
  let data;
  try { data = await window.publik.sessions(); } catch (error) { list.replaceChildren(el('p', 'hint', error.message)); return; }
  list.replaceChildren();
  if (!data.sessions.length) list.append(el('p', 'hint', 'No saved chats for this project yet.'));
  for (const s of data.sessions) {
    const row = el('li', 'session'); row.dataset.path = s.path;
    const current = s.path === data.current;
    const title = el('span', 'title', s.title);
    const meta = el('span', 'hint', `${ago(s.modified)} · ${s.messages} messages${s.forked ? ' · fork' : ''}${current ? ' · open now' : ''}`);
    const resume = el('button', 'quiet small', 'Resume'); resume.disabled = current;
    const fork = el('button', 'quiet small', 'Fork');
    const rename = el('button', 'quiet small', 'Rename');
    resume.onclick = () => act(() => window.publik.resumeSession(s.path));
    fork.onclick = () => act(() => window.publik.forkSession(s.path));
    rename.onclick = () => {
      const field = el('input'); field.value = s.name || ''; field.setAttribute('aria-label', 'Chat name'); field.maxLength = 120;
      const save = async () => { const name = field.value.trim(); if (name) await window.publik.renameSession(s.path, name).catch(e => { $('error').textContent = e.message; $('error').hidden = false; }); await load(); };
      field.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); field.onblur = null; void save(); } else if (e.key === 'Escape') void load(); };
      field.onblur = () => void load();
      title.replaceChildren(field); field.focus(); field.select();
    };
    row.append(title, meta, el('span', 'actions', ''));
    row.lastChild.append(resume, fork, rename);
    list.append(row);
  }
  panel.hidden = false;
}

export function toggleSessions(force) {
  const panel = $('sessions-panel');
  const open = force ?? panel.hidden;
  if (open) void load(); else panel.hidden = true;
}
export function initSessions() {
  $('sessions-btn').onclick = () => toggleSessions();
  $('sessions-close').onclick = () => toggleSessions(false);
  // A new, resumed or forked session replaces the conversation: the list is out of date and closes with it.
  window.publik.onHistory(() => { $('sessions-panel').hidden = true; });
}
