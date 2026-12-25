// home.js — the first screen: connect Publik or your own key, pick a tier, open a project. Plus the shared `act()` runner.
import { $, dollars, money } from './util.js';
import { getState, setState, subscribe } from './store.js';

let shownOwn = null;

/** Run a UI action: show errors in the banner, and never overlap two actions. */
export async function act(action) {
  if (getState().working) return;
  setState({ working: true }); $('error').hidden = true;
  try { const next = await action(); if (next?.provider) setState(next); }
  catch (error) { $('error').textContent = error.message; $('error').hidden = false; }
  finally { setState({ working: false }); }
}

function renderHome(state) {
  if (!state.provider) return; // the first state has not arrived yet
  $('project').textContent = state.workspace || 'Your laptop. Your projects.';
  $('connected').textContent = state.provider === 'own' ? 'Your API connected' : state.provider === 'publik' ? 'Publik connected' : 'Get started';
  $('disclosure').textContent = state.disclosure;
  $('consent-panel').hidden = state.provider === 'publik';
  $('wallet-panel').hidden = state.provider !== 'publik';
  $('switch-publik').hidden = state.provider !== 'own';
  $('token-note').hidden = state.tokenReady || state.provider === 'publik';
  $('connect').disabled = !state.tokenReady || !$('consent').checked || state.working;
  $('open-project').disabled = state.provider === 'needs_own_key' || state.busy || state.working;
  $('open-project').firstChild.textContent = state.busy ? 'Starting coding engine… ' : 'Choose a project folder ';
  $('tier-label').hidden = state.provider === 'own';
  $('running-actions').hidden = !state.running;
  $('balance').textContent = state.balanceHeader ? `${money(state.balanceHeader)} of Publik balance` : state.balanceMicros === null ? 'Refresh to check balance' : `${dollars(state.balanceMicros)}${state.balanceMicros === 0 && !state.linked ? ' · link this computer' : ' of Publik balance'}`;
  $('cost').textContent = state.cost || '';
  $('link-account').firstChild.textContent = state.linked ? 'Add a plan or pack ' : 'Link this computer & pick a plan ';
  $('payment').hidden = !state.payment;
  $('payment-message').textContent = state.payment?.message || '';
  $('payment-link').hidden = !state.payment?.url;
  $('notice').hidden = !state.notice;
  $('notice').textContent = state.notice || '';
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
  $('open-project').onclick = () => act(() => window.publik.launch($('tier').value));
  $('account').onclick = $('brand').onclick = () => act(() => window.publik.home());
  $('resume').onclick = () => act(() => window.publik.resume());
  $('stop').onclick = () => act(() => window.publik.stop());
  $('source').onclick = () => act(() => window.publik.openLink('source'));
  window.publik.onState(next => setState(next));
  window.publik.onHome(() => { $('home').hidden = false; $('workspace').hidden = true; });
  window.publik.onWorkspace(() => { $('home').hidden = true; $('workspace').hidden = false; $('input').focus(); });
  void act(async () => { const initial = await window.publik.state(); if (initial.provider === 'own') selectTab('own'); return initial; });
}
