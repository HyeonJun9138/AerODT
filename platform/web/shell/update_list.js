// What changed in which version, as the server tells it (shell/server_notice.js) and as 설정 > 정보 shows it. The texts
// are the server's own in both languages and are written as plain text.
import {buildElement} from '../dom_builder.js';

export const updatesOf = document => document?.defaultView?.aerodtUpdates ?? {version: '', updates: []};
export const updatesKnown = document => updatesOf(document).updates.length > 0;
export function updateList(document, updates = [], language = 'ko') {
  const el = (tag, props, ...children) => buildElement(document, tag, props, ...children);
  if (!updates.length) return [el('p', {class: 'set-none', text: language === 'en' ? 'No updates' : '내역 없음'})];
  // Versions of one day that say the same are one entry: the first and the last of them.
  const said = entry => JSON.stringify([entry.date, entry[language] ?? entry.ko ?? []]), entries = [];
  for (const entry of updates) {
    const last = entries.at(-1);
    if (last && said(last) === said(entry)) last.first = entry.version; else entries.push({...entry});
  }
  return entries.map(entry => el('article', {class: 'set-update'},
    el('h4', {}, el('b', {text: (entry.first ? 'v' + entry.first + ' ~ ' : '') + 'v' + entry.version}), el('time', {datetime: entry.date, text: entry.date})),
    el('ul', {}, ...(entry[language] ?? entry.ko ?? []).map(text => el('li', {text})))));
}
