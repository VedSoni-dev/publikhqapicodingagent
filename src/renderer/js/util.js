export const $ = id => document.getElementById(id);
export const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
export const short = (value, n = 80) => { const t = String(value ?? ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
export const dollars = micros => `$${(micros / 1e6).toFixed(2)}`;
/** Per-task costs are often fractions of a cent, so show four places below one cent. */
export const fine = micros => (micros > 0 && micros < 10000 ? `$${(micros / 1e6).toFixed(4)}` : dollars(micros));
// x-publik-balance is a whole number of micro-dollars; show dollars, and anything else (a pre-formatted value) as it came.
export const money = value => /^\d+$/.test(String(value)) ? dollars(Number(value)) : String(value);
