// Contrast check for the colour tokens in src/renderer/style.css, light and dark (WCAG 2 ratios).
//   node scripts/check-contrast.mjs        # exits 1 if a text pair is under 4.5:1 (3:1 for large or non-text pairs)
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/renderer/style.css', import.meta.url), 'utf8');
const rootBlock = css.match(/:root\s*{([\s\S]*?)\n}/)[1];
const darkBlock = css.match(/prefers-color-scheme: dark\)\s*{\s*:root\s*{([\s\S]*?)\n\s*}\s*}/)[1];
const read = block => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));
const light = read(rootBlock);
const dark = { ...light, ...read(darkBlock) };

function parse(value) {
  const hex = value.match(/^#([0-9a-f]{6})$/i);
  if (hex) { const n = parseInt(hex[1], 16); return [n >> 16, (n >> 8) & 255, n & 255, 1]; }
  const rgba = value.match(/^rgba?\(([^)]+)\)$/);
  if (rgba) { const p = rgba[1].split(',').map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; }
  throw new Error(`cannot read colour: ${value}`);
}
const over = (top, under) => { const a = top[3]; return [0, 1, 2].map(i => Math.round(top[i] * a + under[i] * (1 - a))).concat(1); };
const lum = ([r, g, b]) => { const f = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// [foreground token, background token(s) in paint order, minimum ratio, what it is]
const pairs = [
  ['text', ['bg'], 4.5, 'body text'], ['text', ['bg-sidebar'], 4.5, 'sidebar text'], ['text', ['bg-sunken'], 4.5, 'text on grouped surface'],
  ['text', ['bg-raised'], 4.5, 'text on raised surface'], ['text', ['bg-sunken', 'fill-strong'], 4.5, 'text on selected row'],
  ['text-2', ['bg'], 4.5, 'secondary text'], ['text-2', ['bg-sidebar'], 4.5, 'secondary text in sidebar'], ['text-2', ['bg-sunken'], 4.5, 'secondary text on group'],
  ['text-2', ['bg-raised'], 4.5, 'secondary text on raised'], ['text-2', ['bg-sidebar', 'fill-strong'], 4.5, 'secondary text on selected sidebar row'],
  ['text-2', ['bg', 'fill'], 4.5, 'secondary text on a chip'], ['text-3', ['bg'], 3, 'line numbers and placeholders (non-essential)'],
  ['accent-text', ['bg'], 4.5, 'links'], ['accent-text', ['bg-sunken'], 4.5, 'links on group'], ['on-accent', ['accent'], 4.5, 'primary button label'],
  ['ok', ['bg'], 4.5, 'added counts and status'], ['ok', ['bg-sunken'], 4.5, 'status on group'], ['danger', ['bg'], 4.5, 'removed counts, destructive text'],
  ['danger', ['bg-sunken'], 4.5, 'destructive text on group'], ['danger', ['bg-raised'], 4.5, 'risk text on card'], ['warn', ['bg', 'warn-tint'], 4.5, 'warning icon and text on tint'],
  ['text', ['bg', 'warn-tint'], 4.5, 'text on warning tint'], ['text-2', ['bg', 'warn-tint'], 4.5, 'secondary text on warning tint'],
  ['text', ['bg', 'add-bg'], 4.5, 'code on added line'], ['text', ['bg', 'del-bg'], 4.5, 'code on removed line'],
  ['text-2', ['bg', 'add-gutter'], 4.5, 'line numbers on added gutter'], ['text-2', ['bg', 'del-gutter'], 4.5, 'line numbers on removed gutter'],
  ['accent', ['bg'], 3, 'focus ring and selection (non-text)'],
];
let failed = 0;
for (const [name, tokens] of [['light', light], ['dark', dark]]) {
  for (const [fg, bgs, min, what] of pairs) {
    const under = bgs.reduce((acc, key) => over(parse(tokens[key]), acc), [255, 255, 255, 1]);
    const top = over(parse(tokens[fg]), under);
    const r = ratio(top, under);
    const ok = r >= min;
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(5)} ${r.toFixed(2).padStart(5)}:1 (need ${min})  ${what}  [${fg} on ${bgs.join(' + ')}]`);
  }
}
if (failed) { console.error(`${failed} pair(s) under the minimum`); process.exit(1); }
console.log('All pairs pass.');
