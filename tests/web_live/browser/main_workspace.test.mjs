import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {MainWorkspace,mainWorkspaceLayout,mapCentreX,fittedHeight,SIDE_UNAVAILABLE} from '../../../platform/web/main_workspace.js';

// The work window floats at the right of the map, like an artifact beside a chat (DESIGN.md "작업공간 사이드바"):
// its right edge 12 px from the screen's, the map's strip between the rail (or sidebar) and the window.
test('primary workspace keeps a usable map at 1280 and exposes context at 1920',()=>{
  const laptop=mainWorkspaceLayout({width:1280,height:720,minWidth:800});
  assert.equal(laptop.mode,'side');
  assert.equal(laptop.context,false);
  assert.equal(laptop.left+laptop.width,1280-12,'the window stands at the right edge');
  assert.ok(laptop.left-76>=350,'the map keeps its strip between the rail and the window');
  const desk=mainWorkspaceLayout({width:1920,height:1080,minWidth:760});
  assert.equal(desk.mode,'side');
  assert.equal(desk.context,true);
  assert.ok(desk.workWidth>=760);
  assert.equal(desk.left+desk.width,1920-12);
});

test('transport gets full width on laptops and a reserved map strip on desktop',()=>{
  const laptop=mainWorkspaceLayout({width:1280,height:720,minWidth:800,mapMinWidth:680,top:190});
  assert.equal(laptop.mode,'focus');
  assert.equal(laptop.top,190);
  const desk=mainWorkspaceLayout({width:1920,height:1080,minWidth:760,mapMinWidth:680});
  assert.equal(desk.mode,'side');
  assert.ok(desk.left-76>=680,'the map strip left of the window holds the console');
});

test('beside the sidebar the window takes about two fifths of a wide screen; 크게 보기 spans it',()=>{
  const wide=mainWorkspaceLayout({width:2560,height:1440,rail:248,minWidth:620,context:false});
  assert.equal(wide.mode,'side');
  assert.ok(wide.width>=.4*(2560-248)&&wide.width<=.45*(2560-248),String(wide.width));
  const narrow=mainWorkspaceLayout({width:1280,height:720,rail:248,minWidth:620,context:false});
  assert.equal(narrow.width,620,'never narrower than the task needs');
  assert.ok(narrow.left-248>=350);
  const large=mainWorkspaceLayout({width:1920,height:1080,rail:248,minWidth:620,mode:'focus',top:64});
  assert.deepEqual([large.left,large.left+large.width,large.top],[248+12,1920-12,64],'from the sidebar to the right edge, under the bar');
  // A task wider than the screen leaves for 크게 보기 by itself.
  assert.equal(mainWorkspaceLayout({width:1280,height:720,rail:248,minWidth:700,context:false}).mode,'focus');
});

test('700px and 540px screens use a single focus surface',()=>{
  for(const width of [700,540]){
    const layout=mainWorkspaceLayout({width,height:720,rail:56,minWidth:760});
    assert.equal(layout.mode,'focus');
    assert.equal(layout.context,false);
    assert.ok(layout.left+layout.width<=width);
    assert.ok(layout.left>=56,'and never over the rail');
  }
});

// A page with the workspace sidebar, the frame's bar over the map, and whatever else stands on the map.
function page({width=1280,height=720,sidebar=248,bar=52}={}){
  const body=new FakeElement('body');
  const rect=(node,box)=>{node.getBoundingClientRect=()=>({width:box.right-box.left,height:box.bottom-box.top,...box});return node;};
  const add=(className,box)=>{const node=rect(new FakeElement('div'),box);node.className=className;body.append(node);return node;};
  if(bar){const top=rect(new FakeElement('header'),{left:sidebar,right:width,top:0,bottom:bar});top.setAttribute('id','app-topbar');body.append(top);}
  const document={...fakeDocument,body,getElementById:id=>body.querySelector(`#${id}`),querySelector:selector=>body.querySelector(selector)};
  class Observer{observe(){}disconnect(){}}
  const window={innerWidth:width,innerHeight:height,MutationObserver:Observer,addEventListener(){},removeEventListener(){},
    requestAnimationFrame:()=>1,cancelAnimationFrame(){},
    getComputedStyle:node=>({display:node.hidden?'none':'block',getPropertyValue:name=>node.style.getPropertyValue(name)})};
  const saved=new Map(),storage={getItem:key=>saved.get(key)??null,setItem:(key,value)=>saved.set(key,String(value))};
  const workspace=new MainWorkspace({document,window,storage,rail:{getBoundingClientRect:()=>({width:sidebar,right:sidebar})}}).start();
  return {workspace,body,add,root:workspace.root,offset:()=>body.style.getPropertyValue('--right-offset')};
}

