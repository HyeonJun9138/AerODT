// Headless Edge walk through PSUSim with real input: open OpsSim's mode cards,
// open PSUSim, read the baseline, change a rule (the figures move by themselves),
// add and reorder rules, load another template, pick a moment and replay it.
// Only the lab's stateless analyze request reaches the server. The simulator
// settings save is exercised in the UI without changing the operator's file.
//
// usage: node psu_lab_screens.mjs --url http://127.0.0.1:18850/ --output <dir>
import {mkdir,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const options={url:'http://127.0.0.1:18850/',output:path.join(root,'data/workspace/visualization_checks/psu_lab'),
  browser:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'};
for(let i=2;i<process.argv.length;i+=2){const key=process.argv[i].replace(/^--/,'');if(!(key in options)||!process.argv[i+1])throw new Error(`Unknown or missing argument ${key}`);options[key]=process.argv[i+1];}
const {chromium}=await import(pathToFileURL(path.resolve(path.dirname(process.execPath),'../node_modules/playwright/index.mjs')).href);
await mkdir(options.output,{recursive:true});
const report={createdAt:new Date().toISOString(),scope:'LOCAL headless Edge walk through PSUSim; nothing saved',url:options.url,
  blockedWrites:0,labRequests:0,settingsPatches:[],pageErrors:[],consoleErrors:[],shots:[],checks:{}};
const clean=value=>String(value).replace(/https?:\/\/[^\s"'<>]+/g,m=>{try{const u=new URL(m);return u.origin+u.pathname;}catch{return '[url]';}}).slice(0,300);
const browser=await chromium.launch({executablePath:options.browser,headless:true,args:['--no-first-run','--no-default-browser-check','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const pause=ms=>new Promise(r=>setTimeout(r,ms));

async function session(theme,viewport,steps){
  const context=await browser.newContext({viewport,deviceScaleFactor:1,reducedMotion:'reduce',serviceWorkers:'block'});
  await context.addInitScript(value=>{try{localStorage.setItem('aerodt.theme.v1',value);}catch{}},theme);
  await context.route('**/*',async route=>{
    const request=route.request();
    if(['GET','HEAD','OPTIONS'].includes(request.method())){await route.continue();return;}
    if(request.method()==='POST'&&new URL(request.url()).pathname==='/api/v1/psu-lab/analyze'){report.labRequests++;await route.continue();return;}
    if(request.method()==='PATCH'&&new URL(request.url()).pathname==='/api/decisions'){
      const response=await context.request.get(request.url());
      const data=await response.json(), patch=request.postDataJSON();
      report.settingsPatches.push(patch);
      await route.fulfill({json:{...data,values:{...data.values,psu:{...data.values.psu,...patch.psu}}}});
      return;
    }
    report.blockedWrites++;await route.fulfill({status:204,body:''});});
  const page=await context.newPage();
  page.on('pageerror',error=>{if(report.pageErrors.length<30)report.pageErrors.push(`${theme}: ${clean(error.message)}`);});
  page.on('console',message=>{if(message.type()==='error'&&report.consoleErrors.length<40)report.consoleErrors.push(`${theme}: ${clean(message.text())}`);});
  const shot=async name=>{const file=`${name}-${theme}-${viewport.width}.png`;await page.screenshot({path:path.join(options.output,file)});report.shots.push(file);};
  try{await steps(page,shot);}finally{await context.close();}
}
const tiles=page=>page.$$eval('.pl-pane[data-pane="impact"] .vs-tile',nodes=>nodes.map(node=>
  `${node.querySelector('.vs-tile__label').textContent}: ${node.querySelector('.vs-tile__value').textContent} | ${node.querySelector('.vs-tile__note')?.textContent??''}`));
const side=page=>page.$$eval('.pl-situation[data-situation]',nodes=>nodes.map(node=>`${node.querySelector('.pl-situation__title').textContent}: ${node.querySelector('.pl-situation__note').textContent}`));
// An edit starts its run a moment later: wait for that, then for the run to finish.
const settled=async page=>{await pause(450);await page.waitForFunction(()=>!document.querySelector('.pl-root')?.dataset.running,null,{timeout:30000});await pause(350);};

async function walk(theme,viewport,full){
  await session(theme,viewport,async(page,shot)=>{
    await page.goto(`${options.url}#/uam/design_analysis`,{waitUntil:'domcontentloaded',timeout:60000});
    await page.waitForSelector('.home-card--mode',{timeout:60000});await pause(700);
    report.checks[`${theme}:modes`]=await page.$$eval('.home-card--mode',cards=>cards.map(c=>`${c.querySelector('.adt-card__title').textContent}${c.disabled?' (준비 중)':''}`));
    await shot('00-modes');
    await page.click('.home-card--mode[data-mode="psu"]');
    await page.locator('[data-psu-rule="departure_blocked"]').waitFor({timeout:30000});
    assert.equal(await page.locator('.pl-root').getAttribute('data-tab'),'simulator');
    assert.equal(await page.locator('.pl-traffic').isVisible(),false);
    assert.equal(await page.getByText('기존 시뮬레이터 판단 순서',{exact:true}).count(),0);
    await shot('01a-simulator-departure');
    if(viewport.width<741){
      await page.getByRole('combobox',{name:'기존 PSU 판단 상황'}).selectOption('no_stand');
    }else{
      await page.locator('[data-psu-group="no_stand"]').click();
    }
    const gateCards=page.locator('#pl-simulator .pl-native-rule');
    assert.equal(await gateCards.count(),8);
    assert.match(await gateCards.nth(0).innerText(),/접지 후 GATE 배정 대기열/);
    assert.match(await gateCards.nth(2).innerText(),/FATO에서 지상 대기/);
    assert.equal(await page.locator('.pl-root').evaluate(el=>el.scrollWidth>el.clientWidth),false);
    await shot('01b-simulator-gates');
    if(full){
      const mode=page.getByRole('combobox',{name:'접지 후 GATE 배정',exact:true});
      const initial=await mode.inputValue();
      const expected=initial==='true'?'false':'true';
      await mode.selectOption(expected);
      assert.equal(await page.locator('[data-psu-rule="gate_stage"]').getAttribute('data-active'),String(expected==='false'));
      await page.getByRole('button',{name:'변경 취소',exact:true}).click();
      assert.equal(await mode.inputValue(),initial);
      const wait=page.getByRole('spinbutton',{name:'선착륙 시 게이트 예상 대기'});
      const previous=Number(await wait.inputValue()), updated=previous>=85?previous-5:previous+5;
      await wait.fill(String(updated));
      await wait.press('Tab');
      await page.getByRole('button',{name:'시뮬레이터 설정 저장'}).click();
      await page.getByText('저장했습니다. 다음에 불러오는 시뮬레이션부터 적용됩니다.',{exact:true}).waitFor();
      assert.deepEqual(report.settingsPatches.at(-1),{psu:{landing_staging_wait_s:updated}});
      await wait.scrollIntoViewIfNeeded();
      await shot('01b-simulator-staging-edited');
    }
    await page.getByRole('button',{name:'시간표 규칙',exact:true}).click();
    await page.waitForSelector('.pl-flow .pl-rule--otherwise',{timeout:60000});await settled(page);
    assert.equal(await page.locator('.pl-root').getAttribute('data-tab'),'design');
    assert.equal(await page.locator('.pl-pane[data-pane="impact"]').isVisible(),false);
    assert.equal(await page.locator('.pl-traffic').getAttribute('open'),null);
    const source=await page.evaluate(async()=>await (await fetch('/api/v1/psu-lab/options')).json());
    const preset=source.rulebook.templates[0];
    assert.equal(preset.id,'simulation_psu');
    assert.equal(await page.locator('.vs-name').inputValue(),preset.label);
    assert.match(await page.locator('.pl-rule__summary strong').first().innerText(),/공중 대기/);
    report.checks[`${theme}:title`]=await page.$eval('[data-studio-title]',node=>node.textContent);
    report.checks[`${theme}:side`]=await side(page);
    report.checks[`${theme}:tiles`]=await tiles(page);
    report.checks[`${theme}:status`]=await page.$eval('.vs-status',node=>node.textContent);
    await shot('01-lab-baseline');
    report.checks[`${theme}:example`]={caption:await page.$eval('.pl-example__caption',n=>n.textContent),
      moving:await page.$$eval('.pl-example__svg .pl-ex-mine',n=>n.length),answers:await page.$$eval('.pl-rule[data-answers="true"]',n=>n.map(x=>x.dataset.rule))};
    if(viewport.width<741){
      const picker=page.getByRole('combobox',{name:'설계할 상황'});
      await picker.selectOption('arrival_fato');
      await page.getByRole('heading',{name:'착륙 FATO 점유',exact:true}).waitFor();
      await page.locator('.pl-traffic__summary').click();
      await page.locator('.pl-scenario input').first().waitFor({state:'visible'});
      assert.equal(await page.locator('.pl-root').evaluate(el=>el.scrollWidth>el.clientWidth),false);
      await shot('01b-mobile-conditions');
      await page.locator('.pl-traffic__summary').click();
      await page.getByRole('button',{name:'시간표 결과',exact:true}).click();
      await page.getByRole('heading',{name:'착륙 FATO 점유 판단 기록'}).waitFor();
      await shot('01c-mobile-comparison');
      return;
    }
    if(!full)return;
    await page.locator('.pl-traffic__summary').click();
    for(const [key,label] of [['departure_separation_s','이륙 → 이륙'],['arrival_separation_s','착륙 → 착륙'],
      ['mixed_separation_s','이륙 ↔ 착륙'],['entry_separation_s','도착 진입 간격']]){
      assert.equal(Number(await page.getByRole('spinbutton',{name:label,exact:true}).inputValue()),preset.traffic[key]);
    }
    await shot('01c-existing-separation');
    await page.locator('.pl-traffic__summary').click();
    await page.locator('[data-situation="arrival_entry"]').click();
    assert.equal(await page.getByRole('combobox',{name:'기본 행동',exact:true}).inputValue(),'ground_wait');
    await page.getByRole('button',{name:'시간표 결과',exact:true}).click();
    await page.getByRole('heading',{name:'도착 진입 혼잡 판단 기록',exact:true}).waitFor();
    assert.ok(await page.locator('.pl-event__open').count()>0);
    await shot('01d-entry-records');
    await page.getByRole('button',{name:'시간표 규칙',exact:true}).click();
    await page.locator('[data-situation="no_stand"]').click();
    assert.deepEqual(await page.$$eval('#pl-design .pl-rule:not(.pl-rule--otherwise)',n=>n.map(x=>x.dataset.rule)),
      ['stage_on_landing_pad','hold_for_stand','delay_until_stand']);
    const stageRule=page.locator('.pl-rule[data-rule="stage_on_landing_pad"]');
    const appliedBefore=Number((await stageRule.locator('.pl-usage__text').innerText()).match(/\d+/)[0]);
    await page.getByRole('button',{name:'20초 뒤 해제',exact:true}).click();
    assert.match(await page.locator('.pl-example__caption').innerText(),/1번 규칙\s+착륙 후 FATO에서 대기/);
    await shot('01e-stand-rules');
    await page.getByRole('button',{name:'겸용 FATO · 20초',exact:true}).click();
    assert.match(await page.locator('.pl-example__caption').innerText(),/2번 규칙\s+공중 대기/);
    await page.getByRole('button',{name:'20초 뒤 해제',exact:true}).click();
    await page.locator('[data-edit-rule="stage_on_landing_pad"]').click();
    const standLimit=stageRule.getByRole('spinbutton',{name:'필요한 대기 기준값'});
    const changed=page.waitForResponse(response=>response.url().endsWith('/api/v1/psu-lab/analyze') &&
      response.request().postDataJSON()?.rulebook?.situations?.no_stand?.rules?.[0]?.when?.[1]?.value===15);
    await standLimit.fill('15');await standLimit.dispatchEvent('change');
    const updated=await changed;
    assert.equal(updated.ok(),true);
    const changedResult=await updated.json(),stand=changedResult.situations.find(row=>row.id==='no_stand');
    const appliedAfter=stand.rules.stage_on_landing_pad??0;
    assert.ok(appliedAfter<appliedBefore);
    report.checks.stand={completed:changedResult.totals.completed,appliedBefore,appliedAfter};
    await settled(page);
    assert.match(await page.locator('.pl-example__caption').innerText(),/2번 규칙\s+공중 대기/);
    await shot('01f-stand-rule-edited');
    await page.click('.vs-bar__study .adt-btn[title^="되돌리기"]');await settled(page);
    await page.locator('[data-situation="crossing"]').click();
    // Edit the prefilled crossing rule to slow down when less than 60 s is needed.
    const crossing=page.locator('.pl-rule[data-rule="wait_for_clear_crossing"]');
    await page.locator('[data-edit-rule="wait_for_clear_crossing"]').click();
    const threshold=crossing.getByRole('spinbutton',{name:'필요한 대기 기준값'});
    await threshold.fill('60');await threshold.dispatchEvent('change');await settled(page);
    await crossing.locator('.pl-chip select:last-of-type').selectOption('<');await settled(page);
    await crossing.locator('.pl-then select').selectOption('slow_down');await settled(page);
    const limit=crossing.locator('.pl-limit');await limit.fill('20');await limit.dispatchEvent('change');await settled(page);
    report.checks.afterSlow={usage:await page.$$eval('.pl-usage__text',n=>n.map(x=>x.textContent)),tiles:await tiles(page),side:await side(page)};
    // The example follows the rules: the short case is now answered by the new rule, the long one by the fallback.
    await page.click('.pl-example__head .adt-seg button:nth-child(1)');await pause(1800);
    report.checks.exampleShort=await page.$eval('.pl-example__caption',n=>n.textContent);
    assert.match(report.checks.exampleShort,/1번 규칙.*감속/);
    await shot('02a-lab-example-short');
    await page.click('.pl-example__head .adt-seg button:nth-child(3)');await pause(2600);
    report.checks.exampleLong=await page.$eval('.pl-example__caption',n=>n.textContent);
    assert.match(report.checks.exampleLong,/기본 행동.*지상 대기/);
    await shot('02-lab-rule-edited');
    await page.click('[data-edit-rule="wait_for_clear_crossing"]');
    assert.equal(await crossing.locator('.pl-chip').count(),0);
    // A second rule, then move it to the top; undo brings the order back.
    await page.click('.pl-add .adt-btn');await settled(page);
    await page.selectOption('.pl-rule[data-rule="r1"] .pl-then select','air_hold');await settled(page);
    await page.click('.pl-rule[data-rule="r1"] .pl-rule__tools .adt-btn:nth-child(1)');await settled(page);
    report.checks.order=await page.$$eval('#pl-design .pl-rule:not(.pl-rule--otherwise)',n=>n.map(x=>x.dataset.rule));
    assert.deepEqual(report.checks.order,['r1','wait_for_clear_crossing']);
    await page.click('.vs-bar__study .adt-btn[title^="되돌리기"]');await settled(page);
    report.checks.orderUndone=await page.$$eval('#pl-design .pl-rule:not(.pl-rule--otherwise)',n=>n.map(x=>x.dataset.rule));
    assert.deepEqual(report.checks.orderUndone,['wait_for_clear_crossing','r1']);
    // More demand: the baseline is rerun too, so the comparison stays fair.
    await page.locator('.pl-traffic__summary').click();
    const daily=page.locator('.pl-scenario input[aria-label="하루 운항 편수"]');await daily.fill('900');await daily.dispatchEvent('change');await settled(page);
    await page.locator('.pl-traffic__summary').click();
    await page.getByRole('button',{name:'시간표 결과',exact:true}).click();
    await page.getByRole('heading',{name:'하루 운항 결과',exact:true}).waitFor();
    assert.match(await page.locator('.pl-baseline').innerText(),/900편 중/);
    report.checks.busy={tiles:await tiles(page),side:await side(page),requests:report.labRequests};
    await shot('03-lab-busier');
    // Pick a moment: the scene opens on it.
    await page.locator('.pl-event__open').first().press('Enter');await pause(600);
    report.checks.scene={caption:await page.$$eval('.pl-scene__caption p',n=>n.map(x=>x.textContent)),clock:await page.$eval('.pl-playbar .vs-clock',n=>n.textContent),
      picked:await page.$$eval('.pl-map .pl-aircraft[data-picked]',n=>n.length),mark:await page.$$eval('.pl-map .pl-mark',n=>n.length)};
    assert.equal(report.checks.scene.mark,1);
    await page.$eval('.pl-playbar .vs-slider',node=>{node.value=String(Number(node.value)+70);node.dispatchEvent(new Event('input',{bubbles:true}));});await pause(300);
    await shot('04-lab-scene');
    // Another situation and another template.
    await page.getByRole('button',{name:'시간표 규칙',exact:true}).click();
    await page.locator('.pl-situation',{hasText:'착륙 FATO 점유'}).click();await pause(300);
    page.once('dialog',dialog=>dialog.accept());   // unsaved edits: yes, open the other one
    await page.selectOption('.vs-bar__study select','template:flow');await pause(300);await settled(page);
    report.checks.flow={name:await page.$eval('.vs-name',n=>n.value),rules:await page.$$eval('#pl-design .pl-rule:not(.pl-rule--otherwise)',n=>n.length),
      tiles:await tiles(page),side:await side(page)};
    await page.click('.pl-tabs button[data-tab="impact"]');await pause(300);
    await shot('05-lab-flow-template');
    await page.getByRole('button',{name:'시간표 규칙',exact:true}).click();
    await page.locator('.pl-situation',{hasText:'처리 순서'}).click();await pause(300);
    await shot('06-lab-order');
  });
}
try{
  await walk('dark',{width:1280,height:720},true);
  await walk('light',{width:1280,height:720},false);
  await walk('dark',{width:1920,height:1080},false);
  await walk('light',{width:390,height:844},false);
}finally{
  await browser.close();
  await writeFile(path.join(options.output,'report.json'),JSON.stringify(report,null,2));
}
console.log(JSON.stringify({shots:report.shots.length,pageErrors:report.pageErrors.length,consoleErrors:report.consoleErrors.length,
  blockedWrites:report.blockedWrites,labRequests:report.labRequests}));
