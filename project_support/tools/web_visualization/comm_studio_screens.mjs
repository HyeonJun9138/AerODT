// Exercise both application entry points. No study is saved to the operator's workspace.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const [url,output]=process.argv.slice(2);
if(!url || !output) throw Error('Usage: node comm_studio_screens.mjs <dashboard-url> <run-dir>');
const {chromium}=await import(pathToFileURL(path.resolve(path.dirname(process.execPath),'../node_modules/playwright/index.mjs')).href);
const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-first-run']});
const report={direct:{},conditions:[],shell:{},errors:[]};
const arrival='#/uam/design_analysis/infrastructure';
function analysis(page) {
  const pending=page.waitForResponse(r=>r.url().endsWith('/comm-studio/analyze') && r.request().method()==='POST',{timeout:90000});
  // A navigation error may close the page before its pending response can be awaited.
  pending.catch(()=>{});
  return pending;
}
const shot=(page,file)=>page.screenshot({path:path.join(output,file+'.png')});
async function checkBasemapMargins(page) {
  const res=await page.request.get(new URL('/api/v1/comm-studio/globe',url).href);
  if(!(await res.json()).vworld_buildings) {
    await page.waitForFunction(()=>document.querySelector('.cs-credit')?.textContent.includes('SGIS'));
    return false;
  }
  await page.waitForFunction(()=>{
    const map=document.querySelector('.cs-map');
    if(!map||!map.width||!map.height)return false;
    const ctx=map.getContext('2d');
    return [[.12,.16],[.88,.16],[.12,.83],[.88,.83]].every(([x,y])=>
      ctx.getImageData(Math.floor(map.width*x),Math.floor(map.height*y),1,1).data[3]>=160);
  },null,{timeout:30000});
  return true;
}
async function result(response) {
  const res=await response;
  assert.ok(res.ok(),await res.text().then(text=>text.slice(0,120)));
  const data=await res.json();
  assert.equal(data.summary.total,data.summary.known+data.summary.unknown);
  return data;
}
async function checkDirect() {
  const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
  await context.addInitScript(()=>localStorage.setItem('aerodt.theme.v1','light'));
  const page=await context.newPage();
  page.on('pageerror',e=>report.errors.push(e.message));
  const map=page.locator('.cs-map');
  const run=page.getByRole('button',{name:'전파 분석',exact:true});
  const scale=async()=>Number(await map.getAttribute('data-map-scale'));
  const opacity=()=>map.evaluate(el=>el.getContext('2d').getImageData(el.width*.09,el.height*.17,1,1).data[3]);
  async function analyzeScreen() {
    const pending=analysis(page);
    const request=page.waitForRequest(r=>r.url().endsWith('/view/prepare')&&r.method()==='POST',{timeout:15000});
    request.catch(()=>{});
    await run.click();
    const bounds=(await request).postDataJSON().bounds;
    const data=await result(pending);
    assert.deepEqual(data.bounds,bounds);
    assert.equal(data.summary.total,data.rows*data.cols);
    await page.waitForFunction(()=>document.querySelector('.cs-bar .adt-btn--primary')?.disabled===false);
    return data;
  }
  try{
    await page.goto(url+arrival,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>document.querySelector('.cs-bar .adt-btn--primary')?.disabled===false);
    assert.equal(await page.getByLabel('분석 지역',{exact:true}).count(),0);
    assert.equal(await page.getByRole('button',{name:'전국에서 지역 선택'}).count(),0);
    const local=await scale(),basemap=await checkBasemapMargins(page);
    await shot(page,'01-yeouido');
    await page.getByRole('button',{name:'분석 화면',exact:true}).click();
    assert.equal(await map.getAttribute('data-view'),'analysis');
    await checkBasemapMargins(page);
    assert.ok(Math.abs(await scale()/local-1)<.06);
    await shot(page,'11-analysis-map');
    await page.getByRole('button',{name:'전국',exact:true}).click();
    const national=await scale();
    assert.ok(national<local/30);
    await page.waitForFunction(()=>document.querySelector('.cs-credit')?.textContent.includes('SGIS'));
    await run.click();
    await page.getByRole('status').filter({hasText:'지도를 확대하세요'}).waitFor();
    assert.equal(await map.getAttribute('data-view'),'analysis');
    await shot(page,'06-national-analysis');
    await page.getByRole('button',{name:'지도 중심 복원'}).click();
    const before=await scale();
    const seoul=await analyzeScreen();
    assert.ok(seoul.summary.known>0);
    assert.ok(Math.abs(await scale()/before-1)<.03);
    assert.ok(await opacity()>0);
    await shot(page,'07-yeouido-view-result');
    report.direct={bounds:seoul.bounds,summary:seoul.summary,initialProbe:seoul.probe?.site_id};
    report.map={local,national,basemap,sameCamera:true};
    await page.getByRole('button',{name:'결과',exact:true}).click();
    await page.getByRole('complementary',{name:'분석 결과'}).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('complementary',{name:'분석 결과'}).isVisible(),false);

    await page.getByRole('button',{name:'3D 지형·건물',exact:true}).click();
    const globe=page.locator('.cs-globe');
    await globe.waitFor();
    await page.waitForFunction(()=>['ready','error'].includes(document.querySelector('.cs-globe')?.dataset.state),null,{timeout:65000});
    assert.equal(await globe.getAttribute('data-state'),'ready',await globe.innerText());
    assert.ok(Number(await globe.getAttribute('data-triangles'))>0);
    await shot(page,'04-3d-terrain-buildings');
    report.globe={triangles:Number(await globe.getAttribute('data-triangles')),outlines:Number(await globe.getAttribute('data-outlines')),
      engine:await page.evaluate(()=>window.Cesium.VERSION)};
    await globe.getByRole('button',{name:'닫기',exact:true}).click();

    // The next prediction starts on a distant map position using ordinary pointer zoom.
    await page.getByRole('button',{name:'전국',exact:true}).click();
    const box=await map.boundingBox(),zoom0=await scale(),midLon=(124+132.1)/2,midLat=(32.7+38.7)/2;
    const station=[129.309,35.5625],referenceLat=(37.514+37.5375)/2;
    const pointer=[box.x+box.width/2+(station[0]-midLon)*111320*Math.cos(referenceLat*Math.PI/180)*zoom0,
      box.y+box.height/2-(station[1]-midLat)*111320*zoom0];
    await page.mouse.move(...pointer);
    for(let i=0;i<10&&box.width/(await scale())>2600;i++){
      const prior=await scale();await page.mouse.wheel(0,-380);
      await page.waitForFunction(value=>Number(document.querySelector('.cs-map').dataset.mapScale)>value,prior);
    }
    await page.locator('.cs-map-tools').getByRole('button',{name:'지상국 배치',exact:true}).click();
    await page.mouse.click(...pointer);
    const ulsan=await analyzeScreen();
    assert.ok(ulsan.bounds[0]>129.28&&ulsan.bounds[2]<129.35&&ulsan.bounds[1]>35.53&&ulsan.bounds[3]<35.60);
    assert.ok(ulsan.summary.known>0);
    await shot(page,'09-ulsan-view-result');
    report.second={bounds:ulsan.bounds,summary:ulsan.summary};
  } catch(e){await shot(page,'failed-direct');throw e;} finally{await context.close();}
}
async function checkMenu() {
  const context=await browser.newContext({viewport:{width:1280,height:720},reducedMotion:'reduce',serviceWorkers:'block'});
  await context.route('**/*',r=>{
    const req=r.request(),pathname=new URL(req.url()).pathname;
    if(['GET','HEAD','OPTIONS'].includes(req.method())||pathname==='/api/v1/comm-studio/analyze')return r.continue();
    return r.fulfill({status:204,body:''});
  });
  const page=await context.newPage();
  page.on('pageerror',e=>report.errors.push(e.message));
  try {
    await page.goto(url+'#/uam/design_analysis',{waitUntil:'domcontentloaded'});
    const card=page.locator('.home-card--mode[data-mode="infrastructure"]');
    await card.waitFor({timeout:240000});
    assert.match(await card.innerText(),/CommSim/);
    await card.click();await page.getByRole('button',{name:'분석 화면',exact:true}).waitFor();
    assert.equal(await page.locator('[data-studio-title]').innerText(),'CommSim');
    await page.locator('[data-studio-back]').click();await card.waitFor();
    report.shell={returnedTo:await page.evaluate(()=>location.hash),mode:await card.innerText()};
    assert.deepEqual(report.errors,[]);
  } catch(e){await shot(page,'failed-menu');throw e;} finally{await context.close();}
}
async function checkMobile() {
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:'reduce'});
  const page=await context.newPage();
  page.on('pageerror',e=>report.errors.push(e.message));
  try {
    await page.goto(url+arrival);
    await page.waitForFunction(()=>document.querySelector('.cs-bar .adt-btn--primary')?.disabled===false);
    const openingBasemap=await checkBasemapMargins(page);
    await shot(page,'12-yeouido-mobile');
    const canvas=page.locator('.cs-map');
    const view=await canvas.boundingBox(),cx=Math.round(view.x+view.width/2),cy=Math.round(view.y+view.height/2);
    const scale=async()=>Number(await canvas.getAttribute('data-map-scale'));
    const initial=await scale(),cdp=await context.newCDPSession(page);
    const pinch=async(type,gap)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:gap===0?[]:[{x:cx-gap,y:cy,id:1},{x:cx+gap,y:cy,id:2}]});
    await pinch('touchStart',75);
    for(const gap of [67,55,43,31])await pinch('touchMove',gap);
    await pinch('touchEnd',0);
    assert.ok(await scale()<initial*.65);
    await page.getByRole('button',{name:'전국',exact:true}).click();
    assert.ok(await canvas.evaluate(el=>document.documentElement.scrollWidth<=innerWidth+1));
    await shot(page,'10-national-mobile');
    await page.getByRole('button',{name:'분석 화면',exact:true}).click();
    const analysisBox=await canvas.boundingBox();
    assert.ok(analysisBox.width>=350&&analysisBox.height>420);
    assert.equal(await page.getByRole('complementary',{name:'분석 설정'}).isVisible(),false);
    await checkBasemapMargins(page);
    await shot(page,'14-analysis-mobile');
    report.mobile={pinch:true,overflow:false,openingBasemap,analysisSize:[analysisBox.width,analysisBox.height]};
    assert.deepEqual(report.errors,[]);
  } finally {await context.close();}
}
try {await checkDirect();await checkMobile();await checkMenu();}
finally{await writeFile(path.join(output,'comm_browser.json'),JSON.stringify(report,null,2));await browser.close();}