test('the work window floats at the right under the frame bar, and what stands on the map steps aside',()=>{
  const {workspace,body,root,offset}=page();
  const {node}=workspace.create({kind:'work-analysis',label:'운항 분석',minWidth:640});
  assert.equal(root.hidden,false);assert.equal(root.dataset.mode,'side');
  assert.deepEqual([root.style.left,root.style.right,root.style.top],['auto','12px','64px'],'right edge 12, top under the 52 px bar');
  const width=parseFloat(root.style.width);
  assert.ok(width>=640&&1280-12-width-248>=350,'the task\'s width, and the map\'s strip between the sidebar and the window');
  assert.equal(root.style.height,`${720-64-12}px`);
  assert.equal(offset(),`${width+24}px`,'chrome on the map moves left of the window');
  assert.equal(body.style.getPropertyValue('--left-offset'),'','the left edge stays the sidebar\'s');
  // 크게 보기 covers the map from the sidebar to the right edge; nothing on the map moves for it.
  workspace.setMode('focus');
  assert.equal(root.dataset.mode,'focus');
  assert.deepEqual([root.style.right,root.style.width],['12px',`${1280-248-24}px`]);
  assert.equal(offset(),'');
  workspace.setMode('side');assert.equal(offset(),`${width+24}px`);
  // 지도만 보기 gives the map its right side back; opening the task again takes it again.
  workspace.minimize({focus:false});
  assert.equal(root.hidden,true);assert.equal(offset(),'');
  workspace.reveal(node);assert.equal(root.hidden,false);assert.equal(offset(),`${width+24}px`);
  workspace.destroy();assert.equal(offset(),'');
});

test('크게 보기 stays clear of a console above it and the aircraft dashboard below it; with no bar it starts under the chips',()=>{
  const {workspace,add,root,offset}=page();
  add('sc-surface',{left:400,right:1200,top:64,bottom:160});
  add('adb-surface',{left:270,right:1258,top:600,bottom:720});
  workspace.create({kind:'work-simulation',label:'시뮬레이션 설정',minWidth:580});
  // The console asks for a wide map strip the laptop does not have: the window goes large by itself.
  assert.equal(root.dataset.mode,'focus');
  assert.equal(root.style.top,'168px','under the console');
  assert.equal(root.style.height,`${600-8-168}px`,'and above the dashboard');
  assert.equal(offset(),'');
  workspace.destroy();
  const bare=page({bar:0});
  bare.workspace.create({kind:'work-analysis',label:'운항 분석',minWidth:640});
  assert.equal(bare.root.style.top,'78px','without the frame\'s bar the window keeps clear of the chips and the clock');
  bare.workspace.destroy();
});

test('a short window over the map in 크게 보기 ends above the camera tools in the corner, or covers them',()=>{
  const {workspace,add,root}=page();
  const camera=add('glass',{left:1220,right:1258,top:460,bottom:698});camera.setAttribute('id','camera');
  const {node}=workspace.create({kind:'work-analysis',label:'운항 분석',minWidth:640});
  // An analysis with nothing to show yet asks for a short window (operations_analysis.js marks it empty).
  node.shadowRoot={querySelector:()=>({dataset:{empty:'true'}})};
  workspace.updateLayout();
  assert.equal(root.dataset.mode,'side');
  assert.equal(root.style.height,'440px','beside the map the camera tools stand left of it');
  workspace.setMode('focus');
  assert.equal(root.style.height,`${460-12-64}px`,'over the map it ends 12 px above the tools instead of cutting them in two');
  camera.getBoundingClientRect=()=>({left:1220,right:1258,top:200,bottom:438,width:38,height:238});
  workspace.updateLayout();
  assert.equal(root.style.height,`${720-64-12}px`,'with no room above them it covers them');
  workspace.destroy();
});

