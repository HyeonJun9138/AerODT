// Read-only headless Edge capture of the shell: entry, home and workspaces in
// both themes. Only reads and the studios' stateless template/check calls pass.
// Output: PNGs and report.json.
//
// usage: node shell_screens.mjs --url http://127.0.0.1:18850/ --output <dir>
import {mkdir,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const options={url:'http://127.0.0.1:18850/',output:path.join(root,'data/workspace/visualization_checks/shell_screens'),
  browser:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'};
for(let i=2;i<process.argv.length;i+=2){const key=process.argv[i].replace(/^--/,'');if(!(key in options)||!process.argv[i+1])throw new Error(`Unknown or missing argument ${key}`);options[key]=process.argv[i+1];}
const {chromium}=await import(pathToFileURL(path.resolve(path.dirname(process.execPath),'../node_modules/playwright/index.mjs')).href);
await mkdir(options.output,{recursive:true});
const report={createdAt:new Date().toISOString(),scope:'LOCAL headless Edge capture of the shell; writes blocked',url:options.url,
  blockedWrites:0,pageErrors:[],consoleErrors:[],shots:[],checks:{}};
const clean=value=>String(value).replace(/https?:\/\/[^\s"'<>]+/g,m=>{try{const u=new URL(m);return u.origin+u.pathname;}catch{return '[url]';}}).slice(0,300);
const browser=await chromium.launch({executablePath:options.browser,headless:true,args:['--no-first-run','--no-default-browser-check','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const pause=ms=>new Promise(r=>setTimeout(r,ms));

async function session(theme,viewport,steps){
  const context=await browser.newContext({viewport,deviceScaleFactor:1,reducedMotion:'reduce',serviceWorkers:'block'});
  await context.addInitScript(value=>{try{localStorage.setItem('aerodt.theme.v1',value);}catch{}},theme);
  await context.route('**/*',async route=>{
    const request=route.request();
    const studioRead=request.method()==='POST'&&/^\/api\/v1\/(vertiport|route)-studio\/(template|check)$/.test(new URL(request.url()).pathname);
    if(studioRead||['GET','HEAD','OPTIONS'].includes(request.method()))await route.continue();
    else{report.blockedWrites++;await route.fulfill({status:204,body:''});}
  });
  const page=await context.newPage();
  page.on('pageerror',error=>{if(report.pageErrors.length<30)report.pageErrors.push(`${theme}: ${clean(error.message)}`);});
  page.on('console',message=>{if(message.type()==='error'&&report.consoleErrors.length<40)report.consoleErrors.push(`${theme}: ${clean(message.text())}`);});
  const shot=async name=>{const file=`${name}-${theme}-${page.viewportSize().width}.png`;await page.screenshot({path:path.join(options.output,file)});report.shots.push(file);};
  try{await steps(page,shot);}finally{await context.close();}
}

async function toHome(page,shot){
  await page.goto(options.url,{waitUntil:'domcontentloaded',timeout:60000});
  await page.waitForSelector('#loading[data-phase="loading"] .loading-content[data-ready="true"]',{timeout:30000}).catch(()=>{});
  await pause(1500);await shot('01-entry');
  await page.waitForFunction(()=>document.getElementById('home')?.open&&document.querySelectorAll('.home-card').length>0,null,{timeout:240000});
  await pause(900);await shot('02-home');
}

async function checkBackPosition(page){
  const bounds=await page.evaluate(()=>{
    const box=selector=>document.querySelector(selector).getBoundingClientRect();
    const back=box('[data-home-back]'),title=box('.home-title');
    const dialog=document.querySelector('#home');
    return {bottom:back.bottom,height:back.height,left:back.left,titleLeft:title.left,titleTop:title.top,
      overflow:dialog.scrollWidth-dialog.clientWidth};
  });
  assert.ok(Math.abs(bounds.left-bounds.titleLeft)<=1&&bounds.bottom<bounds.titleTop,'home navigation sits above the OpsSim title');
  assert.ok(bounds.height>=40,'home navigation has a visible touch target');
  assert.equal(bounds.overflow,0,'picker fits the viewport');
  return bounds;
}

async function checkMorph(page,selector,direction,motion,studioRow){
  const card='.home-card[data-solution="design_analysis"]';
  const from=studioRow??card,to=studioRow?'[data-studio-body]':'[data-home-cards]';
  const [sourceSelector,targetSelector]=direction===1?[from,to]:[to,from];
  const result=await page.evaluate(async ({selector,sourceSelector,targetSelector})=>{
    const original=document.startViewTransition;
    const source=document.querySelector(sourceSelector).getBoundingClientRect();
    let transition;
    document.startViewTransition=function(...args){return transition=original.apply(this,args);};
    try{document.querySelector(selector).click();}finally{document.startViewTransition=original;}
    let surface=null,title=null,mark=null,timing=null;
    if(transition){
      await transition.ready;
      const style=pseudo=>getComputedStyle(document.documentElement,pseudo);
      const panel=style('::view-transition-group(studio-surface)');
      const reveal=style('::view-transition-new(studio-surface)');
      surface=panel.animationName;
      title=style('::view-transition-group(studio-title)').animationName;
      mark=style('::view-transition-group(studio-mark)').animationName;
      timing={duration:panel.animationDuration,revealDelay:reveal.animationDelay,revealDuration:reveal.animationDuration,
        edge:style('::view-transition-image-pair(studio-surface)').animationName};
      await transition.finished;
    }
    const dest=document.querySelector(targetSelector).getBoundingClientRect();
    return {surface,title,mark,timing,from:source.width,to:dest.width};
  },{selector,sourceSelector,targetSelector});
  if(motion){
    assert.match(result.surface,/studio-surface/);assert.match(result.title,/studio-title/);
    if(studioRow)assert.match(result.mark,/studio-mark/);
    assert.equal(Math.sign(result.to-result.from),direction,'the selected surface grows or contracts');
    const {duration,revealDelay,revealDuration,edge}=result.timing;
    assert.ok(parseFloat(duration)>=.7,'the changing outline has time to read');
    assert.ok(parseFloat(revealDelay)>=.3&&parseFloat(revealDelay)+parseFloat(revealDuration)<=parseFloat(duration),
      'the page fades in after the surface has started moving');
    assert.equal(edge,'studio-edge');
  }else assert.equal(result.surface,null,'reduced motion swaps immediately');
  return result;
}

for(const theme of ['dark','light']){
  await session(theme,{width:1280,height:720},async(page,shot)=>{
    await toHome(page,shot);
    await page.hover('.home-card[data-solution="design_analysis"]');await pause(300);await shot('03-home-hover');
    report.checks[`${theme}:cards`]=await page.$$eval('.home-card',cards=>cards.map(c=>`${c.dataset.solution}:${c.dataset.state}`));
    assert.deepEqual(await page.locator('#home .home-card:enabled').evaluateAll(cards=>cards.map(card=>card.dataset.solution)),['design_analysis']);
    assert.equal(await page.locator('#home .home-card:disabled').count(),3);
    assert.equal(await page.locator('#home-title').innerText(),'Solution 선택');
    const catalogue=await page.locator('.home-card').evaluateAll(items=>items.map(b=>b.getBoundingClientRect().top));
    assert.equal(new Set(catalogue).size,1,'the desktop solution catalogue uses one row of tiles');
    await page.click('[data-home-language="en"]');
    assert.equal(await page.locator('#home-title').innerText(),'Select a solution');
    assert.deepEqual(await page.locator('#home .home-card:disabled .home-card__state').allTextContents(),Array(3).fill('Coming soon'));
    await shot('03-home-en');
    // OpsSim starts with a choice of mode: its cards replace the solution cards, no globe opens.
    const motion=theme==='light';
    await page.emulateMedia({reducedMotion:motion?'no-preference':'reduce'});
    const logo=page.locator('.home-logo:visible'),logoBefore=await logo.boundingBox();
    assert.equal(await page.locator('[data-home-back]').isVisible(),false);
    report.checks[`${theme}:forward`]=await checkMorph(page,'.home-card[data-solution="design_analysis"]',1,motion);
    await page.waitForSelector('.home-card--mode',{timeout:10000});await pause(400);await shot('04-opssim-modes');
    report.checks[`${theme}:modes`]=await page.$$eval('.home-card--mode',cards=>cards.map(c=>`${c.dataset.mode}:${c.dataset.state}`));
    const operations=page.locator('.home-card[data-mode="operations"]');
    assert.equal(await operations.locator('.adt-card__title').innerText(),'Virtual Integrated Operations');
    assert.match(await operations.locator('.adt-card__line').innerText(),/aircraft, route, and vertiport designs.*UAM operations/);
    assert.equal(await page.locator('[data-mode="vertiport"] .adt-card__title').innerText(),'VertiSim');
    assert.equal(await page.getByRole('heading',{name:'Choose a studio'}).count(),1);
    assert.equal(new URL(page.url()).hash,'#/uam/design_analysis');
    const rows=await page.locator('.home-card--mode').evaluateAll(items=>items.map(b=>{
      const rect=b.getBoundingClientRect();return {left:rect.left,top:rect.top,bottom:rect.bottom};
    }));
    assert.ok(rows.every((rect,i)=>rect.left===rows[0].left&&(!i||rect.top>=rows[i-1].bottom-1)),'studios form a vertical directory');
    assert.ok((await page.locator('.home-heading').boundingBox()).x<rows[0].left,'OpsSim identity sits beside the directory');
    assert.deepEqual(await logo.boundingBox(),logoBefore);
    assert.equal(await page.getByRole('button',{name:'Back to home',exact:true}).count(),1);
    report.checks[`${theme}:backPosition`]=await checkBackPosition(page);
    await page.click('[data-home-language="ko"]');
    await shot('04-opssim-ko');
    assert.equal(await operations.locator('.adt-card__title').innerText(),'가상 통합 운용');
    assert.match(await operations.locator('.adt-card__line').innerText(),/기체·항로·버티포트.*UAM 운항/);
    assert.ok(await operations.isEnabled());
    const operationsMark=operations.locator('img.studio-brand__mark');
    assert.ok(await operationsMark.evaluate(async img=>{
      await img.decode();return img.src.endsWith('/integrated_operations.svg');
    }));
    for(const [mode,selector,name,filename=name.toLowerCase()] of [
      ['vertiport','.vs-plan .vs-fato','VertiSim'],
      ['routes','.rs-map .rs-vertiport','TrafficSim'],
      ['infrastructure','.cs-root','CommSim'],
      ['psu','.pl-root','PSUSim'],
      ['operations','.vio-root[data-stage="setup"]','가상 통합 운용','integrated_operations'],
    ]){
      const row=`.home-card[data-mode="${mode}"]`;
      const card=page.locator(row);
      const mark=card.locator('img.studio-brand__mark');
      await mark.evaluate(img=>img.decode());
      const source=await mark.getAttribute('src');
      assert.ok(source.endsWith(`/${filename}.svg`));
      report.checks[`${theme}:${mode}:opening`]=await checkMorph(page,row,1,motion,row);
      await page.waitForSelector(selector,{timeout:60000});
      const heading=page.getByRole('heading',{name,exact:true});
      const headerMark=heading.locator('img.studio-brand__mark');
      assert.equal(await headerMark.getAttribute('src'),source);
      assert.ok(await headerMark.evaluate(img=>img.complete&&img.naturalWidth>0),'the studio loads the same product mark');
      await shot(`05-${filename}`);
      report.checks[`${theme}:${mode}:closing`]=await checkMorph(page,'[data-studio-back]',-1,motion,row);
      assert.equal(await page.evaluate(()=>document.activeElement.dataset.mode),mode,'return focuses the originating row');
    }
    report.checks[`${theme}:backward`]=await checkMorph(page,'[data-home-back]',-1,motion);
    await page.waitForSelector('.home-card[data-solution="operations_twin"]',{timeout:10000});
    assert.equal(await page.locator('#home-title').innerText(),'Solution 선택');
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.solution),'design_analysis');
    assert.equal(new URL(page.url()).hash,'#/home');
    assert.deepEqual(await logo.boundingBox(),logoBefore);
    if(motion){
      // Reverse the choice before its outgoing animation can finish.
      await page.locator('[data-solution="design_analysis"].home-card').evaluate(button=>button.click());
      await page.keyboard.press('Escape');
      await page.waitForFunction(()=>document.activeElement.dataset.solution==='design_analysis'&&!document.querySelector('.home-main').inert);
      assert.equal(await page.locator('#home').getAttribute('data-level'),'solutions');
    }
  });
}
await session('dark',{width:1920,height:1080},async(page,shot)=>{
  await toHome(page,shot);
  await page.click('[data-home-language="en"]');await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForSelector('#home[open] .home-card',{timeout:240000});
  assert.equal(await page.locator('#home-title').innerText(),'Select a solution');
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.locator('#home').evaluate(el=>el.scrollWidth<=el.clientWidth));
  await shot('mobile-home-en');
  await page.click('.home-card[data-solution="design_analysis"]');
  report.checks.mobileBackPosition=await checkBackPosition(page);
  await shot('mobile-opssim-en');
  await page.setViewportSize({width:320,height:480});
  await page.emulateMedia({reducedMotion:'no-preference'});
  const mobileRow='.home-card[data-mode="psu"]';
  await page.locator(mobileRow).scrollIntoViewIfNeeded();
  report.checks.mobileStudioOpening=await checkMorph(page,mobileRow,1,true,mobileRow);
  await page.waitForSelector('.pl-root');
  await shot('mobile-psusim');
  report.checks.mobileStudioClosing=await checkMorph(page,'[data-studio-back]',-1,true,mobileRow);
  assert.equal(await page.evaluate(()=>document.activeElement.dataset.mode),'psu');
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.locator('#home').evaluate(dialog=>{dialog.scrollTop=dialog.scrollHeight;});
  assert.ok(await page.locator('#home').evaluate(dialog=>dialog.scrollTop>0));
  report.checks.scrolledBackPosition=await checkBackPosition(page);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.home-card[data-solution="design_analysis"]');
  assert.equal(await page.locator('#home').evaluate(dialog=>dialog.scrollTop),0);
  await page.setViewportSize({width:1920,height:1080});
  await page.click('.home-card[data-solution="design_analysis"]');
  await page.waitForSelector('.home-card--mode',{timeout:10000});await pause(400);await shot('04-opssim-modes');
});
await browser.close();
await writeFile(path.join(options.output,'report.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({shots:report.shots.length,pageErrors:report.pageErrors.length,consoleErrors:report.consoleErrors.length,blockedWrites:report.blockedWrites},null,0));
