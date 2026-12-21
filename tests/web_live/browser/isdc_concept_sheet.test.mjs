import {browserResourceFile} from './web_resource_paths.mjs';
// 연구실의 ISDC 위성 노드: a bundled document shown inside the frame, in the same window.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';

const web=name=>browserResourceFile('/static/'+name);
const folder='domains/satellite/isdc_concept/';
const source=readFileSync(web(folder+'concept_sheet_studio.js'),'utf8');
const {ConceptSheetStudio,SHEET,SHEET_TITLE}=await import(web(folder+'concept_sheet_studio.js').href);

test('the document is bundled whole and reaches for nothing outside itself',()=>{
  assert.ok(existsSync(web(folder+'isdc_node_dt_scenarios.html')));
  assert.ok(SHEET.endsWith('/solutions/satellite/verification/ui/isdc_concept/isdc_node_dt_scenarios.html'));
  const sheet=readFileSync(web(folder+'isdc_node_dt_scenarios.html'),'utf8');
  assert.match(sheet,/<title>ISDC 위성 노드 구조, DT, 운용 시나리오<\/title>/);
  assert.equal(SHEET_TITLE,'ISDC 위성 노드 구조, DT, 운용 시나리오');
  // No script, stylesheet, picture or frame from another address, and no request of its own.
  assert.doesNotMatch(sheet,/<(script|img|iframe|link)\b[^>]*\b(src|href)\s*=\s*["']?(https?:)?\/\//i);
  assert.doesNotMatch(sheet,/\bfetch\(|XMLHttpRequest|window\.open\(|_blank/);
});

test('the page opens nothing in a tab, a pop-up or a window over the frame',()=>{
  assert.doesNotMatch(source,/\.open\(/,'no window.open');
  assert.doesNotMatch(source,/showModal\(/,'no modal dialog');
  assert.doesNotMatch(source,/setAttribute\('popover'|popovertarget|showPopover/,'no pop-over');
  assert.doesNotMatch(source,/_blank/,'no link to a new tab');
  // The document writes its own #fragment: it is a document of its own, never inlined.
  assert.match(source,/frame\.src=this\.sheet/);
  assert.doesNotMatch(source,/\.srcdoc\s*=/);
});

test('the page fills the frame under the bar with the document and hands it the keys',async()=>{
  const document=fakeDocument;
  const host=new FakeElement('div');
  let scene=0;
  host.studioFrame={views:new FakeElement('div'),tools:new FakeElement('div'),scene:()=>{scene+=1;}};
  const studio=await new ConceptSheetStudio({document,window:{},host,style:async()=>{},sheet:'/static/sheet.html'}).start();
  assert.equal(scene,1,'the page asks for everything under the bar');
  const root=host.children.at(-1),frame=root.children[0];
  assert.equal(root.className,'concept-sheet');
  assert.equal(frame.tagName.toLowerCase(),'iframe');
  assert.equal(frame.src,'/static/sheet.html');
  assert.equal(frame.getAttribute('aria-label'),SHEET_TITLE);
  assert.equal(frame.getAttribute('title'),null,'no tooltip over the document');
  assert.ok('loading' in root.dataset,'hidden until the document has loaded');
  let focused=0;
  frame.contentWindow={focus:()=>{focused+=1;}};
  frame.onload();
  assert.ok(!('loading' in root.dataset));
  assert.equal(focused,1,'the document gets the focus when it has loaded');
  // Theme changes call activate again: the focus goes back to the document, nothing is rebuilt.
  studio.activate();
  assert.equal(focused,2);
  assert.equal(host.children.filter(child=>child.className==='concept-sheet').length,1);
  studio.deactivate();
  frame.onload();
  assert.equal(focused,2,'a hidden page does not take the focus');
  studio.destroy();
  assert.equal(host.children.filter(child=>child.className==='concept-sheet').length,0);
});

test('the page is wired into the shell under 연구실',()=>{
  const app=readFileSync(web('app.js'),'utf8'),language=readFileSync(web('shell/home_language.js'),'utf8');
  const tasks=readFileSync(web('domains/workspace_tasks.js'),'utf8');
  assert.ok(app.includes(`isdc_concept:()=>import('../../solutions/satellite/verification/ui/isdc_concept/concept_sheet_studio.js')`),'loader');
  assert.ok(app.includes('isdc_concept:host=>pageModules.isdc_concept()\n      .then(({ConceptSheetStudio})=>new ConceptSheetStudio({document,window,host}).start())'),'page');
  assert.ok(language.includes(`'satellite/orbit_sim/isdc_concept': [`),'English name');
  assert.match(tasks,/isdc_concept:\['research','ISDC 위성 노드',/);
});