test('a network editor forced large on a small screen stays narrow, and the map beside it keeps its tools',()=>{
  const {workspace,root,offset}=page({width:1152,height:864});
  workspace.create({kind:'work-environment',label:'운용 환경',minWidth:580});
  // 1152 - 248 leaves no 350 px strip beside a 580 px task: large by the rule, yet the editor keeps 600 px.
  assert.equal(root.dataset.mode,'focus');
  assert.deepEqual([root.style.right,root.style.width],['12px','600px']);
  assert.equal(offset(),'624px','the map\'s strip still has the camera tools');
  workspace.destroy();
});

test('the window comes in from the right edge it stands at, and stands still for reduced motion',()=>{
  const css=readFileSync(new URL('../../../platform/web/main_workspace.css',import.meta.url),'utf8');
  assert.match(css,/@media\(prefers-reduced-motion:no-preference\)\{\.mw-root:not\(\[hidden\]\)\{animation:mw-enter var\(--adt-motion-panel\) var\(--adt-ease\)\}\}/);
  assert.match(css,/@keyframes mw-enter\{from\{opacity:0;transform:translateX\(16px\)\}/);
  assert.match(css,/\.mw-root\{[^}]*border-radius:var\(--adt-radius-panel\)[^}]*background:linear-gradient\(var\(--adt-color-surface-float\),var\(--adt-color-surface-float\)\),var\(--adt-color-surface-under\);[^}]*box-shadow:var\(--adt-shadow-overlay\)/,
    'the floating tone, and nothing of the moving map behind the text');
  // Changing its width (크게 보기, another task, the sidebar folding) glides at the panels' pace, not in a jump.
  assert.match(css,/\.mw-root\{[^}]*transition:width var\(--adt-motion-panel\) var\(--adt-ease\),height var\(--adt-motion-panel\) var\(--adt-ease\),top var\(--adt-motion-panel\) var\(--adt-ease\)\}/);
  assert.match(css,/@media\(prefers-reduced-motion:reduce\)\{\.mw-root,\.mw-root \*\{transition:none!important\}\}/);
});

// 2026-11-24: short pages (라이브러리 with its groups closed, 설정, 운용 환경 › 항로, 이해관계자 › 운항사) stood in a window as
// tall as the screen, most of it empty. Beside the map the window now follows its page's height (DESIGN.md 공간과 해상도).
test('beside the map the window is as tall as its page asks: at once to grow, a small shrink waits, never under the caret',()=>{
  assert.equal(fittedHeight({available:600,natural:300}),300,'as tall as the page asks');
  assert.equal(fittedHeight({available:600,natural:900}),600,'never taller than the room: a long page scrolls inside');
  assert.equal(fittedHeight({available:600,natural:40}),160,'never shorter than a window may be');
  assert.equal(fittedHeight({available:120,natural:40}),120,'a room shorter than that is all there is');
  assert.equal(fittedHeight({available:600,natural:420,current:300}),420,'a page that grows takes the room at once');
  assert.equal(fittedHeight({available:600,natural:290,current:300}),300,'a small shrink keeps the height: a live page does not make the edge flicker');
  assert.equal(fittedHeight({available:600,natural:200,current:300}),200,'a real shrink gives the room back');
  assert.equal(fittedHeight({available:600,natural:200,current:300,typing:true}),300,'never while the operator types');
  assert.equal(fittedHeight({available:600,natural:420,current:300,typing:true}),420,'though it may grow, which moves nothing under the caret');
  assert.equal(fittedHeight({available:250,natural:280,current:300}),250,'the room shrank: so does the window');
  assert.equal(fittedHeight({available:600,natural:null,current:300}),300,'a page not measured yet: the window keeps its height');
  assert.equal(fittedHeight({available:600,natural:null}),600,'and a window with none takes the room');
});

