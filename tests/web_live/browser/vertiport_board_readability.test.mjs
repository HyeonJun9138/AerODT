import {browserResourceFile} from './web_resource_paths.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement, fakeDocument} from './fake_dom.mjs';
import {VertiportPanel} from '../../../solutions/aam/integrated_operations/ui/operations/vertiport_panel.js';

test('live board preserves full identifiers, titles and aircraft navigation', () => {
  const selected=[], panel=new VertiportPanel({document:fakeDocument,onFocusAircraft:id=>selected.push(id)});
  panel.live={clock:'06:47:55',inbound:[{flight_id:'FPL000012',aircraft_id:'UAM0012',origin:'VP002',airborne:true}],outbound:[],holding:[]};
  const host=new FakeElement('div');panel.fillLiveBoard(host);
  const table=host.querySelector('.vp-board-live'), row=table.querySelector('tbody').children[0];
  for(const [i,id] of ['FPL000012','UAM0012'].entries()){
    assert.equal(row.children[i].textContent,id);assert.equal(row.children[i].getAttribute('title'),id);
  }
  row.click();assert.deepEqual(selected,['UAM0012']);
  row.onkeydown({key:'Enter',preventDefault(){}});assert.deepEqual(selected,['UAM0012','UAM0012']);
});

test('live board has readable fixed identity columns and horizontal overflow fallback', () => {
  const css=readFileSync(new URL('../../../platform/web/vertiport_panel.css',import.meta.url),'utf8');
  assert.match(css,/\.vp-board\.vp-board-live\{min-width:640px\}/);
  assert.match(css,/\.vp-board-live th:first-child\{width:110px\}/);
  assert.match(css,/\.vp-board-live th:nth-child\(2\)\{width:100px\}/);
  assert.match(css,/\.vp-board-live td:nth-child\(-n\+2\).*overflow-wrap:anywhere/);
});

// The deck drawing sizes its names from the room it is given. In the 이해관계자 window beside the map the console
// is 600-850 px wide; beside the board the drawing's column was about 300 px and the names fell to 8-10 px.
test('a console narrower than 850 px puts the board under the deck drawing, and the drawing keeps its height', () => {
  const read=name=>readFileSync(browserResourceFile('/static/'+name),'utf8');
  const css=read('vertiport_panel.css'),stakeholder=read('stakeholder_workspace.css');
  const narrow=css.slice(css.indexOf('@container vp-console (max-width:850px)'));
  const block=narrow.slice(0,narrow.indexOf('}}')+2);
  assert.match(block,/\.vp-console\.stakeholder-console>div\.vp-console-body\{grid-template-columns:minmax\(0,1fr\)/,
    'one column, with a selector that outranks the 이해관계자 sheet');
  assert.ok(stakeholder.includes('.vp-console.stakeholder-console .vp-console-body{'),'the rule it has to outrank is still the one it names');
  for(const [query,minimum] of [['(max-width:850px)',230],['(max-width:580px)',230]]){
    const rule=css.slice(css.indexOf('@container vp-console '+query));
    const height=Number(rule.match(/\.vp-console-left \.vp-layout\{height:(\d+)px\}/)?.[1]);
    assert.ok(height>=minimum,`${query}: the drawing keeps ${minimum} px or more`);
  }
  assert.ok(Number(css.match(/\.vp-console-left \.vp-layout\{height:(\d+)px\}/)[1])>=240);
  for(const size of css.matchAll(/font-size:(\d+(?:\.\d+)?)px/g))assert.ok(Number(size[1])>=11,`no word under 11 px (${size[0]})`);
});
