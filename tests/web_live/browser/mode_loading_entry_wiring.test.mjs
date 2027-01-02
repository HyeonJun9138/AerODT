// The one cover of the map and of a flight (shell/workspace_loading.js): who may write on it, what it says, how it is left.
import {browserResourceFile} from './web_resource_paths.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {StudioShell} from '../../../platform/web/shell/studio_shell.js';
import {miniDocument} from './shell_dom.mjs';

const read=path=>readFileSync(browserResourceFile('/static/'+path),'utf8');

test('the first mission waits for a live flight workspace and hands off the existing page only once',async()=>{
  const {connectWorkspace,takeStudio}=await import('../../../platform/web/shell/study_pages.js');
  const shell={},opened=[],page={shell},actions={startPlan:request=>opened.push(request)};
  let pending;
  const request={from_vertiport:'VP001',to_vertiport:'VP002',passengers:2};
  const flight=connectWorkspace(page,async()=>{pending=takeStudio();}).then(host=>host.startPlan(request));
  await Promise.resolve();
  assert.equal(pending.shell,shell);
  assert.equal(takeStudio(),null);
  assert.deepEqual(opened,[]);
  pending.resolve(actions);
  pending.resolve(actions);
  await flight;
  assert.equal(opened.length,1);
  assert.equal(opened[0],request);
});

test('moving from a live drawing into operations keeps the original page without invoking a flight action',async()=>{
  const {connectWorkspace,takeStudio}=await import('../../../platform/web/shell/study_pages.js');
  const shell={current:'routes'},destination={domain:'uam',solution:'design_analysis',item:'operations_watch'};
  const loading=connectWorkspace({shell,destination},()=>{});
  const waiting=takeStudio();
  assert.equal(waiting.shell,shell);
  assert.equal(waiting.destination,destination);
  const opened=[];
  waiting.resolve(route=>opened.push(route));
  (await loading)(destination);
  assert.deepEqual(opened,[destination]);
  assert.match(read('app.js'),/if\(firstStudio\.destination\)[\s\S]*?firstStudio\.resolve\(openAddress\)/);
});

test('a failed or abandoned workspace never starts a flight on the next route',async()=>{
  const {connectWorkspace,takeStudio}=await import('../../../platform/web/shell/study_pages.js');
  await assert.rejects(connectWorkspace({},async()=>{throw Error('offline');}),/offline/);
  assert.equal(takeStudio(),null);
  const cancel=new AbortController();
  const loading=connectWorkspace({},()=>new Promise(()=>{}),cancel.signal);
  cancel.abort();
  await assert.rejects(loading,{name:'AbortError'});
  assert.equal(takeStudio(),null);
});