test('the work window follows its page as it changes, keeps the page\'s scroll, holds while typing, and 크게 보기 stays full',()=>{
  const {workspace,root}=page({width:1920,height:1080});
  let content=300,clock=0;workspace.window.performance={now:()=>clock};
  const timers=[];workspace.window.setTimeout=(callback,ms)=>timers.push({callback,ms});workspace.window.clearTimeout=()=>{};
  const {node,entry}=workspace.create({kind:'work-library',label:'라이브러리',minWidth:650});
  const full=`${1080-64-12}px`;
  assert.equal(root.style.height,full,'a page not measured yet takes the room');
  assert.equal(root.dataset.settling,'','a window coming in takes the heights its page asks for without gliding');
  assert.equal(timers.at(-1).ms,320,'while it fades in and its page fills');
  // The page as the browser lays it out: at the height of its content while it is measured (its scroller then starts
  // from the top, as a browser's does), at the window's otherwise.
  const px=value=>parseFloat(value)||0,list=new FakeElement('ul');list.scrollTop=120;node.append(list);
  root.getBoundingClientRect=()=>({height:px(root.style.height)});
  workspace.pages.getBoundingClientRect=()=>({height:px(root.style.height)-49});
  entry.page.getBoundingClientRect=()=>{
    if(entry.page.style.height!=='max-content')return {height:px(root.style.height)-49};
    list.scrollTop=0;return {height:content};
  };
  const at=(time,change)=>{clock=time;change?.();workspace.refit();workspace.updateLayout();return root.style.height;};
  assert.equal(at(0),'349px','the header and borders, and the page');
  timers.find(timer=>timer.ms===320).callback();
  assert.equal(root.dataset.settling,undefined,'from here on it glides');
  assert.deepEqual([entry.page.style.height,list.scrollTop],['',120],'the page is left as it was, scrolled where it was');
  assert.equal(at(1000,()=>{content=500;}),'549px','a group opens: the window grows with it at once');
  assert.equal(at(2000,()=>{content=490;}),'549px','ten pixels less: it keeps its height');
  // A group closes: the room goes back to the map a moment later, not at once (a tab still filling would fold the
  // window up only to open it again).
  assert.equal(at(3000,()=>{content=200;}),'549px','not at once');
  assert.equal(timers.at(-1).ms,500,'it looks again when the moment is over');
  assert.equal(at(3500),'249px','the page still asks for less: the room goes back to the map');
  assert.equal(at(3600,()=>{content=400;}),'249px','a page that keeps changing is measured a few times a second, not every frame');
  assert.equal(at(3900),'449px','and grows at once');
  // While a field in it has the focus the window keeps its height; when the field lets go it follows the page again.
  const field=new FakeElement('input');workspace.document.activeElement=field;root.contains=item=>item===field;
  assert.equal(at(4000,()=>{content=100;}),'449px','typing: nothing moves');
  workspace.document.activeElement=null;
  assert.equal(at(5000),'449px','typing over: it follows the page again after the same moment');
  assert.equal(at(5500),'160px','as short as a window may be');
  // 크게 보기 is the whole room whatever the page; back beside the map it is the page's height again.
  workspace.setMode('focus');assert.equal(root.style.height,full);
  workspace.setMode('side');assert.equal(root.style.height,'160px');
  workspace.destroy();
});

// 2026-11-24 review: switching to a tab whose rows come from the server folded the window to its least height and opened it
// again half a second later (이해관계자 › 버티포트 201 → 160 → 1004, 시뮬레이션 › 단일 비행 860 → 164 → 744).
test('a tab that is still filling does not fold the window up only to open it again',()=>{
  const {workspace,root}=page({width:1920,height:1080});
  let content=700,clock=0;workspace.window.performance={now:()=>clock};
  workspace.window.setTimeout=()=>1;workspace.window.clearTimeout=()=>{};
  const {entry}=workspace.create({kind:'work-stakeholders',label:'이해관계자',minWidth:650});
  delete root.dataset.settling;// it has come in (main_workspace.css [data-settling])
  const px=value=>parseFloat(value)||0;
  root.getBoundingClientRect=()=>({height:px(root.style.height)});
  workspace.pages.getBoundingClientRect=()=>({height:px(root.style.height)-49});
  entry.page.getBoundingClientRect=()=>({height:entry.page.style.height==='max-content'?content:px(root.style.height)-49});
  const at=(time,change)=>{clock=time;change?.();workspace.refit();workspace.updateLayout();return root.style.height;};
  assert.equal(at(0),'749px');
  // Another tab: it asks for little until its rows arrive.
  assert.equal(at(1000,()=>{content=110;}),'749px','the window keeps its height while the tab fills');
  assert.equal(at(1250,()=>{content=106;}),'749px','asking again for about as little does not end the wait');
  assert.equal(at(1450,()=>{content=900;}),'749px');
  assert.equal(at(1500),'949px','the rows arrive: it grows at once');
  // A page that stays short gets the room back once it has asked for it long enough.
  assert.equal(at(2000,()=>{content=300;}),'949px');
  assert.equal(at(2250,()=>{content=150;}),'949px','asking for much less again starts the wait over');
  assert.equal(at(2700),'949px');
  assert.equal(at(2750),'199px');
  workspace.destroy();
});

