// The satellite map's work windows (domains/satellite/workspace.js): Korean names, and a source's state in the status
// words of DESIGN.md 글 for every status the server sends (application.py SourceStatus), never a raw English word.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {SatelliteWorkspace} from '../../../../user_application/web/domains/satellite/workspace.js';

// A window workspace as window_workspace.js keeps it: an entry with its shell, open and minimised, and a close that calls
// the window's onClose. The rail buttons the frame's bar presses, and the shells' hidden marks a MutationObserver reads.
function frame(){
  const made=[],observers=[],fitted=[];
  const buttons=new Map(['live','simulation','prediction','analysis','library'].map(kind=>[`mode-${kind}`,new FakeElement('button')]));
  const paint=entry=>{entry.shell.hidden=!entry.open||entry.minimized;for(const watch of observers)if(watch.target===entry.shell)watch.callback([]);};
  const workspace={
    create(options){
      const node=new FakeElement('div'),entry={id:options.kind,open:true,minimized:false,shell:new FakeElement('section'),onClose:options.onClose};
      made.push({options,node,entry});return {node,entry};
    },
    reveal(node){const entry=made.find(item=>item.node===node).entry;entry.open=true;entry.minimized=false;paint(entry);},
    minimize(entry){entry.minimized=true;paint(entry);},
    close(entry){entry.onClose(entry);entry.open=false;paint(entry);},
    release(node){made.find(item=>item.node===node).released=true;},
    fitHeight(node,content){fitted.push({node,content});},
  };
  class Observer{constructor(callback){this.callback=callback;}observe(target){this.target=target;observers.push(this);}disconnect(){observers.splice(observers.indexOf(this),1);}}
  const document={...fakeDocument,head:new FakeElement('head'),defaultView:{MutationObserver:Observer},
    querySelector:selector=>selector==='link[data-space-view-style]'?{}:null,getElementById:id=>buttons.get(id)??null};
  return {made,observers,fitted,buttons,workspace,ws:new SatelliteWorkspace({document,workspace})};
}
const pressed=button=>[button.getAttribute('aria-expanded'),button.getAttribute('data-work-active')];

function windows(){
  const made=[];
  const workspace={create:options=>{const node=new FakeElement('div');made.push({options,node});return {node,entry:{}};},reveal(){},release(){}};
  // A head that already has the satellite views' style: nothing more is added to it.
  const document={...fakeDocument,head:new FakeElement('head'),querySelector:selector=>selector==='link[data-space-view-style]'?{}:null};
  return {made,ws:new SatelliteWorkspace({document,workspace})};
}
const chip=(node,name)=>{
  const terms=node.querySelectorAll('dt'),values=node.querySelectorAll('dd');
  const at=terms.findIndex(term=>term.textContent===name);
  return at<0?null:values[at].children[0];
};

test('the live window says each source\'s state in the shared status words, the server\'s note on hover',()=>{
  const {made,ws}=windows();
  ws.open('live');
  assert.deepEqual(made.map(entry=>entry.options.label),['실시간 위성']);
  const body=made[0].node.children[0];
  const shown=status=>{
    ws.observe({entities:[],state_time:1_795_000_000,sources:[{id:'celestrak',status,message:'메모'}],detail:{}});
    ws.paintedAt=0;ws.paint({kind:'live',body});
    const node=chip(body,'CelesTrak');return [node.textContent,node.getAttribute('data-tone'),node.getAttribute('title')];
  };
  ws.paintedAt=0;
  assert.deepEqual(['ready','stale','connecting','waiting','paused','stopped','disabled','error'].map(status=>shown(status)[0]),
    ['수신 중','저장 자료','대기','대기','일시정지','연결 실패','연결 필요','연결 실패']);
  assert.deepEqual(shown('ready'),['수신 중','ok','메모']);
  assert.deepEqual(shown('disabled'),['연결 필요','caution','메모']);
  // A status this page does not know is no English word on the page: a dash, the word itself on hover.
  assert.deepEqual(shown('throttled'),['—','idle','메모, throttled']);
  ws.destroy();
});

