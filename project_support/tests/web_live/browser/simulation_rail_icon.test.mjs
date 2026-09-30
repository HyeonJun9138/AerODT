import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
test('available Simulation rail icon uses the shared full-opacity style, not the obsolete preparing state',()=>{
  const html=readFileSync(new URL('../../../../user_application/web/index.html',import.meta.url),'utf8');
  const button=html.match(/<button\b[^>]*id="mode-simulation"[^>]*>/)?.[0];
  assert.ok(button);
  assert.match(button,/class="rail-button"/);
  assert.doesNotMatch(button,/data-state="preparing"|준비 중|disabled|style=/);
});

test('Env Setting sits beside Simulation in the UAM-only rail',()=>{
  const html=readFileSync(new URL('../../../../user_application/web/index.html',import.meta.url),'utf8');
  const simulation=html.indexOf('id="mode-simulation"');
  const environment=html.indexOf('id="mode-environment"');
  const library=html.indexOf('id="mode-library"');
  assert.ok(simulation>=0&&simulation<environment&&environment<library);
  assert.match(html.slice(simulation,library),/data-domain-only="uam"[^>]*hidden><button id="mode-environment"/);
});