test('the aircraft chosen on the first mission stays above the bar as the rest of the host arrives',async()=>{
  const {flightHeader}=await import('../../../platform/web/shell/workspace_loading.js');
  const images=[];
  const doc={createElement:()=>{const el={replaceChildren(...children){this.children=children;}};images.push(el);return el;}};
  const title={ownerDocument:doc,dataset:{},replaceChildren(...children){this.children=children;}};
  const stop=flightHeader(title,{title:'Flight',preview:'/my-aircraft.webp'});
  const image=images.find(el=>el.src==='/my-aircraft.webp');
  assert.equal(title.children.at(-1).textContent,'Flight');
  image.onload();
  assert.equal(title.children[0].children[0],image);
  stop();
  const boot=read('shell/studio_entry.js');
  assert.match(boot,/flightHeader\(/);
  assert.match(boot,/startPlan:[\s\S]*?openWorkspace\(/);
});

test('both drone routes keep the mode loader open through scene preparation',()=>{
  const app=read('app.js');
  assert.match(app,/opensDroneStudio=item=>item\.opens==='drone_flight'\|\|item\.opens==='drone_conventional'/);
  const open=app.slice(app.indexOf('const openDroneStudio=async'),app.indexOf('const openMode=async'));
  const show=open.indexOf("covers.open('drone'");
  const mount=open.indexOf('await studioShell.open');
  const model=open.indexOf('studio.selectModel(id,exterior)');
  const ready=open.indexOf('await studio.prepare(');
  const close=open.indexOf('cover.close()',ready);
  assert.ok(show>=0 && show<mount && mount<model && model<ready && ready<close);
});

test('a design saved since the flight room was opened is flown in a room made anew, every other aircraft in the one that is there',async()=>{
  const app=read('app.js'),source=app.slice(app.indexOf('const openDroneStudio=async('),app.indexOf('  // A directory shortcut opens an editor'));
  const document=miniDocument(),root=document.createElement('dialog');root.hidden=true;
  for(const name of ['title','body','back','theme']){const part=document.createElement('div');part.setAttribute('data-studio-'+name,'');root.append(part);}
  const design='lab_'+'a'.repeat(24),served=['kp2a','joby_s4'],failed=[];let made=0;
  const studioShell=new StudioShell({document,root,directory:document.createElement('div'),pages:{drone_flight:async()=>{
    made++;
    const config={models:served.map(id=>({id}))};
    return {config,modelId:'kp2a',model:{},label:()=>'',async prepare(){},activate(){},deactivate(){},destroy(){},
      selectModel(id){if(config.models.some(model=>model.id===id))this.modelId=id;}};
  }}});
  const cover={active:true,preview(){},detail(){},flightProgress(){},close(){},fail:hint=>failed.push(hint)};
  const page={window:{},operationsLoading:{open:false},home:{language:'ko'},studioShell,covers:{open:()=>cover},firstFlightShare:()=>0,workspaceLabel:()=>'',goAbove(){}};
  const open=new Function('page','with(page){'+source+'return openDroneStudio;}')(page);
  const item={id:'practice',opens:'drone_flight',label:'자유 비행'},solution={id:'flight_test_twin',domain:'drone',label:'비행 시뮬레이션',stages:[{items:[item]}]};
  for(const [id,rooms] of [['kp2a',1],['joby_s4',1],[design,2],['kp2a',2]]){
    if(id===design)served.push(design);
    await open(solution,item,{modelId:id});
    assert.deepEqual([studioShell.opened.get('drone_flight').studio.modelId,made,failed],[id,rooms,[]]);
    studioShell.close();
  }
});

function loadingScreen(){
  const nodes=new Map();
  const dialog={
    dataset:{},open:false,listeners:{},
    addEventListener(type,callback){this.listeners[type]=callback;},
    querySelector(name){
      if(!nodes.has(name))nodes.set(name,{hidden:false,dataset:{},textContent:'',style:{setProperty(k,v){this[k]=v;}},
        setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];},replaceChildren(){},focus(){}});
      return nodes.get(name);
    },
    showModal(){this.open=true;},close(){this.open=false;}
  };
  return {dialog,get:name=>dialog.querySelector(name)};
}

test('Escape cannot uncover a loading map and runs an available Back action once',async()=>{
  const {WorkspaceLoading}=await import('../../../platform/web/shell/workspace_loading.js');
  const {dialog}=loadingScreen(),loader=new WorkspaceLoading(dialog);
  // A browser without requestClose still needs the cover's own cancellation policy.
  dialog.dispatchEvent=event=>dialog.listeners[event.type](event);
  const escape=(repeat=false)=>{
    let prevented=false;
    dialog.listeners.keydown({key:'Escape',currentTarget:dialog,repeat,stopPropagation(){},preventDefault(){prevented=true;}});
    assert.equal(prevented,true);
  };
  const map=loader.open('operations',{title:'지도',label:'준비 중'});
  for(let i=0;i<5;i++)escape();
  assert.equal(map.active,true);
  map.close();
  let back=0;
  const flight=loader.open('drone',{title:'비행',label:'준비 중',cancel:()=>back++});
  escape(true);
  assert.equal(flight.active,true);
  escape();
  assert.equal(back,1);
  assert.equal(flight.active,false);
  assert.match(read('index.html'),/<dialog id="operations-loading"[^>]* closedby="none"/);
});

