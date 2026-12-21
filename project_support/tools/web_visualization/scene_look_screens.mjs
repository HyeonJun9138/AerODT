// Read-only headless Edge look at the integrated-operations map: the scene looks (time of
// day and weather) from a few standing views, the plain look beside them, what the route
// network keeps in sight from each height, and the settings rows that choose all of it.
// Every request that is not a read is answered locally, so nothing is stored and no
// flight is started.
//
// It draws on this machine's own graphics adapter and says which one in the report: the
// pictures and the frame intervals are evidence for this machine, not a promise for another.
//
// usage: node scene_look_screens.mjs --url http://127.0.0.1:18850/ --output <dir>
//          [--provider vworld_3d] [--width 1600 --height 900] [--settle 7000]
import {mkdir,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const options={url:'http://127.0.0.1:18850/',output:path.join(root,'data/workspace/visualization_checks/scene_look_screens'),
  browser:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',provider:'',width:'1600',height:'900',settle:'7000'};
for(let i=2;i<process.argv.length;i+=2){
  const key=process.argv[i].replace(/^--/,'');
  if(!(key in options)||process.argv[i+1]===undefined)throw new Error(`Unknown or missing argument ${key}`);
  options[key]=process.argv[i+1];
}
const {chromium}=await import(pathToFileURL(path.resolve(path.dirname(process.execPath),'../node_modules/playwright/index.mjs')).href);
await mkdir(options.output,{recursive:true});
const report={createdAt:new Date().toISOString(),scope:'LOCAL headless Edge on this machine\'s adapter; writes answered locally',url:options.url,
  provider:options.provider||'(stored default)',blockedWrites:0,pageErrors:[],consoleErrors:[],renderer:null,shots:[],looks:{},reach:{},settings:{}};
const clean=value=>String(value).replace(/https?:\/\/[^\s"'<>]+/g,match=>{try{const u=new URL(match);return u.origin+u.pathname;}catch{return '[url]';}}).slice(0,300);
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const browser=await chromium.launch({executablePath:options.browser,headless:true,
  args:['--no-first-run','--no-default-browser-check','--ignore-gpu-blocklist','--use-angle=d3d11','--enable-gpu',
    '--disable-background-timer-throttling','--disable-renderer-backgrounding']});

// Where the camera stands: a low look along the river, a look across the city, one from
// height, and the view a person usually has of a network: low, with the horizon in it.
const VIEWS={
  horizon:{longitude:126.853,latitude:37.572,height:330,heading:118,pitch:-9},
  river:{longitude:126.99,latitude:37.515,height:520,heading:262,pitch:-9},
  city:{longitude:126.97,latitude:37.52,height:900,heading:20,pitch:-18},
  high:{longitude:126.95,latitude:37.48,height:6500,heading:10,pitch:-32},
};

async function session(theme,steps){
  const context=await browser.newContext({viewport:{width:Number(options.width),height:Number(options.height)},deviceScaleFactor:1,
    reducedMotion:'reduce',serviceWorkers:'block'});
  const stored={'aerodt.theme.v1':theme,
    // The picture is what is looked at here, so the pixels are kept while the camera stands.
    'aerodt.display-quality':'sharp','aerodt.performance.v1':JSON.stringify({preset:'custom',targetFps:60,motionFloor:1}),
    ...(options.provider?{'aerodt.map-display.v1':JSON.stringify({sources:{buildings:{provider:options.provider}},toggles:{}})}:{})};
  await context.addInitScript(entries=>{try{for(const [key,item] of Object.entries(entries))localStorage.setItem(key,item);}catch{}},stored);
  await context.route('**/*',async route=>{
    if(['GET','HEAD','OPTIONS'].includes(route.request().method()))await route.continue();
    else{report.blockedWrites++;await route.fulfill({status:204,body:''});}
  });
  const page=await context.newPage();
  page.on('pageerror',error=>{if(report.pageErrors.length<30)report.pageErrors.push(`${theme}: ${clean(error.message)}`);});
  page.on('console',message=>{if(message.type()==='error'&&report.consoleErrors.length<40)report.consoleErrors.push(`${theme}: ${clean(message.text())}`);});
  const shot=async name=>{const file=`${name}-${theme}.png`;await page.screenshot({path:path.join(options.output,file)});report.shots.push(file);};
  try{
    const target=new URL(options.url);target.searchParams.set('diagnostics','');target.hash='#/uam/design_analysis/operations';
    await page.goto(target.href,{waitUntil:'domcontentloaded',timeout:60000});
    await page.waitForFunction(()=>globalThis.aerodtDiagnostics?.globe,null,{timeout:240000});
    // The map is the page once the operations cover has gone and the globe takes input.
    await page.waitForFunction(()=>document.body.dataset.domain==='uam'&&!document.getElementById('operations-loading')?.open&&
      !document.querySelector('body > #globe')?.inert,null,{timeout:240000});
    // The arrival flight begins a moment after the page is there: wait for it to have been over a while.
    for(let quiet=0,began=Date.now();quiet<8&&Date.now()-began<180000;){
      await pause(500);
      quiet=await page.evaluate(()=>!aerodtDiagnostics.globe.entryActive&&!aerodtDiagnostics.globe.transitioning)?quiet+1:0;
    }
    await page.evaluate(()=>{document.querySelector('#main-workspace button[aria-label="지도만 보기"]')?.click();
      const readout=document.getElementById('model-diagnostics');if(readout)readout.style.display='none';});
    await pause(600);
    await steps(page,shot);
  }finally{await context.close();}
}
async function stand(page,name){
  await page.evaluate(view=>{const g=aerodtDiagnostics.globe,C=Cesium,v=g.viewer;v.camera.cancelFlight();
    v.camera.setView({destination:C.Cartesian3.fromDegrees(view.longitude,view.latitude,view.height),
      orientation:{heading:C.Math.toRadians(view.heading),pitch:C.Math.toRadians(view.pitch),roll:0}});},VIEWS[name]);
  const settle=Number(options.settle),started=Date.now();
  while(Date.now()-started<settle*5){
    await pause(1200);
    const idle=await page.evaluate(()=>{const g=aerodtDiagnostics.globe,s=g.viewer.scene;
      return s.globe.tilesLoaded&&[g.vworld3d?.tileset,g.buildings?.tileset].filter(t=>t&&t.show).every(t=>t.tilesLoaded);});
    if(idle&&Date.now()-started>settle)break;
  }
}
const setLook=(page,look)=>page.evaluate(async look=>{
  const g=aerodtDiagnostics.globe;g.setSceneLook(look,'high');
  await new Promise(resolve=>setTimeout(resolve,2400));
  const s=g.viewer.scene,a=g.sceneAtmosphere;
  return {active:a.active,stage:a.stage?.enabled??false,lighting:s.globe.enableLighting,fogDrawn:s.fog.visualDensityScalar,
    ownLight:s.light===a.light,terrainTiles:s.globe._surface?._tilesToRender?.length??null,frustums:s._view?.frustumCommandsList?.length??null};
},look);
// What a still view costs: the gap between frames, and the part of it spent on the main thread.
const frames=page=>page.evaluate(async()=>{
  const s=aerodtDiagnostics.globe.viewer.scene,gaps=[],work=[];let last=performance.now(),began=0;
  await new Promise(resolve=>{
    const before=s.preUpdate.addEventListener(()=>{began=performance.now();});
    const after=s.postRender.addEventListener(()=>{const now=performance.now();gaps.push(now-last);work.push(now-began);last=now;
      if(gaps.length>=90){after();before();resolve();}});
    setTimeout(()=>{after();before();resolve();},6000);});
  gaps.shift();work.shift();gaps.sort((a,b)=>a-b);work.sort((a,b)=>a-b);
  const at=(list,q)=>list.length?Number(list[Math.min(list.length-1,Math.floor(list.length*q))].toFixed(1)):null;
  return {frames:gaps.length,gapMs:at(gaps,.5),gapP95Ms:at(gaps,.95),mainThreadMs:at(work,.5),mainThreadP95Ms:at(work,.95)};
});
// How much of the route network is in sight from where the camera stands.
const network=page=>page.evaluate(()=>{
  const g=aerodtDiagnostics.globe,layer=g.routeLayer,strength=item=>{const t=item?.translucencyByDistance;return (t?.getValue?t.getValue():t)?.nearValue??1;};
  const names=layer.owned.filter(entity=>entity.label);
  const corridor=layer.primitive?.appearance?.material?.uniforms;
  return {height:Math.round(g.viewer.camera.positionCartographic.height),waypoints:layer.markers.size,names:names.length,
    namesDrawn:names.filter(entity=>strength(entity.label)>.02).length,
    altitudesWritten:[...layer.markers.values()].filter(marker=>marker.texts&&marker.detailed).length,
    corridorReach:corridor?Math.round(corridor.reach):null};
});

const LOOKS=[['noon_fair',{time:'noon',weather:'fair'}],['morning_clear',{time:'morning',weather:'clear'}],
  ['afternoon_fair',{time:'afternoon',weather:'fair'}],['sunset_fair',{time:'sunset',weather:'fair'}],
  ['night_fair',{time:'night',weather:'fair'}],['noon_cloudy',{time:'noon',weather:'cloudy'}],['noon_haze',{time:'noon',weather:'haze'}]];
await session('dark',async(page,shot)=>{
  report.renderer=await page.evaluate(()=>{const scene=aerodtDiagnostics.globe.viewer.scene,gl=scene.context._gl,info=gl.getExtension('WEBGL_debug_renderer_info');
    return {cesium:Cesium.VERSION,adapter:info?gl.getParameter(info.UNMASKED_RENDERER_WEBGL):'unknown',buildings:aerodtDiagnostics.globe.buildingProvider};});
  // Every look from one standing view, with the plain look first for comparison.
  await stand(page,'river');
  report.looks.classic={state:await setLook(page,{style:'classic'}),frames:await frames(page)};
  assert.equal(report.looks.classic.state.active,false,'the plain look runs no atmosphere pass');
  await shot('river-classic');
  for(const [name,choice] of LOOKS){
    const state=await setLook(page,{style:'realistic',...choice});
    assert.equal(state.active,true,name);assert.equal(state.stage,true,`${name}: the pass is drawn`);
    assert.equal(state.ownLight,true,`${name}: one light for sky, ground and cloud`);
    assert.equal(state.fogDrawn,0,`${name}: the engine's own fog is not drawn over the pass`);
    assert.equal(state.frustums,1,`${name}: the whole view is in one depth range, which the pass reads`);
    report.looks[name]={state,frames:name==='noon_fair'?await frames(page):undefined};
    await shot(`river-${name}`);
  }
  // The default look from the other standing views, and what the network keeps in sight from each.
  await setLook(page,{style:'realistic',time:'noon',weather:'fair'});
  for(const view of ['horizon','city','high']){
    await stand(page,view);await pause(1500);
    report.reach[view]=await network(page);
    await shot(`${view}-noon_fair`);
  }
  assert.ok(report.reach.horizon.namesDrawn<report.reach.high.namesDrawn,'fewer names are drawn looking along the ground than looking down');
  assert.ok(report.reach.horizon.corridorReach<report.reach.high.corridorReach,'a corridor is drawn less far from low down');
  await setLook(page,{style:'classic'});await stand(page,'horizon');await pause(1500);
  await shot('horizon-classic');
});
// The rows that choose the look, in both themes, and that pressing one changes the map.
for(const theme of ['dark','light'])await session(theme,async(page,shot)=>{
  await stand(page,'river');
  await page.locator('#settings').click();
  const panel=page.locator('.ww-settings-window, #settings-panel:not([hidden])').first();
  await panel.waitFor({timeout:20000});
  await pause(900);
  const rows=panel.locator('.scene-row');
  assert.equal(await rows.count(),3,'look, time of day and weather');
  const chosen=()=>panel.locator('.scene-choices button[aria-checked="true"]').allInnerTexts();
  const look=()=>page.evaluate(()=>{const a=aerodtDiagnostics.globe.sceneAtmosphere;return {active:a.active,...a.parameters?.look};});
  report.settings[theme]={initial:await chosen(),look:await look(),advancedOpen:await panel.locator('details.settings-advanced').evaluate(node=>node.open)};
  assert.equal(report.settings[theme].advancedOpen,false,'the detailed groups start folded');
  await shot('settings');
  await panel.getByRole('radio',{name:'해질녘'}).click();await pause(1800);
  assert.equal((await look()).time,'sunset');
  await panel.getByRole('radio',{name:'흐림'}).click();await pause(1800);
  assert.equal((await look()).weather,'cloudy');
  await shot('settings-sunset-cloudy');
  await panel.getByRole('radio',{name:'기본'}).click();await pause(1800);
  assert.equal((await look()).active,false,'the plain look turns the pass off');
  assert.equal(await panel.getByRole('radio',{name:'한낮'}).isDisabled(),true,'no time of day to choose under the plain look');
  await shot('settings-classic');
  await panel.getByRole('radio',{name:'사실적'}).click();await pause(1200);
  assert.equal((await look()).active,true);
  await panel.locator('details.settings-advanced > summary').click();await pause(600);
  await shot('settings-advanced');
  report.settings[theme].after=await chosen();
});
await browser.close();
await writeFile(path.join(options.output,'report.json'),JSON.stringify(report,null,1));
console.log(JSON.stringify({adapter:report.renderer?.adapter,buildings:report.renderer?.buildings,shots:report.shots.length,blockedWrites:report.blockedWrites,
  pageErrors:report.pageErrors.length,consoleErrors:report.consoleErrors.length,classic:report.looks.classic.frames,noonFair:report.looks.noon_fair.frames,reach:report.reach},null,1));
if(report.pageErrors.length||report.consoleErrors.length){console.log(JSON.stringify({pageErrors:report.pageErrors,consoleErrors:report.consoleErrors},null,1));process.exitCode=1;}
