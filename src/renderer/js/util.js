export const $ = id => document.getElementById(id);
export const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
export const short = (value, n = 80) => { const t = String(value ?? ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
export const dollars = micros => `$${(micros / 1e6).toFixed(2)}`;
/** Per-task costs are often fractions of a cent, so show four places below one cent. */
export const fine = micros => (micros > 0 && micros < 10000 ? `$${(micros / 1e6).toFixed(4)}` : dollars(micros));
// x-publik-balance is a whole number of micro-dollars; show dollars, and anything else (a pre-formatted value) as it came.
export const money = value => /^\d+$/.test(String(value)) ? dollars(Number(value)) : String(value);

const SVG = 'http://www.w3.org/2000/svg';
const ICONS = {
  fork: '<circle cx="4.5" cy="3.5" r="1.4"/><circle cx="4.5" cy="12.5" r="1.4"/><circle cx="11.5" cy="5.5" r="1.4"/><path d="M4.5 4.9v6.2M11.5 6.9c0 2.4-3.5 2-6.2 4"/>',
  pencil: '<path d="M3 13l.6-2.7 6.9-6.9a1.3 1.3 0 0 1 1.8 0l.3.3a1.3 1.3 0 0 1 0 1.8L5.7 12.4z"/>',
  folder: '<path d="M2 5.2c0-.7.5-1.2 1.2-1.2h2.6l1.4 1.5h5.6c.7 0 1.2.5 1.2 1.2v4.9c0 .7-.5 1.2-1.2 1.2H3.2c-.7 0-1.2-.5-1.2-1.2z"/>',
  info: '<circle cx="8" cy="8" r="6.2"/><path d="M8 4.8v3.8M8 11.1v.1"/>',
  warn: '<path d="M8 2.6 14 13H2z"/><path d="M8 6.6v3M8 11.4v.1"/>',
};
/** A small inline icon (static, from the table above; never page or model text). */
export function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16'); svg.setAttribute('class', 'ico'); svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[name];
  return svg;
}

/** Errors from any action appear in one calm message at the top of the window, whichever screen is showing. */
export function showError(message) { $('error-text').textContent = message; $('error').hidden = false; }
export function clearError() { $('error').hidden = true; $('error-text').textContent = ''; }
