// The one cover of the map and of a flight (shell/workspace_loading.js): who may write on it, what it says, how it is left.
import {browserResourceFile} from './web_resource_paths.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {StudioShell} from '../../../platform/web/shell/studio_shell.js';
import {miniDocument} from './shell_dom.mjs';

const read=path=>readFileSync(browserResourceFile('/static/'+path),'utf8');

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
  const page={window:{},operationsLoading:{open:false},home:{language:'ko'},studioShell,covers:{open:()=>cover},workspaceLabel:()=>'',goAbove(){}};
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
test('the AAM cover reports the actual setup, route and map steps without simulating a percentage',async()=>{
  const {WorkspaceLoading}=await import('../../../platform/web/shell/workspace_loading.js');
  const {dialog,get}=loadingScreen(),loader=new WorkspaceLoading(dialog);
  const ticket=loader.open('operations',{title:'AAM 통합 시뮬레이션',label:'준비 중'});
  const bar=get('.operations-loading-bar'),title=get('#operations-loading-label');
  ticket.mapStage('setup');


  ticket.mapStage('routes');

  ticket.mapStage('map',{imagery:'ready',terrain:'pending'});
  assert.match(title.textContent,/지형/);

  ticket.mapStage('map',{imagery:'ready',terrain:'ready',tilesLoaded:false});
  assert.match(title.textContent,/주변 지도/);
  ticket.mapStage('ready');
  ticket.close();
  const next=loader.open('vdt',{title:'Flight',language:'en',label:'Loading'});
  ticket.mapStage('setup');

  next.close();
  const english=loader.open('operations',{language:'en',title:'AAM simulator',label:'Loading'});
  english.mapStage('map',{imagery:'pending'});
  assert.match(title.textContent,/imagery/);

  english.close();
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