// 2026-11-24 review: back from 크게 보기 the window dipped 1004 → 507 → 877: its page was measured while the window still
// glided from the wide width, where it wraps onto fewer lines.
test('the page is measured at the width the window stands at, not while it glides there',()=>{
  const {workspace,root}=page({width:1920,height:1080});
  let clock=0,drawn=null,measured=0;workspace.window.performance={now:()=>clock};
  workspace.window.setTimeout=()=>1;workspace.window.clearTimeout=()=>{};
  const {entry}=workspace.create({kind:'work-library',label:'라이브러리',minWidth:650});
  delete root.dataset.settling;
  const px=value=>parseFloat(value)||0,full=`${1080-64-12}px`;
  root.getBoundingClientRect=()=>({width:drawn??px(root.style.width),height:px(root.style.height)});
  workspace.pages.getBoundingClientRect=()=>({height:px(root.style.height)-49});
  // A narrower window wraps the page onto more lines.
  entry.page.getBoundingClientRect=()=>{
    if(entry.page.style.height!=='max-content')return {height:px(root.style.height)-49};
    measured++;return {height:px(root.style.width)<1000?400:200};
  };
  workspace.updateLayout();
  const side=root.style.width;assert.equal(root.style.height,'449px');
  workspace.setMode('focus');assert.equal(root.style.height,full);
  const wide=px(root.style.width);
  // 지도와 함께: the window is given its width before its page is measured, and glides there from the wide one.
  drawn=wide;measured=0;clock=1000;workspace.setMode('side');
  assert.deepEqual([root.style.width,root.style.height],[side,full],'mid-glide it keeps the room it had');
  drawn=(wide+px(side))/2;clock=1100;workspace.updateLayout();
  assert.equal(root.style.height,full);
  assert.equal(measured,0,'nothing is measured at a width the window does not keep');
  drawn=null;clock=1200;workspace.updateLayout();
  assert.equal(root.style.height,'449px','at its width: the page\'s height, at once');
  // A glide that does not end is measured after a while all the same.
  workspace.setMode('focus');drawn=wide;clock=2000;workspace.setMode('side');
  assert.equal(root.style.height,full);
  clock=2400;workspace.updateLayout();
  assert.equal(root.style.height,'449px');
  workspace.destroy();
});

// 2026-11-24 review: the live page stood 250 ms at 160 px while it faded in, measured before its form came, then jumped to
// the room.
test('a window coming in follows its page at once while it comes in, then a few times a second',()=>{
  const {workspace,root}=page({width:1920,height:1080});
  let content=60,clock=0;workspace.window.performance={now:()=>clock};
  const timers=[];workspace.window.setTimeout=(callback,ms)=>timers.push({callback,ms});workspace.window.clearTimeout=()=>{};
  const {entry}=workspace.create({kind:'work-live',label:'실시간',minWidth:650});
  const px=value=>parseFloat(value)||0;
  root.getBoundingClientRect=()=>({height:px(root.style.height)});
  workspace.pages.getBoundingClientRect=()=>({height:px(root.style.height)-49});
  entry.page.getBoundingClientRect=()=>({height:entry.page.style.height==='max-content'?content:px(root.style.height)-49});
  const at=(time,change)=>{clock=time;change?.();workspace.refit();workspace.updateLayout();return root.style.height;};
  assert.equal(at(50),'160px','its page has a line so far');
  assert.equal(at(100,()=>{content=600;}),'649px','its form comes while the window comes in: it follows at once');
  timers.find(timer=>timer.ms===320).callback();
  assert.equal(at(150,()=>{content=800;}),'649px','come in, a page that keeps changing is measured a few times a second again');
  assert.equal(at(350),'849px');
  workspace.destroy();
});