// 2026-12-19: CelesTrak had answered 403 on 11-26 and the server stopped asking, as it should. The window said 연결 실패
// for three weeks with nothing on the page that could clear the stop (the Library switch of a workspace never reached
// the collector), and nothing said the orbits on the map were three weeks old.
test('a stopped source has 재연결 beside its state, asks the server once, and shows when its data was received',async()=>{
  const made=[],asked=[];let answer=()=>Promise.resolve({});
  const workspace={create:options=>{const node=new FakeElement('div');made.push({options,node});return {node,entry:{}};},reveal(){},release(){}};
  const document={...fakeDocument,head:new FakeElement('head'),querySelector:selector=>selector==='link[data-space-view-style]'?{}:null};
  const ws=new SatelliteWorkspace({document,workspace,retry:id=>{asked.push(id);return answer();}});
  ws.open('live');
  const body=made[0].node.children[0];
  const see=(status,message='공급자 응답 HTTP 403, 자동 재시도 중지, 재연결로 다시 시도')=>{
    ws.paintedAt=0;ws.observe({entities:[],state_time:1_797_682_030,sources:[{id:'celestrak',status,message,updated_at:1_795_652_011.765}],detail:{}});
  };
  const cell=name=>{const terms=body.querySelectorAll('dt'),at=terms.findIndex(term=>term.textContent===name);return at<0?null:body.querySelectorAll('dd')[at];};
  see('stopped');
  assert.deepEqual(body.querySelectorAll('dt').map(term=>term.textContent),['표시 위성','상태 시각','자료 수신','CelesTrak']);
  assert.equal(cell('자료 수신').textContent,'2026-11-26 00:13:31 UTC','the orbits on the map are the copy received then');
  const group=cell('CelesTrak').children[0],[state,button]=group.children;
  assert.deepEqual([state.textContent,state.getAttribute('data-tone'),button.tagName,button.textContent,button.disabled],['연결 실패','danger','BUTTON','재연결',false]);
  assert.match(state.getAttribute('title'),/HTTP 403/,'what the provider answered is on hover');
  // A second later nothing about the source has changed: the same button stands (a press between repaints lands).
  see('stopped');
  assert.equal(cell('CelesTrak').children[0].children[1],button,'the row is not rebuilt each second');
  // One press is one request, by the collector's name; while it is out the button cannot be pressed again.
  let settle;answer=()=>new Promise(resolve=>{settle=resolve;});
  button.click();button.click();
  assert.deepEqual(asked,['celestrak']);
  assert.deepEqual([cell('CelesTrak').children[0].children[0].textContent,cell('CelesTrak').children[0].children[1].disabled],['대기',true]);
  settle({});await new Promise(resolve=>setTimeout(resolve));
  assert.deepEqual([cell('CelesTrak').children[0].tagName,cell('CelesTrak').children[0].textContent,cell('CelesTrak').children.length],['SPAN','대기',1],
    'asked again: the state alone, until the next snapshot says what came of it');
  see('ready','외부 자료 수신');
  assert.deepEqual([cell('CelesTrak').children[0].textContent,cell('CelesTrak').children[0].getAttribute('data-tone')],['수신 중','ok']);
  // A press that could not be sent leaves the button to press again, the reason on its hover.
  see('stopped');answer=()=>Promise.reject(new Error('HTTP 503'));
  cell('CelesTrak').children[0].children[1].click();await new Promise(resolve=>setTimeout(resolve));
  const again=cell('CelesTrak').children[0].children[1];
  assert.deepEqual([again.textContent,again.disabled,again.getAttribute('title')],['재연결',false,'HTTP 503']);
  // A source that is failing but still being asked (error) retries by itself: no button there, and none without a retry.
  see('error','공급자 연결 실패 (ConnectError), 1회 연속, 120분 뒤 재시도');
  assert.equal(cell('CelesTrak').children[0].getAttribute('class'),'adt-chip');
  ws.destroy();
  const app=readFileSync(new URL('../../../../user_application/web/app.js',import.meta.url),'utf8');
  assert.match(app,/retry:id=>sendJSON\('POST',`\/api\/library\/sources\/\$\{encodeURIComponent\(id\)\}\/retry`,\{\}\)/);
});

