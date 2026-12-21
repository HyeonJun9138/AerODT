// The home's start buttons side by side are one size (2026-12-17, the user, of 시뮬레이션 시작 beside 실시간 운항
// 모니터링 on a phone: "버튼 사이즈좀 맞춰"). On a phone the row was shared by the buttons' text lengths, and the focus
// the home puts on its first button for a keyboard was drawn as a ring round that one button only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const root = new URL('../../../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');

test('buttons side by side are as wide as the widest of them, and share a phone\'s row equally', () => {
  const css = read('user_application/web/shell/task_directory.css');
  assert.match(css, /#home \.task-actions:has\(> \.task-button--secondary\)\{display:grid;grid-auto-flow:column;grid-auto-columns:minmax\(0,1fr\);\s*width:max-content;max-width:100%\}/);
  assert.match(css, /#home \.task-actions:has\(> \.task-button--secondary\)>\.task-button\{justify-content:center;text-align:center\}/);
  // Below 500 px the row is the phone's width, after the rule above so it wins.
  const narrow = css.indexOf('@media(max-width:500px)'), rule = css.indexOf('#home .task-actions:has(> .task-button--secondary){display:grid');
  assert.ok(rule > 0 && narrow > rule);
  assert.match(css.slice(narrow), /\.task-actions,#home \.task-actions:has\(> \.task-button--secondary\)\{width:100%\}/);
});

test('a touch screen draws no focus ring until a key is used, and the next touch takes it away', () => {
  const css = read('user_application/web/shell/task_directory.css');
  assert.match(css, /@media \(hover:none\) and \(pointer:coarse\)\{#home:not\(\[data-keys\]\) :focus-visible\{outline-color:transparent\}\}/);
  const home = read('user_application/web/shell/home_screen.js');
  assert.match(home, /if\(\['Tab','ArrowRight','ArrowLeft','ArrowDown','ArrowUp','Home','End'\]\.includes\(event\.key\)\)this\.root\.dataset\.keys='true';/);
  assert.match(home, /this\.point=\(\)=>\{if\(this\.root\.dataset\)delete this\.root\.dataset\.keys;\};/);
  assert.match(home, /root\.addEventListener\?\.\('pointerdown',this\.point\);/);
  assert.match(home, /this\.root\.removeEventListener\?\.\('pointerdown',this\.point\);/);
});
