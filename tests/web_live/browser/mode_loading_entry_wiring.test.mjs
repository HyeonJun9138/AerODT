import {browserResourceFile} from './web_resource_paths.mjs';
// What the page has to keep true for a card's mark to carry on as the loading mark:
// where the entry is asked for, where the screen is held, and the drawing both share.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {MARK_LOOP_MS} from '../../../platform/web/shell/mode_loading_entry.js';
import {StudioShell} from '../../../platform/web/shell/studio_shell.js';
import {miniDocument} from './shell_dom.mjs';

const read=path=>readFileSync(browserResourceFile('/static/'+path),'utf8');

test('a mode that opens the shared map is entered from its card, and its screen is held before the map shows',()=>{
  const app=read('app.js');
  assert.match(app,/import \{ModeLoadingEntry\} from '\.\/shell\/mode_loading_entry\.js';/);
  assert.match(app,/new ModeLoadingEntry\(\{document,window,directory:\$\('home'\),loading:operationsLoading\}\)/);
  assert.match(app,/navigateMode:\(item,swap\)=>\{\s*if\(opensSimulation\(item\)\)loadingEntry\.enterFrom\(item,swap\);/);
  const open=app.slice(app.indexOf('const openMode=async'),app.indexOf('const home=new HomeScreen'));
  const shown=open.indexOf("covers.open('operations'"),held=open.indexOf('await loadingEntry.held()');
  const applied=open.lastIndexOf('applySolution(solution,item,shown)'),revealed=open.indexOf('revealWorkspace(solution.domain)'),closed=open.indexOf('cover.close()');
  assert.ok(shown>=0&&held>shown,'the screen is shown before the entry has anything to hold');
  assert.ok(applied>held&&revealed>held,'the map\'s own entry is not played behind a screen that is still up');
  assert.ok(closed>revealed);
  assert.ok(held<open.indexOf('}catch(error){'),'a map that could not be prepared is not held');
  assert.match(app,/addEventListener\('pagehide',\(\)=>loadingEntry\.destroy\(\),\{once:true\}\)/);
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
  assert.match(app,/await openMode\(solution,next,'kp2_mini'\)/);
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

test('the card and the loading screen draw the same mark, on the same square',()=>{
  const brand=read('shell/studio_brand.js');
  assert.match(brand,/\['operations', new URL\('\.\/branding\/integrated_operations\.svg', import\.meta\.url\)\.href\]/);
  const drawing=read('shell/branding/integrated_operations.svg');
  assert.match(drawing,/viewBox="0 0 48 48"/,'the square the entry measures the loading mark by');
  const html=read('index.html');
  const loading=html.slice(html.indexOf('<dialog id="operations-loading"'),html.indexOf('</dialog>',html.indexOf('<dialog id="operations-loading"')));
  const wings=[...loading.matchAll(/<use href="\/static\/shell\/branding\/integrated_operations\.svg\?v=2#([a-z-]+)"\/>/g)].map(match=>match[1]);
  assert.deepEqual(wings,['upper-wing','lower-wing','center-wing']);
  for(const wing of wings)assert.match(drawing,new RegExp(`id="${wing}"`));
  assert.match(loading,/<svg class="operations-loading-mark" viewBox="-40 -15 128 78"/,'drawn in its own units, not moved or resized within the view');
});

test('home entry fits a two-second loop and all wings wait for arrival',()=>{
  const css=read('domains/uam/integrated_operations/workspace_tools.css');
  assert.match(css,/animation:operations-mark-flight 2s var\(--phase\) infinite both/);
  assert.match(css,/animation:operations-mark-trail 2s var\(--phase\) infinite both/);
  assert.equal(MARK_LOOP_MS,2000);
  const flight=css.slice(css.indexOf('@keyframes operations-mark-flight'),css.indexOf('@keyframes operations-mark-trail'));
  assert.match(flight,/38%,76% \{transform:translate\(0,0\) rotate\(0deg\); opacity:1\}/);
  // The earliest wing is ahead by its phase; the mark has to have arrived before that one leaves.
  const phases=[...css.matchAll(/\.mark-flight-[a-z]+ \{[^}]*--phase:(-?\d+)ms\}/g)].map(match=>Number(match[1]));
  assert.equal(phases.length,3);
  const rests=(.76-.38)*MARK_LOOP_MS+Math.min(...phases);
  const entry=read('shell/mode_loading_entry.js');
  const travel=Number(entry.match(/const TRAVEL_MS=(\d+);/)[1]);
  assert.ok(travel+100<=rests,`the mark travels for ${travel} ms and every wing rests for ${rests} ms`);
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
  const a=loader.open('vdt',{title:'비행체 성능 시험',detail:'KP-2A',label:'기체 설정 확인 중',cancel:()=>canceled++});
  assert.equal(dialog.open,true);
  assert.equal(get('.operations-loading-bar')['aria-valuenow'],undefined);
  assert.equal(get('#operations-loading-detail').textContent,'KP-2A');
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
  assert.equal(get('#operations-loading-detail').hidden,true);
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
  assert.equal(get('#operations-loading-return').textContent,'돌아가기','the shelf the flight was started from');
  a.close();
  const test=loader.open('vdt',{title:'성능 시험',label:'준비 중',visual:true,cancel(){}});
  assert.equal(get('#operations-loading-return').textContent,'시험 조건으로');
  test.close();
  const b=loader.open('drone',{title:'Drone',language:'en',label:'Preparing',cancel(){}});
  assert.equal(get('#operations-loading-return').textContent,'Back');
  b.detail('Airport');b.progress(1);
  assert.equal(get('.operations-loading-bar')['aria-valuenow'],'99','ready is signaled by the scene, not the last tile');
  get('#operations-loading-return').onclick();
  assert.equal(dialog.open,false);
});

test('flight stages describe the visible bottleneck and never carry over to a new workspace',async()=>{
  const {WorkspaceLoading}=await import('../../../platform/web/shell/workspace_loading.js');
  const {dialog,get}=loadingScreen(),loader=new WorkspaceLoading(dialog);
  const first=loader.open('vdt',{title:'비행체 성능 시험',label:'준비'});
  first.flightProgress(.4,{site:false,aircraft:true,map:false});
  assert.equal(get('#operations-loading-stages').hidden,false);
  assert.equal(get('#loading-aircraft').dataset.ready,'true');
  assert.equal(get('#loading-site').dataset.ready,'false');
  assert.match(get('#operations-loading-label').textContent,/이륙장/);
  assert.equal(dialog.dataset.slowFrames,undefined);
  first.flightProgress(.8,{site:true,aircraft:true,map:false,slowFrames:true});
  assert.equal(dialog.dataset.slowFrames,'true');
  assert.match(get('#operations-loading-label').textContent,/주변/);
  first.close();
  const second=loader.open('drone',{title:'Fly',language:'en',label:'Preparing'});
  assert.equal(get('#operations-loading-stages').hidden,true);
  second.flightProgress(.5,{site:true,aircraft:false,map:true});
  first.flightProgress(1,{site:true,aircraft:true,map:true,slowFrames:true});
  assert.equal(dialog.dataset.slowFrames,undefined);
  assert.equal(get('#loading-aircraft').dataset.ready,'false');
  assert.match(get('#operations-loading-label').textContent,/aircraft/i);
  assert.equal(get('#operations-loading-percent').textContent,'50%');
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
  assert.equal(get('#operations-loading-percent').hidden,true);
  assert.equal(get('.operations-loading-bar').hidden,true);
  assert.equal(get('#operations-loading-stages').hidden,true);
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
  const stages=['#loading-aircraft','#loading-site','#loading-map'].map(get);
  ticket.mapStage('setup');
  assert.deepEqual(stages.map(n=>n.textContent),['환경 설정','시설과 항로','3D 지도']);
  assert.equal(stages[0].dataset.current,'true');
  assert.equal(get('#operations-loading-stages').hidden,false);
  ticket.mapStage('routes');
  assert.equal(stages[0].dataset.ready,'true');assert.match(title.textContent,/버티포트/);
  ticket.mapStage('map',{imagery:'ready',terrain:'pending'});
  assert.match(title.textContent,/지형/);
  assert.equal(stages[2].dataset.ready,'false');
  ticket.mapStage('map',{imagery:'ready',terrain:'ready',tilesLoaded:false});
  assert.match(title.textContent,/주변 지도/);
  ticket.mapStage('ready');assert.ok(stages.every(n=>n.dataset.ready==='true'));
  assert.equal(get('#operations-loading-percent').hidden,true);assert.equal(bar['aria-valuenow'],undefined);
  ticket.close();
  const next=loader.open('vdt',{title:'Flight',language:'en',label:'Loading'});
  ticket.mapStage('setup');
  assert.equal(title.textContent,'Loading');assert.equal(get('#operations-loading-stages').hidden,true);
  assert.equal(stages[0].textContent,'Aircraft');assert.notEqual(stages[0].dataset.current,'true');
  next.close();
  const english=loader.open('operations',{language:'en',title:'AAM simulator',label:'Loading'});
  english.mapStage('map',{imagery:'pending'});
  assert.match(title.textContent,/imagery/);
  assert.deepEqual(stages.map(n=>n.textContent),['Settings','Routes','3D map']);
  english.close();
});

test('the flight cover highlights only the first pending prerequisite, including out-of-order completion',async()=>{
  const {WorkspaceLoading}=await import('../../../platform/web/shell/workspace_loading.js');
  const {dialog,get}=loadingScreen(),loader=new WorkspaceLoading(dialog);
  for(const kind of ['drone','vdt']){
    const ticket=loader.open(kind,{title:'Flight',label:'Loading',language:'en'});
    const stages=['#loading-aircraft','#loading-site','#loading-map'].map(get);
    const current=()=>stages.filter(s=>s.dataset.current==='true').map(s=>s.textContent);
    ticket.flightProgress(null,{aircraft:true,site:false,map:true});
    assert.deepEqual(current(),['Takeoff area']);
    assert.equal(stages[2].dataset.ready,'true');
    assert.equal(get('.operations-loading-bar')['aria-valuenow'],undefined);
    ticket.flightProgress(.88,{aircraft:true,site:true,map:false});
    assert.deepEqual(current(),['Surroundings']);
    ticket.flightProgress(1,{aircraft:true,site:true,map:true});
    assert.deepEqual(current(),[]);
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
