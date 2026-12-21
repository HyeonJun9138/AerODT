// Headless Edge walk through the vertiport studio with real pointer input:
// open OpsSim, open the studio, draw (place a stand, link it, drag it, turn a
// FATO's approach), set the procedure, run the analysis and replay it. Only the
// studio's stateless requests (options, template, check, analyze, list) reach
// the server; every other write is answered locally with 204, so nothing is
// saved and no run is touched. Output: PNGs and report.json.
//
// usage: node vertiport_studio_screens.mjs --url http://127.0.0.1:18850/ --output <dir>
import {mkdir,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const options={url:'http://127.0.0.1:18850/',output:path.join(root,'data/workspace/visualization_checks/vertiport_studio'),
  browser:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',walk:'all'};
for(let i=2;i<process.argv.length;i+=2){const key=process.argv[i].replace(/^--/,'');if(!(key in options)||!process.argv[i+1])throw new Error(`Unknown or missing argument ${key}`);options[key]=process.argv[i+1];}
const {chromium}=await import(pathToFileURL(path.resolve(path.dirname(process.execPath),'../node_modules/playwright/index.mjs')).href);
await mkdir(options.output,{recursive:true});
const report={createdAt:new Date().toISOString(),scope:'LOCAL headless Edge walk through the vertiport studio; nothing saved',url:options.url,
  blockedWrites:0,studioRequests:0,pageErrors:[],consoleErrors:[],shots:[],checks:{}};
const clean=value=>String(value).replace(/https?:\/\/[^\s"'<>]+/g,m=>{try{const u=new URL(m);return u.origin+u.pathname;}catch{return '[url]';}}).slice(0,300);
const ALLOWED=/\/api\/v1\/vertiport-studio\/(template|check|analyze)$/;
const browser=await chromium.launch({executablePath:options.browser,headless:true,args:['--no-first-run','--no-default-browser-check','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const pause=ms=>new Promise(r=>setTimeout(r,ms));

async function session(theme,viewport,steps){
  const context=await browser.newContext({viewport,deviceScaleFactor:1,reducedMotion:'reduce',serviceWorkers:'block'});
  await context.addInitScript(value=>{try{localStorage.setItem('aerodt.theme.v1',value);}catch{}},theme);
  await context.route('**/*',async route=>{
    const request=route.request();
    if(['GET','HEAD','OPTIONS'].includes(request.method())){await route.continue();return;}
    if(request.method()==='POST'&&ALLOWED.test(new URL(request.url()).pathname)){report.studioRequests++;await route.continue();return;}
    report.blockedWrites++;await route.fulfill({status:204,body:''});});
  const page=await context.newPage();
  page.on('pageerror',error=>{if(report.pageErrors.length<30)report.pageErrors.push(`${theme}: ${clean(error.message)}`);});
  page.on('console',message=>{if(message.type()==='error'&&report.consoleErrors.length<40)report.consoleErrors.push(`${theme}: ${clean(message.text())}`);});
  const shot=async name=>{const file=`${name}-${theme}-${viewport.width}.png`;await page.screenshot({path:path.join(options.output,file)});report.shots.push(file);};
  try{await steps(page,shot);}catch(error){
    await shot('failed');
    console.error(JSON.stringify({errors:report.pageErrors,console:report.consoleErrors,url:page.url(),body:(await page.locator('body').innerText()).slice(-1600)}));
    throw error;
  }finally{await context.close();}
}

// Screen position of a world point on the drawing board, from the SVG's own viewBox.
const at=(page,x,y)=>page.evaluate(([wx,wy])=>{
  const svg=document.querySelector('.vs-plan'),box=svg.getBoundingClientRect(),[vx,vy,vw,vh]=svg.getAttribute('viewBox').split(' ').map(Number);
  return [box.left+(wx-vx)/vw*box.width,box.top+(-wy-vy)/vh*box.height];
},[x,y]);
const counts=page=>page.evaluate(()=>document.querySelector('.vs-foot__counts')?.textContent??'');
const pad=(page,id)=>page.evaluate(wanted=>{
  const labels=[...document.querySelectorAll('.vs-plan .vs-label')],found=labels.find(node=>node.textContent===wanted);
  return found?[Number(found.getAttribute('x')),-(Number(found.getAttribute('y'))-1.1)]:null;
},id);

async function walk(theme,viewport,full){
  await session(theme,viewport,async(page,shot)=>{
    await page.goto(`${options.url}#/uam/design_analysis`,{waitUntil:'domcontentloaded',timeout:60000});
    await page.waitForSelector('.home-card--mode',{timeout:300000});await pause(900);
    report.checks[`${theme}:modes`]=await page.$$eval('.home-card--mode',cards=>cards.map(c=>
      `${c.querySelector('.adt-card__title').textContent}${c.disabled?' (준비 중)':''}`));
    report.checks[`${theme}:heading`]=await page.$eval('.home-title',node=>node.textContent);
    await shot('01-opssim-modes');
    await page.click('.home-card--mode[data-mode="vertiport"]');
    await page.waitForSelector('.vs-plan .vs-fato',{timeout:60000});await pause(1200);
    report.checks[`${theme}:title`]=await page.$eval('[data-studio-title]',node=>node.textContent);
    report.checks[`${theme}:address`]=await page.evaluate(()=>location.hash);
    // Nothing of the globe workspace shows through or was started.
    report.checks[`${theme}:covered`]=await page.evaluate(()=>{
      const top=document.elementFromPoint(40,300);return {inShell:Boolean(top?.closest('#studio-shell')),solution:document.body.dataset.solution??null};});
    report.checks[`${theme}:start`]=await counts(page);
    await shot('02-studio-layout');
    if(!full)return;
    // Place a fifth stand to the right of the row, then link it to the nearest junction.
    const g4=await pad(page,'G4');
    await page.click('.vs-tool[aria-label="주기장"]');
    let [sx,sy]=await at(page,g4[0]+22,g4[1]);await page.mouse.click(sx,sy);await pause(300);
    report.checks.afterStand=await counts(page);
    await page.click('.vs-tool[aria-label="링크"]');
    [sx,sy]=await at(page,g4[0]+22,g4[1]);await page.mouse.click(sx,sy);await pause(150);
    [sx,sy]=await at(page,g4[0]+22,g4[1]+14);await page.mouse.click(sx,sy);await pause(150);     // empty space: makes a junction
    [sx,sy]=await at(page,g4[0],g4[1]+14.4);await page.mouse.click(sx,sy);await pause(300);       // the row's end junction
    await page.keyboard.press('Escape');await page.keyboard.press('Escape');
    report.checks.afterLinks=await counts(page);
    await shot('03-studio-drawn');
    // Drag the new stand 6 m south: one undo step brings it back.
    const before=await pad(page,'G5');
    [sx,sy]=await at(page,before[0],before[1]);
    await page.mouse.move(sx,sy);await page.mouse.down();
    const [tx,ty]=await at(page,before[0],before[1]-6);await page.mouse.move(tx,ty,{steps:6});await page.mouse.up();await pause(300);
    const moved=await pad(page,'G5');
    report.checks.dragged={from:before,to:moved};
    await page.keyboard.press('Control+z');await pause(250);
    report.checks.undone=await pad(page,'G5');
    await page.keyboard.press('Control+y');await pause(250);
    // Select the FATO and turn its approach with the handle.
    const f1=await pad(page,'F1');
    [sx,sy]=await at(page,f1[0],f1[1]+3);await page.mouse.click(sx,sy);await pause(300);
    report.checks.inspector=await page.$eval('.vs-inspector__head',node=>node.textContent);
    const handle=await page.$eval('.vs-handle.vs-approach',node=>[Number(node.getAttribute('cx')),-Number(node.getAttribute('cy'))]);
    [sx,sy]=await at(page,handle[0],handle[1]);await page.mouse.move(sx,sy);await page.mouse.down();
    const [hx,hy]=await at(page,f1[0]+30,f1[1]+30);await page.mouse.move(hx,hy,{steps:6});await page.mouse.up();await pause(900);
    report.checks.approach=await page.$eval('.vs-inspector input[aria-label="비행체가 들어오는 쪽 방위"]',node=>node.value);
    report.checks.checks=await page.$$eval('.vs-checks__item',nodes=>nodes.map(node=>node.textContent).slice(0,6));
    await shot('04-studio-fato-selected');
    // 3D: the real scene once the engine is in (the canvas drawing otherwise); orbit by dragging it.
    report.checks.scene=await page.waitForSelector('.vs-root[data-scene="real"]',{timeout:45000}).then(()=>'real',()=>'canvas');
    await pause(2500);
    const box=await page.$eval('.vs-3d-wrap',node=>{const r=node.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2];});
    await page.mouse.move(box[0],box[1]);await page.mouse.down();await page.mouse.move(box[0]+70,box[1]-25,{steps:5});await page.mouse.up();await pause(900);
    report.checks.sceneCanvas=await page.$eval('.vs-3d-wrap canvas',canvas=>[canvas.width,canvas.height]);
    await shot('05-studio-3d-orbit');
    // Duplicate the selected FATO, then drag a stand until it lines up with its neighbour.
    await page.keyboard.press('Escape');
    const g1=await pad(page,'G1'),g2=await pad(page,'G2');
    [sx,sy]=await at(page,g1[0],g1[1]);await page.mouse.click(sx,sy);await pause(200);
    await page.locator('.vs-plan').press('Control+d');await pause(400);
    report.checks.afterDuplicate=await counts(page);
    await page.keyboard.press('Control+z');await pause(300);
    [sx,sy]=await at(page,g1[0],g1[1]);await page.mouse.move(sx,sy);await page.mouse.down();
    const [lx,ly]=await at(page,g1[0]-3,g2[1]+0.6);await page.mouse.move(lx,ly,{steps:6});await pause(200);
    report.checks.guides=await page.$$eval('.vs-plan .vs-guide',nodes=>nodes.length);
    await shot('05b-studio-align-guides');
    await page.mouse.up();await pause(300);
    report.checks.alignedY=[(await pad(page,'G1'))[1],g2[1]];
    report.checks.gapLabel=await page.$$eval('.vs-plan .vs-dim-label',nodes=>nodes.map(node=>node.textContent));
    await page.keyboard.press('Control+z');await pause(300);
    // Operation settings.
    await page.click('.vs-modes button[data-mode="operate"]');await pause(500);
    report.checks.operateCards=await page.$$eval('.vs-pane[data-pane="operate"] .vs-card__title',nodes=>nodes.map(node=>node.textContent));
    const charge=page.locator('.vs-step').nth(2).locator('input[type="number"]');
    await charge.fill('300');await charge.dispatchEvent('change');await pause(200);
    await shot('06-studio-operate');
    // Run it full.
    await page.click('.vs-bar__run .adt-btn--primary');
    await page.waitForSelector('.vs-pane[data-pane="analysis"] .vs-tiles',{timeout:60000});await pause(700);
    report.checks.tiles=await page.$$eval('.vs-pane[data-pane="analysis"] .vs-tiles:not(.vs-tiles--small) .vs-tile',nodes=>nodes.map(node=>
      `${node.querySelector('.vs-tile__label').textContent}: ${node.querySelector('.vs-tile__value').textContent}`));
    report.checks.charges=await page.$$eval('.vs-table tbody tr',rows=>rows.map(row=>row.textContent));
    await shot('07-studio-analysis');
    await page.$eval('.vs-pane[data-pane="analysis"]',node=>{node.scrollTop=node.scrollHeight;});await pause(300);
    await shot('08-studio-analysis-lower');
    // Replay: move to 20 minutes and count the aircraft drawn on the board.
    await page.$eval('.vs-slider',node=>{node.value='1200';node.dispatchEvent(new Event('input',{bubbles:true}));});await pause(400);
    report.checks.replay={clock:await page.$eval('.vs-clock',node=>node.textContent),fleet:await page.$eval('.vs-fleet-count',node=>node.textContent),
      drawn:await page.$$eval('.vs-plan .vs-aircraft',nodes=>nodes.length)};
    await page.$eval('.vs-pane[data-pane="analysis"]',node=>{node.scrollTop=0;});
    await shot('09-studio-replay');
    // The same moment in the 3D scene at full size, then from above.
    await page.click('.vs-stage-switch button[data-stage="scene"]');await pause(9000);
    report.checks.sceneMain=await page.$eval('.vs-stage3d canvas',canvas=>[canvas.width,canvas.height]).catch(()=>null);
    await shot('09b-studio-replay-3d');
    if(await page.locator('.vs-3d-views:not([hidden]) button').count()){
      await page.click('.vs-3d-views button:nth-child(2)');await pause(1500);await shot('09c-studio-3d-top');
      await page.click('.vs-3d-views button:nth-child(1)');await pause(600);
    }
    await page.click('.vs-stage-switch button[data-stage="plan"]');await pause(500);
    // Going back to the layout marks the result stale after an edit.
    await page.click('.vs-modes button[data-mode="layout"]');await pause(300);
    await page.click('.vs-tool[aria-label="FATO"]');
    [sx,sy]=await at(page,f1[0]+40,f1[1]);await page.mouse.click(sx,sy);await pause(900);
    report.checks.afterSecondFato=await counts(page);
    await page.click('.vs-modes button[data-mode="analysis"]');await pause(300);
    report.checks.stale=await page.$$eval('.vs-stale',nodes=>nodes.length);
    await shot('10-studio-stale');
    // Back to the mode cards, then in again: the same unsaved drawing is still there.
    await page.click('[data-studio-back]');await page.waitForSelector('.home-card--mode',{timeout:10000});await pause(400);
    report.checks.backAddress=await page.evaluate(()=>location.hash);
    await page.click('.home-card--mode[data-mode="vertiport"]');await page.waitForSelector('.vs-plan .vs-fato',{timeout:10000});await pause(500);
    report.checks.keptAfterReturn=await counts(page);
  });
}
async function checkReplay(theme,viewport){
  await session(theme,viewport,async(page,shot)=>{
    await page.goto(options.url+'#/uam/design_analysis/vertiport',{waitUntil:'domcontentloaded'});
    await page.waitForSelector('.vs-plan .vs-fato',{timeout:120000});
    await page.click('.vs-modes [data-mode="operate"]');
    const enter=async(label,value)=>{
      const field=page.getByRole('spinbutton',{name:label,exact:true});await field.fill(String(value));await field.press('Tab');
    };
    await enter('운영 시간',6);await enter('처음 주기된 기체 수',4);await enter('출발 준비까지',120);
    await page.getByRole('button',{name:'시간당 지정',exact:true}).click();await enter('시간당 도착 수',120);
    const response=page.waitForResponse(r=>r.url().endsWith('/vertiport-studio/analyze')&&r.request().method()==='POST');
    await page.click('.vs-bar__run .adt-btn--primary');
    const result=await (await response).json(),first=result.timeline.flights.find(f=>!f.initial&&f.landing_s!=null);
    assert.equal(result.timeline.window_s,6*3600);
    const dep=result.timeline.flights.filter(f=>f.initial).sort((a,b)=>a.takeoff_s-b.takeoff_s)[0];
    assert.ok(first.landing_s>=dep.departure_fato_clear_s);
    await page.waitForSelector('.vs-replay3d .vs-3d--scene canvas');
    await verifyDeckCamera(page,theme);
    const seek=async t=>page.locator('.vs-slider').evaluate(async(slider,t)=>{
      const time=Math.floor(t),deck=window.sampledReplayDeck;
      slider.value=String(time);slider.dispatchEvent(new Event('input',{bubbles:true}));
      // Wait for Cesium to paint the requested flight positions. Consecutive
      // seeks can show the same number and types of aircraft at different places.
      await new Promise(resolve=>{
        const stop=deck.scene.postRender.addEventListener(()=>{
          if(deck.options.time!==time||deck.options.aircraft.some(craft=>!deck.slots.some(slot=>slot.craft===craft))){
            deck.scene.requestRender();return;
          }
          stop();resolve();
        });
        deck.scene.requestRender();
      });
    },t);
    const visualByAircraft=new Map();
    for(const [name,t,state] of [['queue',110,'holding'],['taxi',dep.taxi_out_s+2,'taxi_out'],
      ['takeoff',(dep.takeoff_s+dep.airborne_s)/2,'takeoff'],['landing',first.landing_s+result.operations.landing_s*.35,'landing']]){
      await seek(t);await page.waitForSelector(`.vs-aircraft[data-state="${state}"] image`);
      await page.waitForFunction(()=>Number(document.querySelector('.vs-replay3d .vs-3d--scene')?.dataset.aircraftModels)
        ===document.querySelectorAll('.vs-plan .vs-aircraft image').length,null,{timeout:60000});
      const fleet=await page.locator('.vs-plan .vs-aircraft').evaluateAll(nodes=>nodes.map(n=>[n.dataset.id,n.dataset.model]));
      const visibleTypes=[...new Set(fleet.map(([,type])=>type))].sort();
      assert.deepEqual(visibleTypes,['kp2a','nasa_lift_cruise','projectairsim_airtaxi'],'all three airframes appear in plan');
      assert.deepEqual((await page.locator('.vs-replay3d .vs-3d--scene').getAttribute('data-aircraft-types')).split(' '),visibleTypes);
      for(const [id,type] of fleet){
        if(visualByAircraft.has(id))assert.equal(type,visualByAircraft.get(id),'an aircraft keeps its assigned model');
        visualByAircraft.set(id,type);
      }
      const box=await page.locator('.vs-board').boundingBox(),scene=await page.locator('.vs-replay3d').boundingBox();
      assert.ok(scene.y>=box.y+box.height-2&&scene.height>=130);
      const waiting=result.timeline.flights.filter(f=>f.requested_s!=null&&f.requested_s<=Math.floor(t)&&(f.landing_s==null||f.landing_s>Math.floor(t))).length;
      assert.equal(await page.locator('.vs-queue-list li').count(),waiting);
      if(name==='taxi')assert.ok(await page.locator('.vs-plan [data-occupied]').count()>0);
      await pause(300);await shot(name);
      report.checks[theme+':'+name]={time:Math.floor(t),waiting,types:visibleTypes,models:await page.locator('.vs-replay3d .vs-3d--scene').getAttribute('data-aircraft-models'),
        fato:await page.locator('.vs-traffic-summary').innerText(),ground:await page.locator('.vs-ground-status').innerText()};
    }
    await page.getByRole('button',{name:'120×',exact:true}).click();
    const slider=page.locator('.vs-slider');
    assert.equal(Number(await slider.getAttribute('max')),result.timeline.window_s);
    await seek(4*3600);
    await page.click('.vs-playbar button[aria-label="재생"]');
    await page.waitForFunction(t=>Number(document.querySelector('.vs-slider')?.value)>t+5,4*3600);
    await page.click('.vs-playbar button[aria-label="멈춤"]');
    report.checks[theme+':latePlayback']=await slider.inputValue();
    await seek(result.timeline.window_s);await shot('full-period');
    await page.click('.vs-stage-switch [data-stage="scene"]');await page.waitForSelector('.vs-stage3d canvas');
    await page.click('.vs-stage-switch [data-stage="plan"]');await page.waitForSelector('.vs-replay3d canvas');
  });
}

async function verifyDeckCamera(page,theme){
  // Sample the location of a fixed point on the real scene after each camera update.
  await page.evaluate(async()=>{
    const {DeckScene3d}=await import('/static/domains/uam/vertiport_studio/deck_scene3d.js');
    const apply=DeckScene3d.prototype.applyCamera;
    DeckScene3d.prototype.applyCamera=function(){
      apply.call(this);
      if(!this.fit)return;
      window.sampledReplayDeck=this;
      const C=this.C,cam=this.scene.camera;
      const p=C.SceneTransforms.worldToWindowCoordinates(this.scene,this.world(...this.fit.centre));
      if(p)window.deckCameraSample={x:p.x,y:p.y,range:C.Cartesian3.magnitude(cam.position),heading:cam.heading,pitch:cam.pitch};
    };
    window.restoreDeckCamera=()=>{DeckScene3d.prototype.applyCamera=apply;};
  });
  const view=page.locator('.vs-replay3d canvas'),rect=await view.boundingBox();
  await page.locator('.vs-replay3d .vs-3d-views button').nth(1).click();
  await page.waitForFunction(()=>Boolean(window.deckCameraSample));
  const sample=()=>page.evaluate(()=>window.deckCameraSample);
  const before=await sample(),x=rect.x+rect.width*.42,y=rect.y+rect.height*.57;
  await page.mouse.move(x,y);await page.mouse.down({button:'right'});await page.mouse.move(x+50,y-25,{steps:6});await page.mouse.up({button:'right'});
  const pan=await sample();assert.ok(Math.abs(pan.x-before.x-50)<1.5&&Math.abs(pan.y-before.y+25)<1.5,'right drag pans horizontally and vertically');
  assert.ok(Math.abs(pan.range-before.range)<.01,'panning preserves range');
  await page.mouse.wheel(0,-120);
  await page.waitForFunction(r=>window.deckCameraSample.range<r,pan.range);
  const zoom=await sample();
  await page.mouse.down();await page.mouse.move(x+75,y-10,{steps:5});await page.mouse.up();
  const orbit=await sample();assert.ok(Math.abs(orbit.range-zoom.range)<.01&&Math.abs(orbit.heading-zoom.heading)>.05,'left drag orbits at fixed range');
  report.checks[theme+':camera']={pan:[pan.x-before.x,pan.y-before.y],wheelRangeRatio:zoom.range/pan.range};
  await page.mouse.wheel(0,120);await page.waitForFunction(r=>window.deckCameraSample.range>r,zoom.range);
  await page.locator('.vs-replay3d .vs-3d-views button').first().click();
  await page.evaluate(()=>window.restoreDeckCamera());
}
if(options.walk==='replay'){
  await checkReplay('light',{width:1440,height:900});
  await checkReplay('dark',{width:1280,height:720});
}else{
  await walk('dark',{width:1280,height:720},true);
  await walk('light',{width:1280,height:720},false);
  await walk('dark',{width:1920,height:1080},false);
}
await browser.close();
await writeFile(path.join(options.output,'report.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({shots:report.shots.length,pageErrors:report.pageErrors.length,consoleErrors:report.consoleErrors.length,
  blockedWrites:report.blockedWrites,studioRequests:report.studioRequests}));
