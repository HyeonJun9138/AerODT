// One version for the whole product (2026-12-17, the user: "메인 화면 카드 고르는 화면 하단은 왜 아직 0.1.0이지, 전체적으로
// 한곳에서 받아서 바꿔지게"). The server counts it (simulation_host/release.py BASE plus a patch per changed build) and
// every page that shows it is filled from there by shell/server_notice.js; no page writes a version of its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const root = new URL('../../../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');

test('every page that shows the version takes it from the server, the home screen\'s foot included', () => {
  const home = read('user_application/web/index.html');
  assert.match(home, /<p class="home-foot">\s*<span>AERODT \/ KADA<\/span>\s*<button[^>]+id="home-updates"[^>]*>[\s\S]*?<span data-server-version><\/span>/);
  assert.match(home, /<script type="module" src="\/static\/shell\/server_notice\.js"><\/script>/);
  for (const page of ['index.html', 'hosting/login.html', 'hosting/account.html', 'hosting/monitor.html'])
    assert.ok(!/\bv\d+\.\d+\.\d+\b/.test(read(`user_application/web/${page}`)), `${page} writes no version of its own`);
  assert.match(read('user_application/web/shell/server_notice.js'),
    /document\.querySelectorAll\('\[data-server-version\]'\)\.forEach\(el => \{ el\.textContent = 'v' \+ version; \}\);/);
  assert.match(read('user_application/web/shell/shell.css'), /\.home-foot \[data-server-version\]\{font:inherit\}/);
});

test('the native build reads the same release base', () => {
  const base = read('user_application/apps/simulation_host/release.py').match(/^BASE = "(\d+\.\d+)"/m)?.[1];
  assert.ok(base, 'release.py holds the base');
  const cmake = read('CMakeLists.txt');
  assert.match(cmake, /file\(STRINGS "\$\{CMAKE_CURRENT_LIST_DIR\}\/user_application\/apps\/simulation_host\/release\.py" AERODT_RELEASE_BASE/);
  assert.match(cmake, /project\(AeroDT VERSION \$\{AERODT_RELEASE_BASE\}\.0 LANGUAGES CXX\)/);
  assert.ok(!/project\(AeroDT VERSION \d/.test(cmake), 'no number of its own');
});
