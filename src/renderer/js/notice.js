// notice.js — turns a failure message into a calm, plain-language inline note (no red banners).
import { el, icon } from './util.js';

/** What went wrong, in words a person can act on. `message` is whatever the engine or gateway said. */
export function classify(message, online = navigator.onLine) {
  const text = String(message ?? '');
  if (!online || /fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|network|offline|getaddrinfo/i.test(text)) {
    return { kind: 'offline', title: "Can't reach the model", body: "Check your internet connection. Your chat is saved here; send your message again when you're back online." };
  }
  if (/\b(500|502|503|504|529)\b|unavailable|overloaded|bad gateway|timed out|connection failed|interrupted/i.test(text)) {
    return { kind: 'service', title: "The model service isn't responding", body: 'This is usually brief. Your chat is saved; wait a moment and send your message again. If it keeps happening, try another tier.' };
  }
  if (/EACCES|EPERM|operation not permitted|permission denied/i.test(text)) {
    return { kind: 'access', title: "Publik Code can't read that file", body: "This computer hasn't given Publik Code access to that folder. Allow it in System Settings > Privacy & Security > Files & Folders, then try again." };
  }
  return { kind: 'other', title: null, body: text };
}

/** A `.msg.notice` element for the transcript. */
export function noticeEl({ title, body }) {
  const box = el('div', 'msg notice inline warn'); box.setAttribute('role', 'status');
  const inner = el('div', 'inline-body');
  if (title) inner.append(el('strong', null, title));
  if (body) inner.append(el('p', null, body));
  box.append(icon('warn'), inner);
  return box;
}
