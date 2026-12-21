// node drone_vdt_check.mjs <dashboard URL> <output directory> [1280|1920] [python|kfds] [handling|configuration|files]
import assert from 'node:assert/strict';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const [base, directory, widthArg='1280', engine='python', maneuver] = process.argv.slice(2);
const width = Number(widthArg);
assert(base && directory && [1280,1920].includes(width) && ['python','kfds'].includes(engine));
const root = fileURLToPath(new URL('../../../', import.meta.url));
const {chromium} = createRequire(import.meta.url)(join(root,'project_support/environment/visual_assets/node_modules/playwright'));
const browser = await chromium.launch({channel:process.env.AERODT_BROWSER_CHANNEL || 'msedge', headless:true,
  args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const out=resolve(directory), model=width===1280?'kp2c_v21':'kp2a_v04';
const tag=width+'-'+engine;
await mkdir(out,{recursive:true});
const ctx=await browser.newContext({viewport:{width,height:width===1280?720:1080},serviceWorkers:'block'});
const errors=[];
ctx.on('page',p=>p.on('pageerror',err=>errors.push(err.stack)));
const page=await ctx.newPage();
page.on('console',message=>{
  if(message.type()==='error' && /shader|rendering has stopped|failed to load model/i.test(message.text())){
    errors.push(message.text());
  }
});
page.setDefaultTimeout(90000);
let state, metadata, run, pulse;
const flightRequests=new Set();
function observeSocket(method,{requestId,url,timestamp,response}){
  if(method==='Network.webSocketCreated' && url.endsWith('/api/v1/uam/vehicle-twin/vdt/flight')) flightRequests.add(requestId);
  if(!flightRequests.has(requestId)||response?.opcode!==1)return;
  const packet=JSON.parse(response.payloadData);
  if(method==='Network.webSocketFrameSent' && pulse && packet.type==='input'){
    if(packet.input.climb===1){pulse.start??=state;pulse.sent.push(timestamp);}
    else if(pulse.start)pulse.neutral.push(timestamp);
  }
  if(method==='Network.webSocketFrameReceived'){
    if(packet.state){
      state=packet.state;
      if(pulse?.start){
        pulse.peak=Math.max(pulse.peak,state.pitch_deg);pulse.maxClimb=Math.max(pulse.maxClimb,state.climb_mps);
        if(state.time_s-pulse.start.time_s>1){pulse.samples++;if(state.vdt.control.climb_ref_mps>.4)pulse.demanded++;}
      }
    }
    if(packet.instruments){metadata=packet.instruments;run=packet.run_id;}
  }
}
const cdp=await ctx.newCDPSession(page);
const networkEvents=['Network.webSocketCreated','Network.webSocketFrameSent','Network.webSocketFrameReceived'];
for(const method of networkEvents)cdp.on(method,params=>observeSocket(method,params));
await cdp.send('Network.enable');
// The pilot socket runs on a worker. Observe its actual wire frames and Chrome monotonic
// timestamps independently of the main renderer, including periods blocked on WebGL.
cdp.on('Target.attachedToTarget',async({sessionId,targetInfo})=>{
  const send=(id,method)=>cdp.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id,method})});
  try {
    if(targetInfo.type==='worker')await send(1,'Network.enable');
    await send(2,'Runtime.runIfWaitingForDebugger');
  } catch { /* A short-lived Cesium worker can already have exited. */ }
});
cdp.on('Target.receivedMessageFromTarget',({message})=>{
  const event=JSON.parse(message);
  if(networkEvents.includes(event.method))observeSocket(event.method,event.params);
});
await cdp.send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:false});
async function until(predicate, description, timeout=60000) {
  const deadline=Date.now()+timeout;
  while(!predicate() && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,100));
  assert(predicate(),description+' '+JSON.stringify(state && {t:state.time_s,phase:state.phase,regime:state.flight_regime,
    pitch:state.pitch_deg,tilt:state.vdt.tilt_from_vertical_deg,reason:state.vdt.control.tilt_limit}));
}
const shot=(p,label)=>p.screenshot({path:join(out,label+'-'+tag+'.png')});
async function verifyModelFiles(){
  await page.goto(new URL('/#/drone/flight_sim/vdt',base).href,{waitUntil:'domcontentloaded'});
  const desk=page.locator('.vdt-model'), input=name=>desk.locator('input[type=file][aria-label="'+name+'"]');
  await desk.getByRole('heading',{name:'비행 모델 구성'}).waitFor();
  assert(page.url().endsWith('#/uam/flight_test_twin/vdt'));
  assert.equal(await desk.getByLabel('불러올 구성').inputValue(),'default');
  const xml=join(root,'digital_twin/model_library/packages/vehicles/air/vdt_kp2/1.0.0/aircraft/kp2c_v21/kp2c_v21.xml');
  await input('AeroDB 가져오기').setInputFiles(xml);
  await desk.locator('.vdt-source').filter({hasText:'kp2c_v21.xml'}).waitFor();
  const download=page.waitForEvent('download');
  await desk.getByRole('button',{name:'AeroDB 내보내기'}).click();
  const aeroPath=join(out,'exported-aerodb.json');
  await (await download).saveAs(aeroPath);
  const db=JSON.parse(await readFile(aeroPath,'utf8'));
  assert.equal(Object.keys(db.coefficients).length,30);assert.equal(db.coefficients.CL.rows.length,44);
  db.name='다른 격자';db.coefficients.CL={rows:[-10,0,15],columns:[-5,5],values:[[.1,.2],[.3,.4],[.5,.6]]};
  const upload=(name,body)=>({name,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(body))});
  await input('AeroDB 가져오기').setInputFiles(upload('custom.json',db));
  await desk.locator('.vdt-source').filter({hasText:'다른 격자'}).waitFor();
  assert.equal(await desk.locator('[data-field=coefficient]').inputValue(),'0.3');
  await desk.getByRole('button',{name:'배터리',exact:true}).click();
  const packDownload=page.waitForEvent('download');await desk.getByRole('button',{name:'구성품 DB 내보내기'}).click();
  const packPath=join(out,'exported-battery.json');await (await packDownload).saveAs(packPath);
  const pack=JSON.parse(await readFile(packPath,'utf8'));pack.values.soc=.82;
  await input('구성품 DB 가져오기').setInputFiles(upload('battery.json',pack));
  await page.waitForFunction(()=>document.querySelector('[data-field=soc]')?.value==='82');
  await input('구성품 DB 가져오기').setInputFiles(upload('wrong.json',{...pack,model:'kp2c_v21'}));
  await desk.getByRole('status').filter({hasText:'선택한 기체'}).waitFor();
  assert.equal(await desk.locator('[data-field=soc]').inputValue(),'82');
  await desk.getByRole('button',{name:'이름으로 저장'}).click();
  await desk.getByLabel('구성 이름').fill('배터리 / 공력');
  await desk.getByRole('button',{name:'저장',exact:true}).click();
  await desk.getByRole('status').filter({hasText:'저장됨'}).waitFor();
  await page.reload({waitUntil:'domcontentloaded'});
  await desk.getByLabel('불러올 구성').selectOption('saved/배터리 / 공력');
  await desk.locator('.vdt-source').filter({hasText:'다른 격자'}).waitFor();
  await desk.getByRole('button',{name:'배터리',exact:true}).click();
  assert.equal(await desk.locator('[data-field=soc]').inputValue(),'82');
  await desk.getByRole('button',{name:'저장본 삭제'}).click();
  await desk.getByRole('dialog').getByRole('button',{name:'저장본 삭제'}).click();
  assert.equal(await desk.getByLabel('불러올 구성').locator('option[value^="saved/"]').count(),0);
  await desk.getByRole('button',{name:'동역학·센서'}).click();
  await desk.getByText('6자유도 강체 적분').waitFor();
  await shot(page,'dynamics');
  await desk.getByRole('button',{name:'공력 AeroDB',exact:true}).click();
  await desk.getByLabel('불러올 구성').selectOption('default');
  await desk.locator('.vdt-source').filter({hasText:'kp2a_v04.xml'}).waitFor();
  for(const [w,h] of [[1024,768],[1280,720],[1440,900],[1920,1080],[2560,1440]]){
    await page.setViewportSize({width:w,height:h});
    assert(await desk.evaluate(node=>node.scrollWidth<=node.clientWidth+1),'horizontal overflow at '+w);
  }
  await page.setViewportSize({width:1440,height:900});
  for(const theme of ['light','dark']){
    if(await page.locator('html').getAttribute('data-theme')!==theme){
      await page.locator('#app-sidebar').getByRole('button',{name:theme==='dark'?'어두운 화면으로':'밝은 화면으로',exact:true}).click();
    }
    await shot(page,'model-'+theme);
  }
  await page.goto('about:blank');
  await page.goto(new URL('/#/uam',base).href,{waitUntil:'domcontentloaded'});
  await page.locator('#home [data-solution="flight_test_twin"]').click();
  await desk.getByRole('heading',{name:'비행 모델 구성'}).waitFor();
  assert.equal(await desk.getByLabel('불러올 구성').inputValue(),'default');
  assert.equal(flightRequests.size,0);assert.deepEqual(errors,[]);
  console.log('VehicleTwin legacy link, XML and JSON imports, component exchange, themes and five viewport widths passed');
}
async function handlingCheck(lab) {
  const mode=id=>page.locator('.drs-flight [data-flight-mode="'+id+'"]');
  const measurements={};
  // Sample the pose Cesium actually applies to the onboard view. Keep all normal rendering.
  await page.evaluate(()=>{
    const camera=window.Cesium.Camera.prototype,setView=camera.setView;
    window.vdtCameraPitch=[];
    camera.setView=function(...args){
      const result=setView.apply(this,args);
      if(this._scene?.canvas.closest('.drs-camera'))window.vdtCameraPitch.push(window.Cesium.Math.toDegrees(this.pitch));
      return result;
    };
  });
  await lab.getByRole('button',{name:'제어기와 시험',exact:true}).click();
  await lab.getByLabel('그래프 신호').selectOption('pitch_deg');
  await lab.getByRole('button',{name:'기본값 적용',exact:true}).click();
  await lab.getByRole('button',{name:'전방 90°',exact:true}).click();
  await until(()=>state.vdt.control.manual_tilt_deg===90,'full forward tilt request');
  assert(state.vdt.control.tilt_ref_deg<90,'low speed request initially limited');
  await shot(lab,'tilt-protection');
  await until(()=>state.flight_regime==='cruise' && Math.min(...state.vdt.tilt_from_vertical_deg)>88,
    'both hinges at full forward tilt',180000);
  await page.bringToFront();
  for(const id of ['cinema','normal','sport']){
    await mode(id).click();
    await until(()=>state.mode===id,'selected handling mode '+id);
    assert.match(await mode(id).getAttribute('title'),/순항 상승/);
    await page.evaluate(()=>{window.vdtCameraPitch.length=0;});
    pulse={start:null,peak:-Infinity,maxClimb:-Infinity,sent:[],neutral:[],samples:0,demanded:0};
    await page.keyboard.down('KeyR');
    try {
      await until(()=>pulse.start && state.time_s-pulse.start.time_s>=6,'six second R input');
    } finally {await page.keyboard.up('KeyR');}
    const {start:before,peak,maxClimb,sent,neutral,demanded,samples}=pulse;
    pulse=null;
    const gaps=sent.slice(1).map((t,i)=>Math.round((t-sent[i])*1000)).sort((a,b)=>a-b);
    const cameraPeak=await page.evaluate(()=>Math.max(...window.vdtCameraPitch));
    console.log(id,'pitch from',before.pitch_deg,'to',peak,'max climb',maxClimb,'longest heartbeat gap (ms)',gaps.at(-1),'climb fraction',demanded/samples);
    if(id==='sport')await shot(page,'sport-pitch');
    await until(()=>Math.abs(state.climb_mps)<1 && Math.abs(state.vdt.control.climb_ref_mps)<.6,'level flight after release');
    measurements[id]={initial_pitch_deg:before.pitch_deg,peak_pitch_deg:peak,peak_climb_mps:maxClimb,
      recovery_pitch_deg:state.pitch_deg,recovery_climb_mps:state.climb_mps,heartbeat_count:sent.length,
      heartbeat_p95_ms:gaps[Math.floor(.95*(gaps.length-1))],heartbeat_max_ms:gaps.at(-1),
      neutral_during_hold:neutral.filter(t=>t<sent.at(-1)).length,
      gaps_over_watchdog:sent.slice(1).flatMap((t,i)=>t-sent[i]>.36?[Math.round(1000*(t-sent[i]))]:[]),
      gimbal_deg:before.gimbal_deg,camera_peak_pitch_deg:cameraPeak,
      active_climb_fraction:samples?demanded/samples:null};
    await writeFile(join(out,'handling-'+tag+'.json'),JSON.stringify({model,engine,run,errors,handling:measurements},null,2));
    assert(peak>before.pitch_deg+1,id+' pitch up');
    assert(maxClimb>.5,id+' climb response');
    assert(measurements[id].heartbeat_p95_ms<360,id+' heartbeat within watchdog for 95% of samples');
    assert(demanded/samples>.9,id+' continuous climb demand');
    assert(cameraPeak>before.gimbal_deg+before.pitch_deg+.8,id+' onboard horizon follows the pitch-up');
  }
  await lab.bringToFront();
  await lab.getByRole('button',{name:'수직 0°',exact:true}).click();
  await until(()=>state.flight_regime==='hover' && Math.max(...state.vdt.tilt_from_vertical_deg)<2,
    'full vertical tilt recovery',180000);
  assert(!state.grounded,'completed both endpoints airborne');
  measurements.vertical_hinge_deg=state.vdt.tilt_from_vertical_deg;
  return measurements;
}
async function verifyFlight(){
  await page.goto(new URL('/#/uam/flight_test_twin',base).href,{waitUntil:'domcontentloaded'});
  const setup=page.locator('.vdt-model');
  await setup.getByRole('heading',{name:'비행 모델 구성'}).waitFor();
  assert.equal(await setup.getByLabel('기체',{exact:true}).inputValue(),'kp2a_v04');
  assert.equal(flightRequests.size,0);
  await shot(page,'model-library');
  await setup.getByLabel('기체',{exact:true}).selectOption(model);
  if(maneuver==='configuration'){
    const other=model==='kp2a_v04'?'kp2c_v21':'kp2a_v04';
    await setup.getByLabel('장착 자료').selectOption(other);
    await setup.locator('.vdt-source').filter({hasText:other+'.xml'}).waitFor();
    const coefficient=setup.locator('[data-field=coefficient]');
    const edited=Number(await coefficient.inputValue())+.001;
    await coefficient.fill(String(edited));await coefficient.press('Tab');
    await setup.getByRole('button',{name:'배터리',exact:true}).click();
    await setup.locator('[data-field=soc]').fill('85');await setup.locator('[data-field=soc]').press('Tab');
    await setup.getByRole('button',{name:'이름으로 저장'}).click();
    await setup.getByLabel('구성 이름').fill('계측 확인');
    await setup.getByRole('button',{name:'저장',exact:true}).click();
    await setup.getByRole('status').filter({hasText:'저장됨'}).waitFor();
    await page.reload({waitUntil:'domcontentloaded'});
    await setup.getByLabel('기체',{exact:true}).selectOption(model);
    await setup.getByLabel('불러올 구성').selectOption('saved/계측 확인');
    await setup.getByRole('status').filter({hasText:'불러옴'}).waitFor();
    assert.equal(Number(await setup.locator('[data-field=coefficient]').inputValue()),edited);
    await shot(page,'edited-aero');
  }
  await setup.getByRole('button',{name:'비행실 입장'}).click();
  await page.locator('#drone-start').waitFor({state:'visible'});
  await page.locator('#operations-loading[open]').waitFor({state:'hidden'});
  assert.equal(await page.locator('.drs-model').count(),1);
  assert.equal(await page.locator('.drs-model').getAttribute('data-model'),model);
  await page.getByLabel('동역학 실행기').selectOption(engine);
  assert.equal(await page.locator('.cesium-widget canvas').count()>=1,true);
  const themes=maneuver==='handling'?[]:['light','dark'];
  for(const theme of themes){
    if(await page.locator('html').getAttribute('data-theme')!==theme){
      await page.locator('#app-sidebar').getByRole('button',{name:theme==='dark'?'어두운 화면으로':'밝은 화면으로',exact:true}).click();
    }
    await shot(page,'setup-'+theme);
    console.log(model,theme,'setup');
  }
  await page.locator('#drone-start').click();
  await page.locator('[data-family=vdt][data-flight=active]').waitFor();
  if(maneuver==='configuration'){
    assert.equal(metadata.setup.model,model);
    assert.equal(metadata.setup.field_edits,1);assert.equal(metadata.setup.cell_edits,1);
    assert.notEqual(metadata.setup.aero_source,model);
    assert(Math.abs(state.vdt.battery.soc_pct-85)<.1);
  }
  await page.locator('#drone-takeoff').click();
  const popup=page.waitForEvent('popup');
  await page.locator('#vdt-instruments').click();
  const lab=await popup;
  await lab.getByRole('button',{name:'전기추진',exact:true}).click();
  await until(()=>state?.phase==='flying','automatic takeoff handover');
  assert.equal(state.vdt.powertrain,engine);
  assert.equal(state.vdt.model,model);
  assert(state.vdt.drives.every(d=>d.rpm>80) && state.altitude_m>10);
  if(maneuver==='configuration'){
    await page.locator('#drone-pause').click();await until(()=>state.paused,'pause');
    await shot(page,'configured-flight');
    await writeFile(join(out,'configured-'+tag+'.json'),JSON.stringify({run,setup:metadata.setup,model,engine,
      soc_pct:state.vdt.battery.soc_pct,altitude_m:state.altitude_m,phase:state.phase,errors},null,2));
    assert.deepEqual(errors,[]);return lab;
  }
  if(maneuver==='handling') {
    const handling=await handlingCheck(lab);
    await page.locator('#drone-pause').click();
    await until(()=>state.paused,'pause');
    assert.deepEqual(errors,[]);
    await writeFile(join(out,'handling-'+tag+'.json'),JSON.stringify({model,engine,run,errors,handling},null,2));
    console.log(tag, model,'handling passed',run,handling);
    return lab;
  }
  await shot(lab,'power');
  await lab.getByRole('button',{name:'제어기와 시험',exact:true}).click();
  await lab.locator('input[name=damping]').fill('1.02');
  await lab.getByRole('button',{name:'이득 적용',exact:true}).click();
  await until(()=>state.vdt.control.gains.damping===1.02,'live damping');
  const tilt=lab.getByLabel(/전방 틸트/);
  await tilt.fill('12');
  await lab.getByRole('button',{name:'틸트 적용',exact:true}).click();
  await until(()=>state.vdt.tilt_from_vertical_deg[0]>10,'actual nacelle feedback');
  await shot(lab,'control');
  await lab.getByRole('button',{name:'자동 틸트',exact:true}).click();
  const designDownload=lab.waitForEvent('download');
  await lab.getByRole('button',{name:'설계 저장',exact:true}).click();
  const designPath=join(out,'design-'+tag+'.json');
  await (await designDownload).saveAs(designPath);
  assert.equal(JSON.parse(await readFile(designPath,'utf8')).gains.damping,1.02);
  await lab.locator('input[type=file]').setInputFiles(designPath);
  await lab.getByRole('button',{name:'신호 탐색',exact:true}).click();
  await lab.getByRole('searchbox').fill('aero/alpha-deg');
  await lab.locator('select[size]').selectOption('aero/alpha-deg');
  await lab.getByRole('button',{name:'신호 추가',exact:true}).click();
  await until(()=>Number.isFinite(state.vdt.raw['aero/alpha-deg']),'raw property');
  const download=lab.waitForEvent('download');
  await lab.getByRole('button',{name:'CSV ↓'}).click();
  const csv=join(out,'trace-'+tag+'.csv');
  await (await download).saveAs(csv);
  assert.match(await readFile(csv,'utf8'),/^time_s,climb_mps,climb_ref_mps\r?\n/);
  const viewport=await lab.evaluate(()=>({width:innerWidth,content:document.documentElement.scrollWidth}));
  assert(viewport.content<=viewport.width);
  await page.bringToFront();
  await page.keyboard.down('KeyW');await page.waitForTimeout(1100);await page.keyboard.up('KeyW');
  await until(()=>Math.hypot(state.north_mps,state.east_mps)>.3,'manual forward motion');
  await page.locator('#drone-pause').click();
  await until(()=>state.paused,'pause');
  await shot(page,'flight');
  await writeFile(join(out,'browser-'+tag+'.json'),JSON.stringify({model,engine,run,viewport,errors,
    properties:metadata.properties.length,height_m:state.altitude_m,time_s:state.time_s,
    velocity_mps:[state.north_mps,state.east_mps],damping:state.vdt.control.gains.damping,
    raw:state.vdt.raw,paused:state.paused},null,2));
  assert.deepEqual(errors,[]);
  console.log(tag, model, 'passed',run);
  return lab;
}
try {
  if(maneuver==='files') await verifyModelFiles();
  else {
    const lab=await verifyFlight();
    await lab.close();
    await page.locator('#drone-end').click();
    await page.locator('#drone-start').waitFor({state:'visible'});
    await page.getByRole('button',{name:'모델 구성으로',exact:true}).click();
    await page.locator('.vdt-model').getByRole('heading',{name:'비행 모델 구성'}).waitFor();
  }
} catch (err) {
  await shot(page,'error');
  console.error(page.url(), (await page.locator('body').innerText()).slice(-1500),errors);throw err;
} finally {await browser.close();}
