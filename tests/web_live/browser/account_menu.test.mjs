// The one small menu behind the gear (platform/web/shell/account_menu.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {openAccountMenu} from '../../../platform/web/shell/account_menu.js';
import {pageDocument} from './page_dom.mjs';

function rows(change = {}, options = {}) {
  const document = pageDocument(), anchor = document.createElement('button');
  document.defaultView = {innerWidth: 1600, innerHeight: 900, setTimeout: work => work(), addEventListener() {}, removeEventListener() {}, matchMedia: () => ({matches: false, addEventListener() {}}), navigator: {}, location: new URL('http://127.0.0.1/'), ...change};
  document.body.append(anchor);
  const menu = openAccountMenu(anchor, options), words = menu.root.querySelectorAll('button').map(node => node.textContent);
  menu.close();
  return {words, menu};
}

test('settings, the theme and the language stand first on every page; what a page or server lacks is not shown', () => {
  const plain = rows().words;
  assert.deepEqual([plain[0], plain[2]], ['설정', 'English']);
  assert.match(plain[1], /^(어두운|밝은) 화면$/);
  for (const absent of ['출처', '내 계정', '접속 현황', '로그아웃', '업데이트 내역']) assert.equal(plain.includes(absent), false, absent);
});

test('a hosted server adds the account, a page its sources', () => {
  const {words} = rows({aerodtHosted: true, aerodtMonitor: true, aerodtUpdates: {version: '0.8', updates: [{version: '0.8', date: '', notes: []}]}}, {credits() {}});
  for (const present of ['출처', '업데이트 내역', '내 계정', '접속 현황', '로그아웃']) assert.equal(words.includes(present), true, present);
  assert.equal(new Set(words).size, words.length, 'nothing twice');
});