test('the cover has no invented percentage and only its current flight may update or dismiss it',async()=>{
  const {WorkspaceLoading}=await import('../../../platform/web/shell/workspace_loading.js');
  const {dialog,get}=loadingScreen(),loader=new WorkspaceLoading(dialog);
  let canceled=0;
  const a=loader.open('vdt',{title:'비행체 성능 시험',label:'기체 설정 확인 중…',cancel:()=>canceled++});
  assert.equal(dialog.open,true);
  assert.equal(get('.operations-loading-bar')['aria-valuenow'],undefined);
  assert.equal(get('#operations-loading-label').textContent,'기체 설정 확인 중','a word, without the dots');
  a.progress(0.55);
  assert.equal(get('.operations-loading-bar')['aria-valuenow'],'55');
  a.progress(NaN);a.progress(.21);
  assert.equal(get('.operations-loading-bar')['aria-valuenow'],'55');
  dialog.listeners.cancel({preventDefault(){}});
  assert.equal(canceled,1);
  assert.equal(dialog.open,false);
  const b=loader.open('operations',{title:'AAM 통합 시뮬레이션',label:'지도 준비 중'});
  a.progress(.91);a.close();
  assert.equal(dialog.open,true);
  assert.equal(get('.operations-loading-bar')['aria-valuenow'],undefined);
  dialog.listeners.cancel({preventDefault(){}});
  assert.equal(canceled,1);
  assert.equal(dialog.open,true);
  b.close();
  assert.equal(dialog.open,false);
});

test('KP flight and drone receive separate cancel actions through the shared loading screen',async()=>{
  const {WorkspaceLoading}=await import('../../../platform/web/shell/workspace_loading.js');
  const {dialog,get}=loadingScreen(),loader=new WorkspaceLoading(dialog);
  const a=loader.open('vdt',{title:'비행 시뮬레이션',label:'준비 중',cancel(){}});
  assert.equal(get('#operations-loading-return').textContent,'취소','one word, whatever opens');
  a.close();
  const b=loader.open('drone',{title:'Drone',language:'en',label:'Preparing',cancel(){}});
  assert.equal(get('#operations-loading-return').textContent,'Cancel');
  b.progress(1);
  assert.equal(get('.operations-loading-bar')['aria-valuenow'],'99','ready is signaled by the scene, not the last tile');
  get('#operations-loading-return').onclick();
  assert.equal(dialog.open,false);
});

test('the KP-2A needs no picture of its own on the cover: it is the aircraft of the scene',async()=>{
  const {WorkspaceLoading}=await import('../../../platform/web/shell/workspace_loading.js');
  const {dialog}=loadingScreen(),loader=new WorkspaceLoading(dialog),made=[];
  dialog.ownerDocument={createElement:tag=>{const node={tag,getAttribute:()=>null};made.push(node);return node;}};
  const asked=url=>{
    made.length=0;
    const ticket=loader.open('plan',{title:'계획 비행',label:'비행 계획 확인 중'});
    ticket.preview(url);ticket.close();
    return made.filter(node=>node.src===url).length;
  };
  assert.equal(asked('/visual-assets/aircraft/civilian/kp2a/practice.webp'),0);
  assert.equal(asked('/visual-assets/aircraft/civilian/joby_s4/practice.webp'),1,'every other aircraft stands in its place');
});

test('flight stages describe the visible bottleneck and never carry over to a new workspace',async()=>{
  const {WorkspaceLoading}=await import('../../../platform/web/shell/workspace_loading.js');
  const {dialog,get}=loadingScreen(),loader=new WorkspaceLoading(dialog);
  const first=loader.open('vdt',{title:'비행체 성능 시험',label:'준비'});
  first.flightProgress(.4,{site:false,aircraft:true,map:false});
  assert.match(get('#operations-loading-label').textContent,/이륙장/);
  assert.equal(dialog.dataset.slowFrames,undefined);
  first.flightProgress(.8,{site:true,aircraft:true,map:false,slowFrames:true});
  assert.equal(dialog.dataset.slowFrames,'true');
  assert.match(get('#operations-loading-label').textContent,/주변/);
  first.close();
  const second=loader.open('drone',{title:'Fly',language:'en',label:'Preparing'});
  second.flightProgress(.5,{site:true,aircraft:false,map:true});
  first.flightProgress(1,{site:true,aircraft:true,map:true,slowFrames:true});
  assert.equal(dialog.dataset.slowFrames,undefined);
  assert.match(get('#operations-loading-label').textContent,/aircraft/i);
  second.close();
});