// 2026-11-24: on the satellite map the bar's tools never showed pressed and a second press did not close the window.
test('a tool\'s button shows its window in sight, as UAM\'s do, and a second press puts the window away',()=>{
  const {made,buttons,workspace,ws,observers}=frame(),live=buttons.get('mode-live');
  assert.deepEqual(pressed(live),[null,null]);
  ws.open('live');
  assert.deepEqual(pressed(live),['true','true'],'open: the bar shows the tool pressed (shell/app_topbar.js railOpen)');
  ws.open('live');
  assert.deepEqual(pressed(live),['false',null],'a second press puts it away');
  assert.equal(made[0].released,true,'as its × does: the window lets its page go');
  assert.equal(observers.length,0,'and nothing watches a window that is gone');
  ws.open('live');
  assert.deepEqual(pressed(live),['true','true'],'a third press opens it again');
  // Its own minimise in the title bar and the shelf tab that brings it back move the button with them.
  const entry=made[1].entry;
  workspace.minimize(entry);assert.deepEqual(pressed(live),['false',null]);
  ws.open('live');
  assert.deepEqual([entry.minimized,entry.shell.hidden,...pressed(live)],[false,false,'true','true'],'a press brings a minimised window back');
  workspace.close(entry);assert.deepEqual(pressed(live),['false',null],'its × closes it');
  ws.open('prediction');ws.open('analysis');
  ws.destroy();
  assert.deepEqual([...buttons.values()].map(button=>button.getAttribute('aria-expanded')).filter(Boolean),['false','false','false'],'nothing stays pressed when the page lets go');
});

test('a satellite tool not built yet says 준비 중 in one line, in a window no taller than that line',()=>{
  const {made,fitted,ws}=frame();
  ws.open('prediction');
  const {options,node}=made[0];
  assert.deepEqual([options.label,options.width,options.height],['예측',280,120],'a small window, at most 120 px');
  const state=node.children[0].children[0];
  assert.deepEqual([state.tagName,state.getAttribute('class'),state.getAttribute('data-state'),state.textContent],['SPAN','adt-state','planned','준비 중'],
    'the shared planned state, not a word in the middle of an empty box');
  assert.match(state.getAttribute('title'),/위성 도메인에 아직 없음/);
  assert.equal(fitted.at(-1).node,node,'the window is as tall as what it shows (window_workspace.js fitHeight)');
  ws.open('live');
  assert.deepEqual(made.map(item=>[item.options.label,item.options.width,item.options.height]).at(-1),['실시간 위성',380,240]);
  ws.destroy();
  // A one-line window may be that short: the window minimum is one line under the title bar (window_layout.js).
  const layout=readFileSync(new URL('../../../../user_application/web/window_layout.js',import.meta.url),'utf8');
  assert.match(layout,/export const WINDOW_MIN_HEIGHT=96;/);
});

test('the satellite map says no sentence under its switches and no English in its settings window\'s name',()=>{
  const app=readFileSync(new URL('../../../../user_application/web/app.js',import.meta.url),'utf8');
  const menus=app.slice(app.indexOf('const entityMenus='),app.indexOf('displayMenus.push(menu);return [kind,menu];'));
  assert.ok(menus.length>0);
  assert.doesNotMatch(menus,/note:/,'neither the 항공기 nor the 위성 menu keeps a line of small print');
  assert.match(menus,/menu\.rows\.get\('models'\)\?\.setAttribute\('title',satellite\?'끄면 점으로 표시, 이름은 점에 마우스를 올리면 표시':'끄면 점과 아이콘으로 표시'\)/,
    'what the switch does when off, and where a satellite\'s name is, are on hover');
  assert.match(app,/const settingsTitle=uam\?'화면 및 음향 설정':'화면 설정';/);
  assert.doesNotMatch(app,/\$\{profile\.label\} \/ 화면 설정/);
});
