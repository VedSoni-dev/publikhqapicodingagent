// home.js — the first screen: connect Publik or your own key, then pick a folder. Plus the shared `act()` runner.
import { $, el, dollars, money, icon, showError, clearError } from './util.js';
import { getState, setState, subscribe } from './store.js';

let shownOwn = null;
let shownRecent = null;

/** Run a UI action: show errors in one calm message, and never overlap two actions. */
export async function act(action) {
  if (getState().working) return;
  setState({ working: true }); clearError();
  try { const next = await action(); if (next?.provider) setState(next); }
  catch (error) { showError(error.message); }
  finally { setState({ working: false }); }
}

function renderRecent(state) {
  const key = JSON.stringify((state.recent || []).map(r => r.path));
  if (key === shownRecent) return;
  shownRecent = key;
  const list = $('recent-list'); list.replaceChildren();
  list.hidden = !(state.recent || []).length;
  for (const r of state.recent || []) {
    const li = el('li'); const b = el('button'); b.type = 'button';
    b.setAttribute('aria-label', `Open ${r.name}`); b.title = r.path;
    b.append(icon('folder'), el('span', 'name', r.name), el('span', 'path', r.path));
    // Read the tier before act(): act() re-renders from saved state.
    b.onclick = () => { const tier = $('tier').value; void act(() => window.publik.launch(tier, r.path)); };
    li.append(b); list.append(li);
  }
}

function renderHome(state) {
  if (!state.provider) return; // the first state has not arrived yet
  const connected = state.provider === 'own' || state.provider === 'publik';
  $('connected').textContent = state.provider === 'own' ? 'Your API connected' : state.provider === 'publik' ? 'Publik connected' : 'Get started';
  $('connected').classList.toggle('on', connected);
  $('disclosure').textContent = state.disclosure;
  $('consent-panel').hidden = state.provider === 'publik';
  $('wallet-panel').hidden = state.provider !== 'publik';
  $('switch-publik').hidden = state.provider !== 'own';
  $('token-note').hidden = state.tokenReady || state.provider === 'publik';
  $('connect').disabled = !state.tokenReady || !$('consent').checked || state.working;
  $('open-project').disabled = state.provider === 'needs_own_key' || state.busy || state.working;
  $('open-project').querySelector('.label').textContent = state.busy ? 'Starting…' : 'Choose a project folder';
  $('starting').hidden = !state.busy;
  $('tier-label').hidden = state.provider === 'own';
  $('running-actions').hidden = !state.running;
  $('balance').textContent = state.balanceHeader ? `${money(state.balanceHeader)} of Publik balance` : state.balanceMicros === null ? 'Refresh to check balance' : `${dollars(state.balanceMicros)}${state.balanceMicros === 0 && !state.linked ? ' · link this computer' : ' of Publik balance'}`;
  $('cost').textContent = state.cost || '';
  $('link-account').querySelector('.label').textContent = state.linked ? 'Add a plan or pack' : 'Link this computer & pick a plan';
  $('payment').hidden = !state.payment;
  $('payment-message').textContent = state.payment?.message || '';
  $('payment-link').hidden = !state.payment?.url;
  $('notice').hidden = !state.notice;
  $('notice').textContent = state.notice || '';
  renderRecent(state);
  for (const b of $('recent-list').querySelectorAll('button')) b.disabled = state.provider === 'needs_own_key' || state.busy || state.working;
  // Fill the form only when the saved connection changes; every render would otherwise undo what is being typed.
  const ownKey = state.own ? `${state.own.baseURL}\n${state.own.model}` : null;
  if (state.own && ownKey !== shownOwn) { $('base-url').value = state.own.baseURL; $('own-model').value = state.own.model; }
  shownOwn = ownKey;
  // A saved key is never sent back to this page, so say it is saved instead of showing an empty, required field.
  const saved = state.provider === 'own' && state.own;
  $('api-key').required = !saved;
  $('api-key').placeholder = saved ? 'Saved. Paste a new key only to replace it' : 'Your API key';
  $('own-saved').hidden = !saved;
  $('own-saved').textContent = saved ? `Saved. Using ${state.own.model} at ${new URL(state.own.baseURL).host}. Next: choose a project folder below.` : '';
}

function selectTab(value) {
  setState({ tab: value });
  $('publik-panel').hidden = value !== 'publik'; $('own-panel').hidden = value !== 'own';
  for (const name of ['publik', 'own']) { $(name + '-tab').classList.toggle('active', name === value); $(name + '-tab').setAttribute('aria-pressed', String(name === value)); }
}

export function initHome() {
  subscribe(renderHome);
  $('publik-tab').onclick = () => selectTab('publik');
  $('own-tab').onclick = () => selectTab('own');
  $('consent').onchange = () => renderHome(getState());
  $('connect').onclick = () => act(() => window.publik.provision($('consent').checked));
  $('refresh').onclick = () => act(() => window.publik.refresh());
  $('link-account').onclick = () => act(() => window.publik.openLink(getState().accountLink ? 'account' : 'dashboard'));
  $('payment-link').onclick = () => act(() => window.publik.openLink('payment'));
  $('switch-publik').onclick = () => act(() => window.publik.usePublik());
  $('own-panel').onsubmit = event => {
    event.preventDefault();
    void act(async () => {
      const result = await window.publik.saveOwn({ baseURL: $('base-url').value, apiKey: $('api-key').value, model: $('own-model').value, remember: $('remember').checked });
      $('api-key').value = '';
      return result;
    }).then(() => { if (getState().provider === 'own') { $('open-project').scrollIntoView({ behavior: 'smooth', block: 'center' }); $('open-project').focus(); } });
  };
  $('open-project').onclick = () => { const tier = $('tier').value; void act(() => window.publik.launch(tier)); };
  $('brand').onclick = () => act(() => window.publik.home());
  $('resume').onclick = () => act(() => window.publik.resume());
  $('stop').onclick = () => act(() => window.publik.stop());
  $('source').onclick = () => act(() => window.publik.openLink('source'));
  $('error-close').onclick = clearError;
  document.documentElement.classList.toggle('mac', /Mac/.test(navigator.userAgent));
  window.publik.onState(next => setState(next));
  window.publik.onHome(() => { $('home').hidden = false; $('workspace').hidden = true; });
  window.publik.onWorkspace(() => { $('home').hidden = true; $('workspace').hidden = false; $('input').focus(); });
  void act(async () => { const initial = await window.publik.state(); if (initial.provider === 'own') selectTab('own'); return initial; });
}
