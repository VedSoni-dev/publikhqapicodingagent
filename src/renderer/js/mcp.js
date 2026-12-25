// mcp.js — the MCP servers card (Settings): add, enable/disable and remove servers. Secrets go to the main
// process once and never come back: the list only ever shows the names of env vars and headers.
import { $, el } from './util.js';
import { act } from './home.js';

function pairs(text, separator) {
  const out = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const at = line.indexOf(separator);
    if (at < 1) throw new Error(`Write each line as NAME${separator}value.`);
    out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return out;
}

function renderList(view) {
  const list = $('mcp-list'); list.replaceChildren();
  if (!view.servers.length) list.append(el('li', 'hint', 'No servers yet.'));
  for (const s of view.servers) {
    const li = el('li'); li.dataset.name = s.name;
    const box = el('input'); box.type = 'checkbox'; box.checked = s.enabled; box.setAttribute('aria-label', `Use ${s.name}`);
    box.onchange = () => act(async () => { renderList(await window.publik.mcpToggle(s.name, box.checked)); });
    const info = el('span', 'grow');
    info.append(el('strong', null, s.name), el('code', null, s.url ?? [s.command, ...s.args].join(' ')));
    const keys = [...s.envKeys.map(k => `env ${k}`), ...s.headerKeys.map(k => `header ${k}`)];
    if (keys.length) info.append(el('span', 'hint', `Secrets stored: ${keys.join(', ')}`));
    const remove = el('button', 'btn plain danger small', 'Remove'); remove.type = 'button';
    remove.onclick = () => act(async () => { renderList(await window.publik.mcpRemove(s.name)); });
    li.append(box, info, remove); list.append(li);
  }
  const status = $('mcp-status');
  status.hidden = !view.running; status.textContent = view.active.length ? `Running here: ${view.active.join(', ')}` : 'None running in this project';
  const note = $('mcp-note');
  note.hidden = view.encryption;
  note.textContent = view.encryption ? '' : 'Secure storage is unavailable here, so servers that need secrets cannot be saved.';
}

function syncKind() {
  const http = $('mcp-kind').value === 'http';
  for (const id of ['mcp-command-label', 'mcp-args-label', 'mcp-env-label']) $(id).hidden = http;
  for (const id of ['mcp-url-label', 'mcp-headers-label']) $(id).hidden = !http;
}

export function initMcp() {
  $('mcp-kind').onchange = syncKind;
  $('mcp-form').onsubmit = event => {
    event.preventDefault();
    void act(async () => {
      const http = $('mcp-kind').value === 'http';
      const input = http
        ? { name: $('mcp-name').value.trim(), url: $('mcp-url').value.trim(), headers: pairs($('mcp-headers').value, ':') }
        : { name: $('mcp-name').value.trim(), command: $('mcp-command').value.trim(), args: $('mcp-args').value.split('\n').map(a => a.trim()).filter(Boolean), env: pairs($('mcp-env').value, '=') };
      const view = await window.publik.mcpSave(input);
      renderList(view);
      $('mcp-form').reset(); syncKind(); // the secrets leave the page as soon as they are saved
    });
  };
  syncKind();
  void window.publik.mcpList().then(renderList).catch(() => {});
  // The list also reflects which servers are running, which changes when a project opens.
  window.publik.onWorkspace(() => { void window.publik.mcpList().then(renderList).catch(() => {}); });
  window.publik.onHome(() => { void window.publik.mcpList().then(renderList).catch(() => {}); });
}
