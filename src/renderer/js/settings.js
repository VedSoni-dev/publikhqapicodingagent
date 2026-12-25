// settings.js — the Settings sheet: the connection summary and MCP tools. Opens over whichever screen is showing.
import { $, dollars, money } from './util.js';
import { getState, subscribe } from './store.js';
import { act } from './home.js';

let opener = null;

function describe(state) {
  if (!state.provider) return '';
  if (state.provider === 'own') return `Your own API: ${state.own?.model ?? 'no model set'} at ${state.own ? new URL(state.own.baseURL).host : 'an endpoint'}.`;
  if (state.provider === 'publik') {
    const balance = state.balanceHeader ? money(state.balanceHeader) : state.balanceMicros != null ? dollars(state.balanceMicros) : null;
    return balance ? `Publik, with ${balance} of balance.` : 'Publik. Refresh on the first screen to see your balance.';
  }
  return 'Not connected yet.';
}

export function openSettings() {
  const sheet = $('settings');
  if (!sheet.hidden) return;
  opener = document.activeElement;
  $('settings-account').textContent = describe(getState());
  $('settings-home').hidden = !$('home').hidden; // only useful from the workspace
  sheet.hidden = false;
  $('settings-close').focus();
}
export function closeSettings() {
  $('settings').hidden = true;
  if (opener && document.contains(opener)) opener.focus();
  opener = null;
}

export function initSettings() {
  $('account').onclick = $('ws-settings').onclick = openSettings;
  $('settings-close').onclick = closeSettings;
  $('settings').addEventListener('mousedown', e => { if (e.target === $('settings')) closeSettings(); });
  $('settings-home').onclick = () => { closeSettings(); void act(() => window.publik.home()); };
  $('settings-source').onclick = () => act(() => window.publik.openLink('source'));
  $('settings').addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); closeSettings(); return; }
    if (e.key !== 'Tab') return;
    // Keep Tab inside the sheet while it is open.
    const focusable = [...$('settings').querySelectorAll('button, input, select, textarea')].filter(n => !n.closest('[hidden]') && !n.disabled);
    if (!focusable.length) return;
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  subscribe(state => { if (!$('settings').hidden) $('settings-account').textContent = describe(state); });
  window.publik.onSettings(openSettings);
}