test('the failed cover offers one retry, discards late progress and clears on the next opening',async()=>{
  const {WorkspaceLoading}=await import('../../../platform/web/shell/workspace_loading.js');
  const {dialog,get}=loadingScreen(),loader=new WorkspaceLoading(dialog);
  let retries=0,returned=0;
  const a=loader.open('drone',{title:'수직 이착륙',label:'준비 중',cancel:()=>returned++});
  const retry=get('#operations-loading-retry');
  assert.equal(retry.hidden,true);
  a.progress(.35);
  a.fail('비행 설정을 불러오지 못했습니다.',()=>retries++);
  a.flightProgress(.92,{aircraft:true,site:true,map:true});
  assert.equal(get('#operations-loading-label').textContent,'비행 설정을 불러오지 못했습니다.');
  assert.equal(get('.operations-loading-bar').hidden,true);
  assert.equal(retry.hidden,false);
  const old=retry.onclick;
  old();old();
  assert.equal(retries,1);assert.equal(returned,0);assert.equal(dialog.open,false);
  const b=loader.open('drone',{title:'Take off',label:'Loading',language:'en',cancel:()=>returned++});
  assert.equal(retry.hidden,true);assert.equal(get('.operations-loading-bar').hidden,false);
  a.fail('late',old);old();assert.equal(retry.hidden,true);assert.equal(retries,1);
  b.fail('The aircraft list is unavailable.',()=>retries++);
  assert.equal(retry.textContent,'Try again');
  dialog.listeners.cancel({preventDefault(){}});
  assert.equal(returned,1);assert.equal(dialog.open,false);
});
test('a direct operations day continues the boot bar and the next map starts independently',async()=>{
  const {WorkspaceLoading}=await import('../../../platform/web/shell/workspace_loading.js');
  const {dialog,get}=loadingScreen(),loader=new WorkspaceLoading(dialog);
  const ticket=loader.open('operations',{title:'Monitoring',language:'en',label:'Loading',initialShare:.3});
  const value=()=>Number(get('.operations-loading-bar')['aria-valuenow']);
  ticket.mapStage('setup');
  assert.equal(value(),30);
  ticket.mapStage('routes');
  const routes=value();assert.ok(routes>30);
  ticket.mapStage('map',{imagery:'ready',terrain:'ready',tilesLoaded:true});
  assert.ok(value()>routes&&value()<100);
  ticket.mapStage('ready');
  assert.equal(value(),100);
  ticket.close();
  const next=loader.open('operations',{title:'AAM',label:'Loading'});
  next.mapStage('setup');
  assert.equal(get('.operations-loading-bar')['aria-valuenow'],undefined);
  next.close();
});

test('the opening cover counts actual map draws before routes and never assigns the stage to vertiport placement',async()=>{
  const {WorkspaceLoading}=await import('../../../platform/web/shell/workspace_loading.js');
  for(const language of ['ko','en']){
    const {dialog,get}=loadingScreen(),loader=new WorkspaceLoading(dialog);
    const ticket=loader.open('operations',{title:'AAM',language,initialShare:.30});
    const value=()=>Number(get('.operations-loading-bar')['aria-valuenow']);
    const words=()=>get('#operations-loading-label').textContent;
    const values=[];
    for(const ready of [0,1,2,3,4]){
      ticket.mapStage('preview',{pending:'drawing',ready,total:4});
      values.push(value());
      assert.match(words(),language==='en'?/Preparing map views/:/지도 화면 준비 중/);
      assert.ok(words().includes(ready+' / 4'));
    }
    ticket.mapStage('preview',{pending:'quality'});values.push(value());
    assert.match(words(),language==='en'?/display/:/화면 품질/);
    ticket.mapStage('routes');values.push(value());
    assert.ok(values.every((v,i)=>!i||v>values[i-1]),JSON.stringify(values));
    assert.ok(values.at(-1)<100);
    ticket.close();
    const next=loader.open('operations',{title:'AAM',language});
    next.mapStage('setup');const initial=words();
    ticket.mapStage('preview',{pending:'drawing',ready:2,total:4});
    assert.equal(words(),initial);
    next.close();
  }
});

