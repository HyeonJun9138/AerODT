// The frame a page stands in (docs/adr/20261230_gui_v3.md): how the bar gives way when it runs out of line, and the one
// question before a page is left.
import test from 'node:test';
import assert from 'node:assert/strict';
import {BarFit,PageBar} from '../../../platform/web/shell/page_bar.js';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {guardPage,leaveAgreed,leavePage} from '../../../platform/web/shell/leave_guard.js';

const box=(need=0,room=1000)=>({scrollWidth:need,clientWidth:room,querySelector:()=>null});
// A bar whose line needs less at each step; the page has every part or only a title.
function bar(needs,room,parts){
  const levels=[],line={get scrollWidth(){return needs[levels.at(-1)]??0;},clientWidth:room,querySelector:()=>null};
  const page={owns:true,parts,fold:level=>levels.push(level)};
  for(const name of ['docBox','viewBox','stateBox','toolBox','endBox','views','tools'])page[name]=box();
  const fit=new BarFit({bar:line,page:()=>page});fit.measure();
  return levels.at(-1);
}

test('the bar gives way only as far as it has to, and a title that alone names the page stays',()=>{
  const needs=[900,760,600,520,440,400,360,320],full={doc:{},views:{}};
  assert.equal(bar(needs,1000,full),0);assert.equal(bar(needs,800,full),1);assert.equal(bar(needs,620,full),2);
  assert.equal(bar(needs,530,full),3);assert.equal(bar(needs,450,full),4);assert.equal(bar(needs,410,full),5);
  assert.equal(bar(needs,370,full),6);assert.equal(bar(needs,300,full),7,'the picture alone is the very last step');
  assert.equal(bar(needs,410,{doc:null,views:null}),5,'the title stays there and is cut short (frame.css data-title-gives)');
});

test('the second button stands quiet before the blue one, says why it is off, and waits in ⋯ on a narrow bar',()=>{
  const tools=new FakeElement('div'),bar=new PageBar({document:fakeDocument,views:new FakeElement('div'),tools});let flown=0;
  bar.endBox.prepend=node=>{node.parent=bar.endBox;bar.endBox.children.unshift(node);};
  const second={label:'이 기체로 비행',icon:'plane',press:()=>flown++};
  bar.set({menu:()=>[{id:'settings',label:'설정'}],second,primary:{label:'제어기 조정',press(){}}});
  const words=()=>bar.endBox.children.map(node=>node.textContent||node.getAttribute('aria-label'));
  assert.deepEqual(words(),['더보기','이 기체로 비행','제어기 조정']);
  assert.equal(bar.endBox.querySelectorAll('.adt-btn--primary').length,1);
  bar.set({second:{...second,disabled:true,reason:'기체 준비 중'}});assert.equal(bar.aside.getAttribute('aria-disabled'),'true');
  bar.set({second});bar.fold(1);
  assert.deepEqual(words(),['더보기','제어기 조정']);
  const row=bar.menuRows().find(item=>item.label==='이 기체로 비행');row.press();assert.equal(flown,1);
  bar.fold(0);assert.deepEqual(words(),['더보기','이 기체로 비행','제어기 조정']);
  bar.set({second:null});assert.deepEqual(words(),['더보기','제어기 조정']);
});

test('the main button keeps its word until every other tool but the panel\'s waits in the menu',()=>{
  const page=Object.create(PageBar.prototype),tools=[{id:'view'},{id:'display'},{id:'panel'},{id:'gone',hidden:true}];
  page.parts={tools};
  const waits=level=>{page.level=level;return page.waiting.map(tool=>tool.id);};
  assert.deepEqual([waits(2),waits(3),waits(5),waits(7)],[[],['display'],['view','display'],['view','display']]);
});

const document={};

test('a page without a question is left at once; a question that is null lets go too, and is gone when the page takes it back',async()=>{
  const seen=[];
  await leavePage(()=>seen.push('free'),{document});
  let asked=0;guardPage('flight',()=>{asked++;return null;});
  await leavePage(()=>seen.push(leaveAgreed()),{document});
  assert.deepEqual([seen,asked],[['free',false],1],'nothing was agreed to, so a page may still ask by itself');
  guardPage('flight',()=>{asked++;return null;},()=>false);
  await leavePage(()=>seen.push('elsewhere'),{document});assert.equal(asked,1,'only the page in sight is asked');
  guardPage('flight',null);
  await leavePage(()=>seen.push('last'),{document});assert.equal(seen.at(-1),'last');
});

test('a way out inside a way out does not ask again',async()=>{
  let asked=0;guardPage('flight',()=>{asked++;return null;});
  const seen=[];
  await leavePage(()=>leavePage(()=>seen.push('through'),{document}),{document});
  assert.deepEqual([asked,seen],[1,['through']]);
  guardPage('flight',null);
});