test('지도와 함께 that cannot take effect on this screen is off and says why, and comes back with the room',()=>{
  const {workspace,root}=page({width:1280,height:720});
  workspace.create({kind:'work-stakeholders',label:'이해관계자',minWidth:700});
  // 1280 - 248 leaves 670 px beside a 350 px strip of map: a 700 px task goes large by itself.
  assert.equal(root.dataset.mode,'focus');
  assert.deepEqual([workspace.sideButton.disabled,workspace.sideButton.getAttribute('title')],[true,SIDE_UNAVAILABLE]);
  assert.deepEqual([workspace.sideButton.getAttribute('aria-pressed'),workspace.focusButton.getAttribute('aria-pressed')],['false','true']);
  assert.equal(workspace.mode,'side','the operator\'s choice stays for a wider screen');
  workspace.window.innerWidth=1440;workspace.updateLayout();
  assert.equal(root.dataset.mode,'side');
  assert.deepEqual([workspace.sideButton.disabled,workspace.sideButton.getAttribute('title')],[false,null]);
  workspace.destroy();
  const css=readFileSync(new URL('../../../platform/web/main_workspace.css',import.meta.url),'utf8');
  assert.match(css,/\.mw-header \.mw-modes \.mw-mode:disabled\{opacity:\.45;cursor:default\}/);
  assert.match(css,/\.mw-root\[data-settling\]\{transition:none\}/);
});