test('the AAM cover advances on completed work, holds through a tile retry and finishes on reveal',async()=>{
  const {WorkspaceLoading}=await import('../../../platform/web/shell/workspace_loading.js');
  const {dialog,get}=loadingScreen(),loader=new WorkspaceLoading(dialog);
  const ticket=loader.open('operations',{title:'AAM 통합 시뮬레이션',label:'준비 중'});
  const bar=get('.operations-loading-bar'),title=get('#operations-loading-label');
  ticket.mapStage('setup');
  const value=()=>Number(bar['aria-valuenow']);
  assert.equal(bar['aria-valuenow'],undefined,'no work completed yet');
  ticket.mapStage('routes');
  const setup=value();assert.ok(setup>0);
  ticket.mapStage('decks',{ready:4,total:28});
  assert.match(title.textContent,/버티포트.*4\s*\/\s*28/);
  assert.ok(value()>setup);
  const early=value();
  ticket.mapStage('decks',{ready:24,total:28});
  assert.ok(value()>early);
  const placed=value();
  ticket.mapStage('map',{imagery:'ready',terrain:'pending'});
  assert.match(title.textContent,/지형/);
  const images=value();assert.ok(images>placed);
  ticket.mapStage('map',{imagery:'ready',terrain:'ready',tilesLoaded:false});
  assert.match(title.textContent,/주변 지도/);
  const ground=value();assert.ok(ground>images);
  ticket.mapStage('map',{imagery:'ready',terrain:'ready',pending:'buildings',tiles:37});
  assert.match(title.textContent,/건물 타일 37개/);
  assert.equal(value(),ground,'tile count is not a percentage of a moving target');
  const terrain={imagery:'ready',terrain:'ready',tilesLoaded:false};
  ticket.mapStage('map',{...terrain,ground:{total:24,queued:8,ready:0,covered:false}});
  assert.match(title.textContent,/지도 타일.*8/);
  const queued=value();assert.ok(queued>ground);
  ticket.mapStage('map',{...terrain,ground:{total:24,queued:0,ready:12,covered:false}});
  assert.match(title.textContent,/지형.*12\s*\/\s*24/);
  const painting=value();assert.ok(painting>queued);
  ticket.mapStage('map',{...terrain,ground:{total:24,queued:0,ready:18,covered:true}});
  const covered=value();assert.ok(covered>painting&&covered<100);
  ticket.mapStage('map',{imagery:'pending',terrain:'pending'});
  assert.equal(value(),covered);
  ticket.mapStage('map',{imagery:'ready',terrain:'ready',tilesLoaded:true});
  assert.ok(value()>covered&&value()<100);
  ticket.mapStage('ready');
  assert.equal(value(),100);
  ticket.close();
  const next=loader.open('vdt',{title:'Flight',language:'en',label:'Loading'});
  ticket.mapStage('setup');
  assert.equal(bar['aria-valuenow'],undefined);
  assert.equal(bar.style['--loading-progress'],'0%');
  next.close();
  const english=loader.open('operations',{language:'en',title:'AAM simulator',label:'Loading'});
  english.mapStage('map',{imagery:'pending'});
  assert.match(title.textContent,/imagery/);

  english.close();
});

test('scheduled aircraft counts and facilities advance the same cover, with no completion on failure',async()=>{
  const {WorkspaceLoading}=await import('../../../platform/web/shell/workspace_loading.js');
  const {dialog,get}=loadingScreen(),loader=new WorkspaceLoading(dialog);
  const cover=loader.open('operations',{schedule:true,language:'en',title:'Fleet',label:'Loading'});
  const value=()=>Number(get('.operations-loading-bar')['aria-valuenow']);
  cover.mapStage('routes');
  const base=value();
  cover.destination({phase:'preparing',ready:2,total:4});
  assert.match(get('#operations-loading-label').textContent,/2 \/ 4/);
  const half=value();assert.ok(half>base);
  cover.destination({phase:'preparing',ready:2,total:12});
  assert.equal(value(),half);
  cover.destination({phase:'preparing',ready:4,total:4});
  assert.ok(value()>half&&value()<100);
  cover.destination({phase:'facilities'});
  assert.match(get('#operations-loading-label').textContent,/facilities/);
  cover.fail('Failed',()=>{});
  cover.mapStage('ready');
  assert.ok(value()<100);
  cover.close();
});

