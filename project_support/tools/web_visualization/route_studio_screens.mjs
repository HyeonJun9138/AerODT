// Headless Edge walk through the route studio with real pointer input: open
// OpsSim's mode cards, open 운항 항로, place a vertiport, join it, turn its
// departure bearing, run the traffic, replay it, then open the stored network
// as a copy and run that. Only the studio's stateless requests (check, analyze)
// (and the vertiport studio's template and check, for the last step) reach the
// server; every other write is answered locally with 204, so nothing
// is saved and no run is touched. Output: PNGs and report.json.
//
// usage: node route_studio_screens.mjs --url http://127.0.0.1:18850/ --output <dir>
import {mkdir,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const options={url:'http://127.0.0.1:18850/',output:path.join(root,'data/workspace/visualization_checks/route_studio'),
  browser:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',walk:'all'};
for(let i=2;i<process.argv.length;i+=2){const key=process.argv[i].replace(/^--/,'');if(!(key in options)||!process.argv[i+1])throw new Error(`Unknown or missing argument ${key}`);options[key]=process.argv[i+1];}
const {chromium}=await import(pathToFileURL(path.resolve(path.dirname(process.execPath),'../node_modules/playwright/index.mjs')).href);
await mkdir(options.output,{recursive:true});
const report={createdAt:new Date().toISOString(),scope:'LOCAL headless Edge walk through the route studio; nothing saved',url:options.url,
  blockedWrites:0,studioRequests:0,pageErrors:[],consoleErrors:[],shots:[],checks:{}};
const clean=value=>String(value).replace(/https?:\/\/[^\s"'<>]+/g,m=>{try{const u=new URL(m);return u.origin+u.pathname;}catch{return '[url]';}}).slice(0,300);
const ALLOWED=/\/api\/v1\/(route-studio\/(check|analyze|catalog\/import|footprint)|vertiport-studio\/(template|check))$/;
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
// Screen position of a point given in the map's own kilometres (x east, y north).
const at=(page,x,y)=>page.evaluate(([wx,wy])=>{
  const svg=document.querySelector('.rs-map'),box=svg.getBoundingClientRect(),[vx,vy,vw,vh]=svg.getAttribute('viewBox').split(' ').map(Number);
  return [box.left+(wx-vx)/vw*box.width,box.top+(-wy-vy)/vh*box.height];
},[x,y]);
const counts=page=>page.evaluate(()=>document.querySelector('.vs-foot__counts')?.textContent??'');
const marks=page=>page.$$eval('.rs-map .rs-vertiport',nodes=>nodes.map(node=>[Number(node.getAttribute('x'))+Number(node.getAttribute('width'))/2,
  -(Number(node.getAttribute('y'))+Number(node.getAttribute('height'))/2)]));
const tiles=page=>page.$$eval('.vs-pane[data-pane="analysis"] .vs-tile',nodes=>nodes.map(node=>
  `${node.querySelector('.vs-tile__label').textContent}: ${node.querySelector('.vs-tile__value').textContent}`));

async function walk(theme,viewport,full){
  await session(theme,viewport,async(page,shot)=>{
    await page.goto(`${options.url}#/uam/design_analysis`,{waitUntil:'domcontentloaded',timeout:60000});
    await page.waitForSelector('.home-card--mode',{timeout:300000});await pause(700);
    report.checks[`${theme}:modes`]=await page.$$eval('.home-card--mode',cards=>cards.map(c=>`${c.querySelector('.adt-card__title').textContent}${c.disabled?' (준비 중)':''}`));
    await page.click('.home-card--mode[data-mode="routes"]');
    await page.waitForSelector('.rs-map .rs-vertiport',{timeout:60000});await pause(2500);
    report.checks[`${theme}:title`]=await page.$eval('[data-studio-title]',node=>node.textContent);
    report.checks[`${theme}:start`]=await counts(page);
    report.checks[`${theme}:outlines`]=await page.$$eval('.rs-map .rs-land',nodes=>nodes.length);
    report.checks[`${theme}:steps`]=await page.$$eval('.rs-step',nodes=>nodes.map(node=>`${node.querySelector('.rs-step__label').textContent}:${node.dataset.done}`));
    await shot('01-routes-layout');
    if(!full)return;
    // Place a fourth vertiport 6 km south of the middle one and join the two.
    const before=await marks(page),middle=before[1],target=[middle[0]+2,middle[1]-6];
    await page.click('.vs-tool[aria-label="버티포트"]');
    let [sx,sy]=await at(page,target[0],target[1]);await page.mouse.click(sx,sy);await pause(400);
    report.checks.afterVertiport=await counts(page);
    await page.click('.vs-tool[aria-label="항로 연결"]');
    [sx,sy]=await at(page,middle[0],middle[1]);await page.mouse.click(sx,sy);await pause(200);
    [sx,sy]=await at(page,target[0],target[1]);await page.mouse.click(sx,sy);await pause(900);
    await page.keyboard.press('Escape');await page.keyboard.press('Escape');
    report.checks.afterConnect=await counts(page);
    report.checks.checksAfterConnect=await page.$$eval('.vs-checks__item',nodes=>nodes.map(node=>node.textContent).slice(0,4));
    // Select it and turn its departure bearing towards the middle vertiport with the handle.
    [sx,sy]=await at(page,target[0],target[1]);await page.mouse.click(sx,sy);await pause(300);
    report.checks.inspector=await page.$eval('.vs-inspector__head',node=>node.textContent);
    const handle=await page.$eval('.rs-handle--departure',node=>[Number(node.getAttribute('cx')),-Number(node.getAttribute('cy'))]);
    [sx,sy]=await at(page,handle[0],handle[1]);await page.mouse.move(sx,sy);await page.mouse.down();
    const [hx,hy]=await at(page,target[0]-2,target[1]+2);await page.mouse.move(hx,hy,{steps:6});await page.mouse.up();await pause(900);
    report.checks.departure=await page.$eval('.vs-inspector input[aria-label="나가는 쪽 방위"]',node=>node.value);
    await page.keyboard.press('Control+z');await pause(250);
    report.checks.departureUndone=await page.$eval('.vs-inspector input[aria-label="나가는 쪽 방위"]',node=>node.value);
    await page.keyboard.press('Control+y');await pause(250);
    report.checks.steps=await page.$$eval('.rs-step',nodes=>nodes.map(node=>`${node.querySelector('.rs-step__label').textContent}:${node.dataset.done}`));
    await shot('02-routes-drawn');
    await page.click('.vs-modes button[data-mode="operate"]');await pause(500);
    report.checks.operateCards=await page.$$eval('.vs-pane[data-pane="operate"] .vs-card__title',nodes=>nodes.map(node=>node.textContent));
    const daily=page.locator('.vs-pane[data-pane="operate"] input[aria-label="하루 운항 편수"]');
    await daily.fill('1200');await daily.dispatchEvent('change');await pause(200);
    await shot('03-routes-traffic');
    await page.click('.vs-bar__run .adt-btn--primary');
    await page.waitForSelector('.vs-pane[data-pane="analysis"] .vs-tiles',{timeout:60000});await pause(700);
    report.checks.tiles=await tiles(page);
    report.checks.note=await page.$eval('.vs-pane[data-pane="analysis"] > .vs-note',node=>node.textContent);
    await shot('04-routes-analysis');
    await page.$eval('.vs-slider',node=>{node.value=String(8.5*3600);node.dispatchEvent(new Event('input',{bubbles:true}));});await pause(400);
    report.checks.replay={clock:await page.$eval('.vs-clock',node=>node.textContent),fleet:await page.$eval('.vs-fleet-count',node=>node.textContent),
      drawn:await page.$$eval('.rs-map .rs-aircraft',nodes=>nodes.length)};
    await shot('05-routes-replay');
    await page.$eval('.vs-pane[data-pane="analysis"]',node=>{node.scrollTop=node.scrollHeight;});await pause(300);
    await shot('06-routes-analysis-lower');
    // The stored network, opened as a copy.
    await page.click('.vs-modes button[data-mode="layout"]');await pause(300);
    const environment=page.getByRole('combobox',{name:'항로 환경 불러오기'});
    assert.equal(await environment.locator('option[value="existing"]').textContent(),'기존 시뮬레이션 환경');
    await environment.selectOption('existing');
    await page.waitForFunction(()=>document.querySelectorAll('.rs-map .rs-vertiport').length>=10,null,{timeout:60000});await pause(1500);
    assert.equal(await environment.inputValue(),'existing');
    assert.match(await page.locator('.rs-root .vs-status').textContent(),/기존 시뮬레이션 환경 사본/);
    report.checks.existing=await counts(page);
    await shot('07-routes-existing');
    await page.click('.vs-bar__run .adt-btn--primary');
    await page.waitForFunction(()=>document.querySelector('.vs-root.rs-root')?.dataset.mode==='analysis'&&document.querySelectorAll('.vs-pane[data-pane="analysis"] .vs-tile').length>=6,null,{timeout:60000});
    await pause(700);
    report.checks.existingTiles=await tiles(page);
    report.checks.existingNote=await page.$eval('.vs-pane[data-pane="analysis"] > .vs-note',node=>node.textContent);
    await page.$eval('.vs-slider',node=>{node.value=String(8.5*3600);node.dispatchEvent(new Event('input',{bubbles:true}));});await pause(400);
    await shot('08-routes-existing-analysis');
    // Back to the mode cards and into the vertiport studio: each mode keeps its own page.
    await page.click('[data-studio-back]');await page.waitForSelector('.home-card--mode',{timeout:10000});await pause(300);
    await page.click('.home-card--mode[data-mode="vertiport"]');await page.waitForSelector('.vs-plan .vs-fato',{timeout:60000});await pause(600);
    report.checks.otherMode=await page.$eval('[data-studio-title]',node=>node.textContent);
  });
}
async function trafficDay(theme,viewport){
  await session(theme,viewport,async(page,shot)=>{
    await page.goto(options.url+'#/uam/design_analysis/routes',{waitUntil:'domcontentloaded'});
    await page.waitForSelector('.rs-map .rs-vertiport',{timeout:240000});
    const zoom=await page.locator('.rs-root .vs-zoom__button').evaluateAll(buttons=>buttons.map(b=>{
      const a=b.getBoundingClientRect(),s=b.querySelector('svg').getBoundingClientRect();
      return [a.x+(a.width-s.width)/2-s.x,a.y+(a.height-s.height)/2-s.y];
    }));
    assert.ok(zoom.length===3&&zoom.flat().every(v=>Math.abs(v)<=1));
    await page.getByRole('button',{name:'저장 시설',exact:true}).click();
    const catalog=page.locator('.rs-catalog');
    await catalog.getByRole('combobox',{name:'시설 그룹'}).selectOption({label:'울산'});
    await catalog.locator('.rs-deck-drawing').waitFor();
    const checks=catalog.getByRole('checkbox'),n=await checks.count();
    await checks.first().check();assert.equal(await catalog.locator('input:checked').count(),1);
    await catalog.getByRole('button',{name:'목록 전체 선택'}).click();
    assert.equal(await catalog.locator('input:checked').count(),n);
    await shot('01-facility-catalog');
    const imported=page.waitForResponse(r=>r.url().endsWith('/catalog/import')&&r.request().method()==='POST');
    await catalog.getByRole('button',{name:'선택으로 새 항로망'}).click();
    const network=(await (await imported).json()).network;
    assert.equal(network.vertiports.length,n);assert.ok(network.links.length>0);
    await catalog.waitFor({state:'hidden'});await shot('02-regional-network');
    assert.ok(await page.locator('.rs-map .rs-label').count()<network.nodes.length);
    await page.click('.rs-root .vs-modes [data-mode="operate"]');
    const pane=page.locator('.rs-root .vs-pane[data-pane="operate"]');
    await pane.getByRole('button',{name:'여객',exact:true}).click();
    const demand=pane.getByRole('spinbutton',{name:'하루 여객 목표'});await demand.fill('240');await demand.press('Tab');
    await pane.getByLabel('순항 고도층 수').selectOption('2');
    assert.ok((await pane.getByLabel('운영 시작').boundingBox()).width>=125);
    assert.equal(await pane.getByLabel('층간 높이').inputValue(),'120');
    if(theme==='light'){
      await page.setViewportSize({width:420,height:900});
      assert.ok(await page.locator('.rs-root').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await pane.getByLabel('운영 시작').scrollIntoViewIfNeeded();
      await shot('03-compact-operating-window');
      await page.setViewportSize(viewport);
    }
    await pane.locator('summary').filter({hasText:'버티포트별 수요 비중'}).click();
    const search=pane.getByRole('searchbox',{name:'수요 비중 버티포트 검색'});
    if(n>6){await search.fill(network.vertiports[0].name);assert.equal(await search.locator('..').getByRole('spinbutton').count(),1);}
    await pane.evaluate(el=>el.scrollTop=0);await shot('03-demand');
    const response=page.waitForResponse(r=>r.url().endsWith('/route-studio/analyze')&&r.request().method()==='POST');
    await page.click('.rs-root .vs-bar__run .adt-btn--primary');
    const result=await (await response).json(),t=result.totals;
    assert.equal(t.planned_passengers,240);assert.equal(t.transported_passengers+t.unmet_passengers,240);
    assert.equal(t.planned,t.completed+t.unresolved);assert.ok(t.completed>0);
    await page.waitForSelector('.rs-root .vs-pane[data-pane="analysis"] .vs-tile');
    const flight=result.replay.flights[0];
    await page.locator('.rs-root .vs-slider').evaluate((slider,t)=>{slider.value=String(Math.floor(t));slider.dispatchEvent(new Event('input',{bubbles:true}));},(flight.lift_off_s+flight.touchdown_s)/2);
    await page.waitForSelector('.rs-map .rs-aircraft[aria-label]');
    await shot('04-traffic-replay');
    const airborneLabel=await page.locator('.rs-map .rs-aircraft').first().getAttribute('aria-label');
    assert.ok(flight.taxi_out_points_m?.length>=2,'imported ground route retained');
    await page.locator('.rs-root .vs-slider').evaluate((slider,t)=>{
      slider.value=String(Math.floor(t));slider.dispatchEvent(new Event('input',{bubbles:true}));
    },(flight.taxi_out_s+flight.lift_off_s)/2);
    const analysis=page.locator('.rs-root .vs-pane[data-pane="analysis"]');
    await analysis.locator('summary').filter({hasText:'버티포트별 실적'}).click();
    const facility=result.network.vertiports.find(p=>p.id===flight.origin);
    const portSearch=analysis.getByRole('searchbox',{name:'실적 버티포트 검색'});
    if(await portSearch.count())await portSearch.fill(facility.name);
    await analysis.locator('.rs-result-entry').filter({hasText:facility.name}).getByRole('button',{name:'이 시설 도면 보기'}).first().click();
    const picked=analysis.locator('.rs-picked');
    await picked.locator('[data-surface-state="taxi_out"]').waitFor();
    await picked.getByRole('button',{name:'도면 확대'}).click();
    await page.locator('.rs-deck-dialog [data-surface-state="taxi_out"]').waitFor();
    await shot('05-deck-taxi');
    await page.locator('.rs-deck-dialog').getByRole('button',{name:'닫기'}).click();
    report.checks[theme]={facilities:n,links:network.links.length,zoomOffset:zoom,planned:t.planned,completed:t.completed,
      passengers:t.transported_passengers,unmet:t.unmet_passengers,unresolved:t.unresolved_reasons,altitudeLayers:result.traffic.altitude_layers,
      aircraft:airborneLabel,surface:await picked.locator('.rs-deck-status').innerText()};
  });
}
if(options.walk==='traffic'){
  await trafficDay('light',{width:1440,height:900});
  await trafficDay('dark',{width:1280,height:720});
}else{
  await walk('dark',{width:1280,height:720},true);
  await walk('light',{width:1280,height:720},false);
  await walk('dark',{width:1920,height:1080},false);
}
await browser.close();
await writeFile(path.join(options.output,'report.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({shots:report.shots.length,pageErrors:report.pageErrors.length,consoleErrors:report.consoleErrors.length,
  blockedWrites:report.blockedWrites,studioRequests:report.studioRequests}));