test('a vertiport the work window points at is flown to the middle of the map strip beside it',()=>{
  const app=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8');
  assert.match(app,/const r=panel&&!panel\.hidden&&panel\.dataset\.mode==='side'\?panel\.getBoundingClientRect\(\):null;/);
  assert.match(app,/const viewport=liveGlobe\.viewer\.canvas\.getBoundingClientRect\(\);/);
  assert.match(app,/const screenX=mapCentreX\(viewport,mainWorkspace\.rail\?\.getBoundingClientRect\?\.\(\),r\);/);
  assert.match(app,/flyToVertiport\(record\.layout\?\.frame \?\? record,520,\{screenX\}\)/);
  for(const inset of [0,60,248]){
    const viewport={left:inset,width:1280-inset};
    const x=mapCentreX(viewport,{right:248},{left:688});
    assert.equal(Math.round(viewport.left+x*viewport.width),468,'halfway between rail and work window');
    assert.equal(mapCentreX(viewport,{right:248},null),.5);
  }
  assert.doesNotMatch(app,/screenX:Math\.min\(\.88/);
});

test('opening and folding the setup page do not end the day on the map',async()=>{
  const {ScenarioControl}=await import('../../../solutions/aam/integrated_operations/ui/operations/scenario_control.js');
  const {workspace,body}=page(), calls=[];
  const status={loaded:true,state:'playing',flights:2,scenario_id:'stay'};
  const control=new ScenarioControl({document:{...fakeDocument,body},mount:body,
    api:{control:async b=>{calls.push(b.action);return status;},status:async()=>status}});
  await control.open();
  body.querySelector('.sc-surface').getBoundingClientRect=()=>({width:720,height:96,top:60,bottom:156,left:240,right:960});
  const {node}=workspace.create({kind:'work-simulation',label:'시뮬레이션 설정',minWidth:640});
  workspace.minimize({focus:false});workspace.reveal(node);workspace.minimize({focus:false});
  body.querySelector('#scenario-close').click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(control.minimised,true);
  assert.deepEqual(calls,['open_control']);
  control.destroy(); workspace.destroy();
});


test('setup tabs keep the same width, use no enlargement controls and preserve drafts on Escape',()=>{
  const {workspace,root}=page({width:1280,height:720});
  const {node}=workspace.create({kind:'work-simulation',label:'시뮬레이션 설정',minWidth:580});
  node.dataset.simulationFlow='single';workspace.updateLayout();
  const width=root.style.width;
  assert.equal(width,'480px');assert.equal(root.dataset.mode,'side');
  assert.ok(workspace.sideButton.hidden&&workspace.focusButton.hidden);
  workspace.mode='focus';
  node.dataset.simulationFlow='multi';workspace.updateLayout();
  assert.equal(root.style.width,width);assert.equal(root.dataset.mode,'side');
  assert.equal(parseFloat(root.style.height)+parseFloat(root.style.top),708);
  assert.ok(workspace.focusButton.hidden);assert.equal(workspace.fit.target,null);
  assert.equal(workspace.escape({selected:true}),false);
  assert.equal(workspace.isVisible(node),true);
  assert.equal(workspace.escape({selected:false}),true);
  assert.equal(workspace.isVisible(node),false);assert.ok(workspace.entries.has(node));
  workspace.reveal(node);assert.equal(workspace.isVisible(node),true);
  workspace.destroy();
});


test('a bottom replay console leaves the top of a narrow editor available',()=>{
  const {workspace,add,root}=page({width:700,height:720,sidebar:60});
  add('flight-console-surface',{left:74,right:620,top:650,bottom:708});
  workspace.create({kind:'work-simulation',label:'시뮬레이션 설정',minWidth:580});
  assert.equal(root.style.top,'64px');assert.equal(root.style.height,(650-8-64)+'px');
  workspace.destroy();
});

test('a map selection frees the whole map without closing, rebuilding or changing the saved layout',()=>{
  for(const width of [390,1280,1700]){
    const {workspace,root,offset}=page({width,sidebar:60});
    let closed=0,restored=0,deactivated=0;
    const {node}=workspace.create({kind:'work-simulation',onDeactivate:()=>deactivated++});
    const widthBefore=root.style.width,mode=workspace.mode;
    workspace.showMapAction({kind:'area',title:'0곳 선택',hint:'지도 위에서 드래그',label:'선택 완료',
      onEnd:()=>closed++,restore:()=>restored++});
    assert.equal(workspace.active.node,node);
    assert.equal(root.getAttribute('data-map-action'),'area');
    assert.ok(parseFloat(root.style.width)<width-60);
    assert.equal(root.style.height,'auto');
    assert.ok(!offset());
    assert.equal(deactivated,0);
    workspace.setMapActionTitle('3곳 선택');
    assert.match(root.querySelector('.mw-map-action').textContent,/3곳 선택/);
    assert.equal(workspace.escape({selected:true}),true);
    assert.equal(root.getAttribute('data-map-action'),null);
    assert.equal(root.querySelector('.mw-map-action'),null);
    assert.equal(root.style.width,widthBefore);
    assert.equal(workspace.mode,mode);
    assert.deepEqual([closed,restored,deactivated],[1,1,0]);
    assert.equal(workspace.active.node,node);
  }
});
test('leaving an area selection always releases the map input handlers once and never steals focus',()=>{
  for(const action of ['release','minimize','reveal','destroy','other']){
    const {workspace,root}=page();
    const {node}=workspace.create({kind:'work-simulation'});
    let closed=0;
    workspace.showMapAction({kind:'area',title:'2곳 선택',hint:'지도',label:'선택 완료',
      onEnd:()=>closed++,restore:()=>assert.fail('stale return')});
    if(action==='other')workspace.create({kind:'work-analysis'});
    else workspace[action](node);
    assert.equal(closed,1,action);assert.ok(!workspace.mapAction);
    assert.equal(root.querySelector('.mw-map-action'),null);
  }
});

// 2026-12-17, the owner: "지도와 함께라는 표기는 없애버려, 그냥 항상 하나로 통일".
test('the settings window stands beside the map and offers no other placement, whatever another window was given',()=>{
  const {workspace,root}=page({width:1600,height:900});
  workspace.setMode('focus');
  const {node}=workspace.create({kind:'work-settings',label:'화면 및 음향 설정',minWidth:420,preferredWidth:420});
  assert.equal(root.dataset.mode,'side');assert.equal(root.style.width,'420px');
  assert.ok(workspace.sideButton.hidden&&workspace.focusButton.hidden,'no placement choice in its title bar');
  // Another window still has the choice, and the placement it was given.
  workspace.create({kind:'work-analysis',label:'운항 분석',minWidth:640});
  assert.equal(root.dataset.mode,'focus');assert.ok(!workspace.sideButton.hidden&&!workspace.focusButton.hidden);
  workspace.reveal(node);
  assert.equal(root.dataset.mode,'side');assert.ok(workspace.sideButton.hidden&&workspace.focusButton.hidden);
  // On a screen too narrow to stand beside the map the layout widens it by itself, still without a choice.
  const small=page({width:700,height:720,sidebar:56});
  small.workspace.create({kind:'work-settings',label:'화면 및 음향 설정',minWidth:420,preferredWidth:420});
  assert.equal(small.root.dataset.mode,'focus');assert.ok(small.workspace.sideButton.hidden&&small.workspace.focusButton.hidden);
});