test('flight progress combines parallel plan and map steps without skipping the pending calculation',async()=>{
  const {WorkspaceLoading}=await import('../../../platform/web/shell/workspace_loading.js');
  const {dialog,get}=loadingScreen(),loader=new WorkspaceLoading(dialog);
  for(const replay of [false,true]){
    const cover=loader.open('plan',{title:'Flight',label:'Opening',language:'en',replay});
    const value=()=>Number(get('.operations-loading-bar')['aria-valuenow']);
    cover.planStage(replay?'record':'fly');
    cover.mapProgress('map',{imagery:'ready',terrain:'ready',tilesLoaded:true});
    const map=value();assert.ok(map>0&&map<100);
    assert.match(get('#operations-loading-label').textContent,replay?/record/:/Computing/);
    cover.planStage('terrain');
    const terrain=value();assert.ok(terrain>map);
    cover.planStage('scene');
    assert.ok(value()>terrain&&value()<100);
    cover.planStage('ready');
    assert.equal(value(),100);
    cover.close();
  }
});

test('flight file progress advances on actual bytes, never rewinds on a retry or alters the next flight',async()=>{
  const {WorkspaceLoading}=await import('../../../platform/web/shell/workspace_loading.js');
  const {dialog,get}=loadingScreen(),loader=new WorkspaceLoading(dialog);
  for(const language of ['ko','en']){
    const cover=loader.open('plan',{language,title:'Flight',label:'Opening'});
    const value=()=>Number(get('.operations-loading-bar')['aria-valuenow']);
    cover.mapProgress('drawn');
    cover.planStage('scene');
    const start=value();
    cover.modelProgress({loaded:4e6,total:0});
    assert.equal(value(),start);
    assert.match(get('#operations-loading-label').textContent,/4 MB/);
    cover.modelProgress({loaded:12e6,total:32e6});
    assert.match(get('#operations-loading-label').textContent,/12 \/ 32 MB/);
    const half=value();
    assert.ok(half>start);
    cover.modelProgress({loaded:2e6,total:32e6});
    assert.equal(value(),half);
    cover.modelProgress({loaded:32e6,total:32e6});
    assert.ok(value()>half&&value()<100);
    cover.planStage('materials');
    cover.modelProgress({loaded:31e6,total:32e6});
    assert.doesNotMatch(get('#operations-loading-label').textContent,/MB/);
    cover.close();
    cover.modelProgress({loaded:28e6,total:32e6});
    assert.doesNotMatch(get('#operations-loading-label').textContent,/MB/);
  }
});

test('a prepared flight advances through model upload, materials and local buildings before opening',async()=>{
  const {WorkspaceLoading}=await import('../../../platform/web/shell/workspace_loading.js');
  const {dialog,get}=loadingScreen(),loader=new WorkspaceLoading(dialog);
  const cover=loader.open('plan',{language:'en',title:'Flight',label:'Opening',initialShare:.3});
  const value=()=>Number(get('.operations-loading-bar')['aria-valuenow']);
  assert.equal(value(),30,'handoff must be visible before the first map progress report');
  cover.mapProgress('drawn');
  cover.planStage('scene');
  let before=value();
  for(const [step,word] of [['mesh',/model/],['materials',/materials/],['aircraft',/buildings/]]){
    cover.planStage(step,{pending:'buildings'});
    assert.ok(value()>before&&value()<100,step);
    assert.match(get('#operations-loading-label').textContent,word);
    if(step==='materials'){
      const materialStart=value();
      cover.planStage(step,{ready:7});
      assert.match(get('#operations-loading-label').textContent,/7 ready/);
      assert.equal(value(),materialStart,'partial discovery has no denominator');
      cover.planStage(step,{ready:18,total:36});
      assert.match(get('#operations-loading-label').textContent,/18 \/ 36/);
      assert.ok(value()>materialStart&&value()<100);
    }
    before=value();
  }
  cover.planStage('ready');
  assert.equal(value(),100);
  cover.close();
});

test('the flight cover names the first thing it still waits for, whatever is done before it',async()=>{
  const {WorkspaceLoading}=await import('../../../platform/web/shell/workspace_loading.js');
  const {dialog,get}=loadingScreen(),loader=new WorkspaceLoading(dialog),said=()=>get('#operations-loading-label').textContent;
  for(const kind of ['drone','vdt']){
    const ticket=loader.open(kind,{title:'Flight',label:'Loading',language:'en'});
    ticket.flightProgress(null,{aircraft:true,site:false,map:true});
    assert.match(said(),/takeoff area/);
    assert.equal(get('.operations-loading-bar')['aria-valuenow'],undefined);
    ticket.flightProgress(.88,{aircraft:true,site:true,map:false});
    assert.match(said(),/terrain/);
    ticket.flightProgress(.9,{aircraft:true,site:true,map:false,pending:'buildings',tiles:45});
    assert.match(said(),/building.*45/i);
    ticket.flightProgress(.95,{aircraft:true,site:true,map:false,pending:'surround'});
    assert.match(said(),/panorama/);
    ticket.flightProgress(1,{aircraft:true,site:true,map:true});
    assert.match(said(),/flight view/);
    ticket.close();
  }
});

