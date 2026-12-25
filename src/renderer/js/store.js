// store.js — one small state object and subscribers. No framework: each module subscribes to the part it draws.
let state = { working: false, tab: 'publik', streaming: false };
const subscribers = new Set();
export const getState = () => state;
/** Merge a patch and notify every subscriber with (next, previous). */
export function setState(patch) {
  const previous = state;
  state = { ...state, ...patch };
  for (const fn of subscribers) fn(state, previous);
}
export function subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); }
