import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const [url,output,option]=process.argv.slice(2);
assert.ok(url&&output,'usage: node integrated_operations_screens.mjs <base-url> <output-dir> [--load-example | --entry-retry]');
const loadExample=option==='--load-example';
const checkRetry=option==='--entry-retry';
const library=path.resolve(path.dirname(process.execPath),'../node_modules/playwright/index.mjs');
const {chromium}=await import(pathToFileURL(library).href);
await mkdir(output,{recursive:true});
const browser=await chromium.launch({channel:'msedge',headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const context=await browser.newContext({viewport:{width:1280,height:720},reducedMotion:checkRetry?'reduce':'no-preference',serviceWorkers:'block'});
await context.addInitScript(()=>{
  localStorage.setItem('aerodt.theme.v1','light');
  const entry=globalThis.operationsEntryFrames={loading:0,cinematic:0,firstHeight:null};
  function observe(){
    const globe=globalThis.aerodtDiagnostics?.globe;
    if(globe&&document.body.dataset.workspaceMode==='operations'){
      if(globe.entryActive)entry.cinematic++;
      if(document.querySelector('#operations-loading').open)entry.loading++;
      else if(!document.querySelector('#home').open&&document.querySelector('#domain-reveal').hidden){
        entry.firstHeight=globe.viewer.camera.positionCartographic.height;
        return;
      }
    }
    requestAnimationFrame(observe);
  }
  requestAnimationFrame(observe);
});
const page=await context.newPage();
const modeRoute='#/uam/design_analysis/operations';
const base=new URL(url);
const scenario='/api/simulation/scenario';
const report={shots:[],pageErrors:[],integratedRequests:[],simulationResponses:{},forecastRequests:[],unexpectedFlightCommands:[]};
let ownedScenario=null;
let heldRevision=null;
page.on('pageerror',error=>report.pageErrors.push(error.message));
page.on('request',request=>{
  const pathname=new URL(request.url()).pathname;
  if(pathname.startsWith('/api/v1/integrated-operations/'))report.integratedRequests.push(pathname);
  if(/^\/api\/(prediction\/risk|live\/trajectory\/)/.test(pathname))report.forecastRequests.push(pathname);
  if(!ownedScenario&&request.method()!=='GET'&&[scenario,scenario+'/control'].includes(pathname))report.unexpectedFlightCommands.push(pathname);
});
page.on('response',response=>{
  const pathname=new URL(response.url()).pathname;
  if(pathname.startsWith('/api/simulation/'))report.simulationResponses[pathname]=response.status();
});
await context.route('**/*',async route=>{
  const request=route.request(),pathname=new URL(request.url()).pathname;
  if(heldRevision&&pathname==='/api/operations/context/revision')await heldRevision;
  const allow=['GET','HEAD','OPTIONS'].includes(request.method())||pathname==='/api/simulation/vertiports/preview'||
    (ownedScenario&&pathname===scenario+'/control');
  return allow?route.continue():route.fulfill({status:204,body:''});
});

const endpoint=suffix=>String(new URL(scenario+suffix,base));
const shot=async name=>{
  const file=name+'.png';
  await page.screenshot({path:path.join(output,file),animations:name.startsWith('00')?'allow':'disabled'});
  report.shots.push(file);
};
const rail=['운용 환경','시뮬레이션 설정','이해관계자','운항 분석','라이브러리'];
const toolsOnScreen=()=>page.locator('#main-workspace:visible, #uam-display-menu:visible, .ww-shell:visible').count();
// Read the painted control, including controls rendered inside a work panel's shadow root.
report.corners={};
async function checkCorners(area,groups){
  for(const [role,selectors] of Object.entries(groups)){
    for(const selector of selectors){
      const element=page.locator(selector).first();
      await element.waitFor({state:'visible'});
      const {expected,actual}=await element.evaluate((node,role)=>{
        const style=getComputedStyle(node);
        const expected=getComputedStyle(document.documentElement).getPropertyValue('--adt-radius-'+role).trim();
        return {expected,actual:style.borderRadius};
      },role);
      assert.ok(expected,role);
      assert.equal(actual,expected,area+' '+selector);
      (report.corners[area]??={})[selector]=actual;
    }
  }
}
async function checkMapChrome(area){
  await checkCorners(area,{
    panel:['#layers','#clock','#domain-badge','#camera','#attribution'],
    control:['#layer-uam','#focus-exit','#sound-toggle','#mode-simulation','#zoom-in'],
  });
  const materials=await page.locator('#layers,#domain-badge,#camera,#attribution').evaluateAll(nodes=>nodes.map(node=>{
    const style=getComputedStyle(node);
    return [style.backgroundImage,style.borderTopWidth,style.borderTopColor,style.boxShadow];
  }));
  assert.equal(materials[0][1],'1px');
  for(const material of materials)assert.deepEqual(material,materials[0],area+' map surfaces');
}
async function checkLoadingMark(){
  const mark=page.locator('#operations-loading .operations-loading-mark');
  await page.waitForFunction(()=>[...document.querySelectorAll('#operations-loading use')].every(wing=>wing.getBBox().width>0));
  const sample=time=>mark.evaluate((logo,time)=>{
    const animations=logo.getAnimations({subtree:true});
    for(const animation of animations){animation.pause();animation.currentTime=time;}
    return {animations:animations.length,positions:[...logo.querySelectorAll('g')].map(wing=>{
      const css=getComputedStyle(wing),matrix=new DOMMatrixReadOnly(css.transform==='none'?undefined:css.transform);
      return {x:matrix.e,y:matrix.f,opacity:Number(css.opacity)};
    })};
  },time);
  const approach=await sample(120);
  assert.equal(approach.positions.length,3);
  if(checkRetry){
    assert.equal(approach.animations,0,'reduced motion displays the assembled mark');
  }else{
    assert.ok(approach.positions.every(wing=>wing.x < -5));
    assert.ok(approach.positions[0].y < -2&&approach.positions[1].y>2);
    await shot('00a-wings-approaching');
  }
  const joined=await sample(1250);
  assert.ok(joined.positions.every(wing=>wing.x===0&&wing.y===0&&wing.opacity===1));
  await shot('00-operations-loading');
  await mark.evaluate(logo=>logo.getAnimations({subtree:true}).forEach(animation=>animation.play()));
  report.mark={moving:approach.animations>0,wings:joined.positions.length,assembled:true};
}
async function readyMap(){
  await page.waitForFunction(()=>document.body.dataset.workspaceMode==='operations'&&
    document.body.dataset.solution==='design_analysis'&&!document.querySelector('#operations-loading').open&&
    !document.querySelector('#home').open&&document.querySelector('#domain-reveal').hidden&&
    globalThis.operationsEntryFrames.firstHeight!==null,null,{timeout:120000});
  assert.equal(await toolsOnScreen(),0,'the first view contains only the map and its controls');
  assert.equal(await page.locator('#rail [data-work-active=true]:visible').count(),0);
  const entry=await page.evaluate(()=>{
    const globe=globalThis.aerodtDiagnostics.globe;
    document.querySelector('#model-diagnostics').style.display='none';
    return {...globalThis.operationsEntryFrames,ports:globe.vertiportLayer.records.size,links:globe.routeLayer.network?.links.length};
  });
  assert.ok(entry.loading>0&&entry.cinematic===0);
  assert.ok(Math.abs(entry.firstHeight-120000)<5,'first exposed frame uses the Seoul operating view');
  assert.ok(entry.ports>0&&entry.links>0,'the operating map already contains facilities and routes');
  return entry;
}
async function visibleSimulation(){
  await page.locator('#mode-simulation').click();
  await page.locator('#sim-flow-single').waitFor({timeout:120000});
  assert.equal(await page.locator('#studio-shell').isHidden(),true);
  assert.equal(await page.locator('#main-workspace .mw-title').innerText(),'시뮬레이션 설정');
  await page.waitForFunction(()=>!document.querySelector('body > #globe').inert);
  assert.deepEqual(await page.locator('#rail .rail-nav .rail-button:visible').allInnerTexts(),rail);
  for(const tool of ['#mode-live','#mode-prediction','#layer-aircraft','#layer-satellite']){
    assert.equal(await page.locator(tool).isVisible(),false,tool);
  }
  assert.equal(await page.locator('#layer-uam').getAttribute('aria-label'),'시각화');
  assert.equal(await page.locator('body > #globe canvas').count(),1);
}
async function checkMapTools(){
  const trigger=page.locator('#layer-uam'),menu=page.locator('#uam-display-menu');
  const passengers=page.locator('#plan-passengers');
  await passengers.fill('2');
  await trigger.click();
  assert.equal(await toolsOnScreen(),1);
  const ports=menu.getByRole('switch',{name:'버티포트 시설',exact:true});
  const existing=await ports.getAttribute('aria-checked');
  await ports.click();
  await page.waitForFunction(v=>globalThis.aerodtDiagnostics.globe.uamDisplay.ports!==v,existing==='true');
  await ports.click();
  assert.equal(await menu.getByRole('switch').count(),10);
  assert.equal(await menu.locator('.uam-prediction-controls').isVisible(),false);
  await checkCorners('mapMenu',{panel:['#uam-display-menu','.map-tools-groups'],control:['.map-tools-groups button','.uam-display-row']});
  const switchShape=await ports.locator('i').evaluate(track=>{
    const thumb=getComputedStyle(track,'::after');
    return [getComputedStyle(track).borderRadius,thumb.borderRadius,thumb.width===thumb.height];
  });
  assert.deepEqual(switchShape,[await ports.evaluate(node=>getComputedStyle(node).getPropertyValue('--adt-radius-pill').trim()),'50%',true]);
  await shot('04-map-operations');
  await menu.getByRole('button',{name:'배경 지도',exact:true}).click();
  assert.equal(await ports.isVisible(),false);
  assert.equal(await menu.locator('#map-visibility button:visible').count(),6);
  const places=menu.locator('#place-names'),shown=await places.getAttribute('aria-pressed');
  await places.click();assert.notEqual(await places.getAttribute('aria-pressed'),shown);
  await places.click();
  await shot('05-map-background');
  await page.locator('#settings').click();
  const settings=page.locator('#main-workspace .ww-settings-window:visible');
  await settings.waitFor();
  assert.equal(await toolsOnScreen(),1);
  assert.equal(await menu.isVisible(),false);
  assert.equal(await page.locator('#settings').getAttribute('aria-expanded'),'true');
  for(const id of ['render-settings','map-sources','building-settings','sound-volume']){
    assert.equal(await settings.locator(`[data-settings-source-id="${id}"]`).count(),1,id);
  }
  assert.equal(await settings.locator('[data-settings-source-id="map-visibility"]').count(),0);
  await checkCorners('preferences',{panel:['.mw-root','.ww-settings-window .display-calibration'],control:['.mw-close','.ww-settings-window select:visible']});
  await shot('06-preferences');
  const workspace=page.locator('#main-workspace');
  const dockedWidth=(await workspace.boundingBox()).width;
  await workspace.getByRole('button',{name:'크게 보기'}).click();
  await page.waitForFunction(width=>document.querySelector('#main-workspace').clientWidth>width+50,dockedWidth);
  await workspace.getByRole('button',{name:'지도와 함께'}).click();
  await page.waitForFunction(width=>document.querySelector('#main-workspace').getBoundingClientRect().width===width,dockedWidth);
  await trigger.click();
  assert.equal(await toolsOnScreen(),1);
  assert.equal(await settings.isVisible(),false);
  await menu.getByRole('button',{name:'배경 지도',exact:true}).press('Escape');
  assert.equal(await menu.isVisible(),false);
  assert.equal(await trigger.evaluate(node=>node===document.activeElement),true);
  assert.equal(await toolsOnScreen(),0);
  await page.locator('#mode-simulation').click();
  assert.equal(await passengers.inputValue(),'2','map and settings preserve the flight draft');
  await page.locator('#mode-simulation').click();assert.equal(await toolsOnScreen(),0);
  await page.locator('#mode-simulation').click();assert.equal(await toolsOnScreen(),1);
}
try {
  await page.goto(new URL('/?diagnostics#/home',base).href,{waitUntil:'domcontentloaded'});
  await page.locator('#home[open] [data-solution="design_analysis"]').click({timeout:120000});
  await page.evaluate(()=>{
    globalThis.originalGlobe=document.querySelector('body > #globe canvas');
    document.querySelector('#model-diagnostics').style.display='none';
  });
  const operations=page.locator('#home[open] [data-mode="operations"]');
  if(checkRetry){
    await page.locator('[data-home-language=en]').click();
    const environment='**/api/operations/context/environment';
    await page.route(environment,route=>route.fulfill({status:503,body:'{}',contentType:'application/json'}));
    await operations.click();
    await page.locator('#home[open] [data-home-status]').filter({hasText:'vertiports and routes'}).waitFor({timeout:60000});
    assert.equal(await page.locator('#operations-loading').isVisible(),false);
    await page.unroute(environment);
    report.retry=true;
  }
  let releaseRevision;
  heldRevision=new Promise(resolve=>{releaseRevision=resolve;});
  try{
    await operations.click();
    await page.locator('#operations-loading:modal').waitFor();
    await checkLoadingMark();
  }finally{heldRevision=null;releaseRevision();}
  report.menuEntry=await readyMap();
  await checkMapChrome('lightMap');
  await shot('01-map-ready');
  await visibleSimulation();
  assert.equal(new URL(page.url()).hash,modeRoute);
  assert.equal(await page.evaluate(()=>globalThis.originalGlobe===document.querySelector('body > #globe canvas')),true);
  await checkCorners('singleFlight',{panel:['.mw-root','.plan-section'],control:['#sim-flow-single','#plan-from_vertiport','#plan-passengers']});
  await shot('01-simulation');
  assert.deepEqual(await page.evaluate(()=>{
    const globe=globalThis.aerodtDiagnostics.globe;
    return [globe.predictUam,globe.predictAircraft,globe.entityScene.layers.aircraft.visible];
  }),[false,false,false]);
  await checkMapTools();
  await page.locator('#zoom-in').click();
  await page.waitForFunction(()=>{const g=globalThis.aerodtDiagnostics.globe;
    return !g.motion.active&&g.viewer.camera.positionCartographic.height<110000;});
  const zoom=()=>page.evaluate(()=>globalThis.aerodtDiagnostics.globe.viewer.camera.positionCartographic.height);
  const beforeReturn=await zoom();
  await page.locator('#domain-badge').click();
  await operations.click();
  await readyMap();
  assert.ok(Math.abs(await zoom()-beforeReturn)<5,'returning keeps the current camera');
  await page.locator('#mode-simulation').click();
  assert.equal(await page.locator('#plan-passengers').inputValue(),'2');
  report.returnKeepsViewAndDraft=true;
  await page.locator('#sim-flow-multi').click();
  await page.locator('#dm-head-scope').waitFor();
  await page.locator('#demand-scope-table .dm-row-group').first().waitFor();
  await page.waitForFunction(()=>document.querySelector('#main-workspace .mw-page:not([hidden]) .mw-panel')?.shadowRoot
    ?.querySelector('#demand-summary')&&globalThis.aerodtDiagnostics.globe.vertiportLayer.records.size>1);
  report.groups=await page.locator('#demand-scope-table .dm-row-group').evaluateAll(rows=>rows.map(row=>row.dataset.group));
  assert.equal(await page.locator('#dm-head-demand').isVisible(),true);
  await checkCorners('demand',{panel:['.sim-readiness','.dm-step','#demand-scope-table'],control:['#sim-flow-multi','#dm-head-scope']});
  await shot('02-multi-flight');
  await page.locator('#mode-environment').click();
  assert.equal(await page.locator('.mw-title').innerText(),'운용 환경');
  for(const tab of ['vertiports','routes','reports'])await page.locator('#sim-tab-'+tab).waitFor();
  await checkCorners('vertiports',{panel:['.vp-editor-header','.sim-thumb','.sim-fieldset'],control:['.vp-editor-header select','#sim-tab-routes']});
  await page.locator('#sim-tab-routes').click();
  await page.locator('#route-slot').waitFor();
  await checkCorners('routes',{panel:['#route-status'],tag:['#route-mode']});
  await shot('03-environment');
  for(const [id,title] of [['stakeholders','이해관계자'],['analysis','운항 분석'],['library','라이브러리']]){
    await page.locator('#mode-'+id).click();
    assert.equal(await page.locator('.mw-title').innerText(),title);
    assert.equal(await toolsOnScreen(),1);
    if(id==='stakeholders'){
      await checkCorners('stakeholders',{panel:['.stakeholder-console:visible'],control:['#stakeholder-decisions']});
      await page.locator('#stakeholder-decisions').click();
      await page.locator('.ww-shell[data-window-kind="decision"]:visible').waitFor();
      assert.equal(await toolsOnScreen(),1);
      await checkCorners('decisions',{panel:['.ww-shell:visible'],control:['.ww-shell:visible .ww-close','.dc-secondary:visible'],tag:['.dc-tag:visible']});
      await shot('03a-decisions');
      await page.locator('#layer-uam').click();
      assert.equal(await toolsOnScreen(),1);
      assert.equal(await page.locator('.ww-shell:visible').count(),0);
    }else if(id==='analysis'){
      await checkCorners('analysis',{panel:['.oa-workspace:visible'],control:['.oa-workspace select:visible']});
    }else if(id==='library'){
      await checkCorners('library',{panel:['.library-group:visible'],control:['.library-group-head:visible']});
    }
  }
  await page.locator('.mw-close').click();
  assert.equal(await toolsOnScreen(),0,'closing a tool returns to the map');
  await page.locator('#mode-simulation').click();
  await page.locator('#sim-flow-single').click();
  await page.locator('#theme-toggle').click();
  await page.setViewportSize({width:1920,height:1080});
  await page.locator('#layer-uam').click();
  await page.getByRole('button',{name:'운항 요소',exact:true}).click();
  await checkMapChrome('darkMap');
  await shot('07-map-dark-desktop');
  for(const width of [700,540,390,320]){
    await page.setViewportSize({width,height:760});
    await page.waitForFunction(()=>document.querySelector('#uam-display-menu').getBoundingClientRect().right<=innerWidth);
    const reachable=await page.locator('#uam-display-menu button:visible').first().evaluate(node=>{
      const r=node.getBoundingClientRect();return node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    });
    assert.equal(reachable,true,'map controls reachable at '+width);
    await checkCorners('width'+width,{panel:['#layers','#clock','#domain-badge','#uam-display-menu'],control:['#layer-uam']});
    if(width===390)await shot('08-map-mobile');
  }
  await page.setViewportSize({width:1280,height:720});

  if(loadExample){
    const status=await (await context.request.get(endpoint('/status'))).json();
    assert.equal(status.loaded,false,'test requires an unused Simulation session');
    const response=await context.request.post(endpoint('/example'),{data:{},timeout:150000});
    const loaded=await response.json();
    assert.ok(response.ok(),loaded.message??String(response.status()));
    ownedScenario=(await (await context.request.get(endpoint('/status'))).json()).scenario_id;
    assert.ok(ownedScenario&&loaded.schedule.flights>0);
    report.plan={flights:loaded.schedule.flights,aircraft:loaded.schedule.aircraft};
  }
  await page.goto(new URL('/?diagnostics&direct'+modeRoute,base).href,{waitUntil:'domcontentloaded'});
  report.directEntry=await readyMap();
  assert.equal(new URL(page.url()).hash,modeRoute);
  report.directLink=true;
  if(ownedScenario){
    await visibleSimulation();
    await page.locator('#sim-flow-multi').click();
    await page.locator('#demand-plan-open').click({timeout:40000});
    await page.locator('#scenario-play').waitFor();
    assert.equal(await page.locator('#scenario-reset').isVisible(),true);
    await checkCorners('replay',{panel:['.sc-surface:visible'],control:['#scenario-play','#scenario-reset'],tag:['#scenario-state']});
    const status=await (await context.request.get(endpoint('/status'))).json();
    assert.equal(status.scenario_id,ownedScenario);
    assert.equal(status.control_open,true);
    await page.locator('#settings').click();
    await page.locator('#layer-uam').click();
    await page.locator('#mode-environment').click();
    assert.equal(await toolsOnScreen(),1);
    await page.locator('.mw-close').click();
    await page.locator('#scenario-play').waitFor();
    const after=await (await context.request.get(endpoint('/status'))).json();
    assert.deepEqual([after.scenario_id,after.state,after.control_open],[status.scenario_id,status.state,true]);
    report.plan.toolSwitchPreservesSession=true;
    await shot('09-plan-replay-ready');
    await page.locator('#scenario-play').click();
    await page.locator('#scenario-pause:enabled').waitFor();
    await page.locator('#layer-uam').click();
    assert.equal(await toolsOnScreen(),1);
    await page.locator('#settings').click();
    assert.equal(await toolsOnScreen(),1);
    await page.locator('.mw-close').click();
    assert.equal(await toolsOnScreen(),0);
    const advancing=await page.waitForFunction(async ({url,id,start})=>{
      const state=await (await fetch(url)).json();
      if(state.scenario_id===id&&state.state==='playing'&&state.control_open&&state.time_s>start)return state.time_s;
    },{url:endpoint('/status'),id:ownedScenario,start:after.time_s},{polling:500,timeout:30000});
    report.plan.playbackAcrossTools={fromSeconds:after.time_s,toSeconds:await advancing.jsonValue()};
    await page.locator('#scenario-pause').click();
    await page.locator('#scenario-play:enabled').waitFor();
    await page.locator('#scenario-close').click();
  }
  assert.deepEqual(report.integratedRequests,[]);
  assert.deepEqual(report.forecastRequests,[]);
  assert.deepEqual(report.unexpectedFlightCommands,[]);
  report.singleTool={draftRestored:true,auxiliaryReplaced:true,breakpoints:[320,390,540,700,1280,1920]};
  assert.deepEqual(report.pageErrors,[]);
} finally {
  if(ownedScenario){
    const status=await (await context.request.get(endpoint('/status'))).json().catch(()=>null);
    if(status?.scenario_id===ownedScenario)await context.request.delete(endpoint(''));
  }
  await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));
  await browser.close();
}