test('loading views use the selected GLB and takeoff attitude, never the display label',async()=>{
  const {rotorView}=await import('../../../platform/web/shell/branding/rotor_views.js');
  const base='/visual-assets/aircraft/civilian/';
  const views=['kp2a','kp2a_skid','joby_s4','projectairsim_airtaxi','amvlab_evtol','drone_compact','drone_camera',
    'drone_utility','drone_hex_pro','drone_vtol_pusher','drone_kp2_mini','drone_high_wing','drone_powered_glider'];
  const paths=new Set();
  for(const id of views){
    const source=new URL('../../../models/visual_assets/aircraft/civilian/'+id+'/asset.json',import.meta.url);
    const meta=JSON.parse(readFileSync(source,'utf8'));
    const glb=(meta.flight_visual??meta.vdt_visual??meta.model).path;
    for(const runway of id==='drone_kp2_mini'?[false,true]:[false]){
      const url=rotorView(base+id+'/'+glb+'?v=123',runway);
      assert.ok(url?.startsWith('/static/shell/branding/rotors/'),id);
      const data=readFileSync(browserResourceFile('/static/'+url.slice(8)));
      assert.equal(data.toString('ascii',8,12),'WEBP');
      assert.ok(data.includes('ANIM') && data.includes('ANMF'),id);
      paths.add(url);
    }
  }
  assert.equal(paths.size,14);
  assert.equal(rotorView(base+'drone_kp2_mini/model.glb'),undefined);
  assert.equal(rotorView('/unknown/model.glb'),undefined);
});

test('a moving portrait wins over late stills, honours motion changes and cannot leak into a retry',async()=>{
  const {WorkspaceLoading}=await import('../../../platform/web/shell/workspace_loading.js');
  const {dialog,get}=loadingScreen(),images=[];
  const motion=new EventTarget();
  motion.matches=true;
  dialog.ownerDocument={defaultView:{matchMedia:()=>motion},createElement(tag){
    if(tag==='canvas')return {getContext:()=>({drawImage(){}})};
    const image={};images.push(image);return image;
  }};
  const loader=new WorkspaceLoading(dialog);
  let visible,finish;
  get('#operations-loading-aircraft').replaceChildren=child=>{visible=child;};
  const portrait=new Promise(resolve=>{finish=resolve;});
  const modelUrl='/visual-assets/aircraft/civilian/drone_kp2_mini/vdt_model.glb?v=123';
  const first=loader.open('vdt',{modelUrl,portrait});
  assert.equal(images.length,1);
  const movie=images[0];movie.onload();
  finish({width:30,height:20});await portrait;
  assert.equal(visible,movie);
  motion.matches=false;motion.dispatchEvent(new Event('change'));
  assert.equal(visible.width,30);
  motion.matches=true;motion.dispatchEvent(new Event('change'));
  images.at(-1).onload();
  assert.equal(visible.src,movie.src);
  first.close();
  const second=loader.open('drone',{runway:true});
  second.preview('still.webp',modelUrl);
  const runway=images.find(image=>image.src?.includes('runway'));
  const still=images.find(image=>image.src==='still.webp');
  still.onload();assert.equal(visible,still);
  runway.onload();assert.equal(visible,runway);
  assert.notEqual(runway.src,movie.src);
  second.fail('unavailable',()=>{});assert.equal(visible,still);
  second.close();runway.onload?.();assert.equal(visible,undefined);
  const next=loader.open('drone',{modelUrl});
  const late=images.at(-1).onload;
  next.preview('fallback.webp','/visual-assets/aircraft/civilian/drone_camera/model.glb');
  images.at(-1).onload();
  const fallback=images.at(-1);
  images.at(-2).onerror?.();late();
  assert.equal(visible,fallback);
  next.close();
  const count=images.length;
  motion.dispatchEvent(new Event('change'));assert.equal(images.length,count);
});
