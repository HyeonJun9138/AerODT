// What keeps running in the page as the operator moves between home, the studios and the
// domains: timers, polling, frames, sockets, workers, audio and WebGL contexts, and the
// requests each stage makes. Read-only headless Edge against a dashboard with no live
// collectors (space_view_check.py); every non-GET request is answered 204 and counted.
//
// usage: node domain_lifecycle_check.mjs [--url http://127.0.0.1:18861/] [--output <dir>] [--dwell 20000]
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const options={url:'http://127.0.0.1:18861/',output:path.join(root,'data/workspace/visualization_checks/domain_lifecycle'),dwell:'20000',
  browser:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'};
for(let i=2;i<process.argv.length;i+=2){const key=process.argv[i].replace(/^--/,'');if(!(key in options)||!process.argv[i+1])throw new Error(`Unknown or missing argument ${key}`);options[key]=process.argv[i+1];}
const dwell=Number(options.dwell);
const {chromium}=await import(pathToFileURL(path.resolve(path.dirname(process.execPath),'../node_modules/playwright/index.mjs')).href);
await mkdir(options.output,{recursive:true});

// Installed before any page script: every way the page can keep itself busy is counted
// against the phase it happened in and the first non-engine frame of its call stack.
const PROBE=()=>{
  const L=window.__life={phase:'boot',intervals:new Map(),timeouts:{},frames:{},sockets:[],workers:[],audio:[],gl:[],mainFrames:{}};
  const site=()=>{
    const lines=(new Error().stack||'').split('\n').slice(2).map(line=>line.trim().replace(/^at /,''));
    const own=lines.find(line=>!/Cesium\.js|__life|<anonymous>|playwright/.test(line))??lines[0]??'?';
    return own.replace(/https?:\/\/[^/]+/,'').replace(/\?v=[^:)]+/,'').replace(/^.*?\(/,'').replace(/\)$/,'').slice(0,120);
  };
  const tally=(table,key)=>{(table[L.phase]??={})[key]=(table[L.phase][key]??0)+1;};
  const si=window.setInterval,ci=window.clearInterval,st=window.setTimeout,raf=window.requestAnimationFrame;
  window.setInterval=function(fn,ms,...rest){const id=si.call(window,fn,ms,...rest);L.intervals.set(id,{ms,born:L.phase,site:site()});return id;};
  window.clearInterval=function(id){L.intervals.delete(id);return ci.call(window,id);};
  window.setTimeout=function(fn,ms,...rest){tally(L.timeouts,site());return st.call(window,fn,ms,...rest);};
  window.requestAnimationFrame=function(fn){tally(L.frames,site());return raf.call(window,fn);};
  const wrap=(name,record)=>{const Base=window[name];if(!Base)return;
    window[name]=class extends Base{constructor(...args){super(...args);record(this,args);}};};
  wrap('WebSocket',(socket,[url])=>{const entry={url:String(url).replace(location.origin,''),born:L.phase,closed:null};L.sockets.push(entry);
    socket.addEventListener('close',()=>{entry.closed=L.phase;});});
  wrap('EventSource',(source,[url])=>{const entry={url:String(url).replace(location.origin,''),born:L.phase,closed:null,kind:'sse'};L.sockets.push(entry);
    const close=source.close.bind(source);source.close=()=>{entry.closed=L.phase;close();};});
  wrap('Worker',(worker,[url])=>{const entry={url:String(url).replace(location.origin,'').slice(0,90),born:L.phase,ended:null};L.workers.push(entry);
    const terminate=worker.terminate.bind(worker);worker.terminate=()=>{entry.ended=L.phase;terminate();};});
  wrap('AudioContext',context=>{L.audio.push({born:L.phase,context});});
  const getContext=HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext=function(type,...rest){
    const fresh=!this.__lifeContext,context=getContext.call(this,type,...rest);
    if(context&&fresh&&/webgl/.test(type)){this.__lifeContext=type;L.gl.push({born:L.phase,canvas:this,site:site(),lost:false});
      this.addEventListener('webglcontextlost',()=>{L.gl.find(entry=>entry.canvas===this).lost=true;});}
    return context;
  };
  // A frame of the main map, counted on its own scene once the diagnostics handle exists.
  const hook=()=>{const scene=globalThis.aerodtDiagnostics?.globe?.viewer?.scene;
    if(!scene){st.call(window,hook,250);return;}
    scene.postRender.addEventListener(()=>{L.mainFrames[L.phase]=(L.mainFrames[L.phase]??0)+1;});};
  st.call(window,hook,250);
};

// What the page holds at the end of a phase.
const SNAPSHOT=()=>{
  const L=window.__life,phase=L.phase;
  const top=(table,n=12)=>Object.entries(table??{}).sort((a,b)=>b[1]-a[1]).slice(0,n);
  return {phase,
    intervals:[...L.intervals.values()].map(({ms,born,site})=>`${born} | every ${ms} ms | ${site}`),
    timeouts:top(L.timeouts[phase]),frames:top(L.frames[phase]),mainFrames:L.mainFrames[phase]??0,
    sockets:L.sockets.filter(s=>!s.closed).map(s=>`${s.kind??'ws'} ${s.url} (since ${s.born})`),
    workers:L.workers.filter(w=>!w.ended).map(w=>`${w.url} (since ${w.born})`),
    audio:L.audio.map(a=>`${a.context.state} (since ${a.born})`),
    webgl:L.gl.filter(g=>!g.lost).map(g=>`${g.canvas.isConnected?'on page':'detached'}${g.canvas.isConnected&&!g.canvas.offsetParent?' hidden':''} | since ${g.born} | ${g.site}`),
    studio:document.querySelector('#studio-shell')?.hidden===false?document.querySelector('#studio-shell').dataset.mode:null,
    studioPages:document.querySelectorAll('#studio-shell .studio-shell__page').length,
    mapRested:globalThis.aerodtDiagnostics?.mapRest?.rested??null,
    stream:(globalThis.aerodtDiagnostics?.client?.url??'').replace(/^.*\/ws\/live/,'/ws/live'),
    home:Boolean(document.querySelector('#home')?.open),domain:document.body.dataset.domain??null};
};

const report={createdAt:new Date().toISOString(),url:options.url,dwellMs:dwell,phases:[],blockedWrites:0,pageErrors:[]};
const browser=await chromium.launch({executablePath:options.browser,headless:true,args:['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist','--autoplay-policy=no-user-gesture-required']});
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const shape=url=>{try{const u=new URL(url);return (u.origin===new URL(options.url).origin?'':u.host)+u.pathname.replace(/\/\d+(?=\/|$)/g,'/#').replace(/[0-9a-f]{12,}/g,'#').replace(/\.(webp|jpe?g|png|glb|b3dm|pnts|terrain|json)$/,'.$1');}catch{return url.slice(0,80);}};

async function session(name,hash,steps){
  const context=await browser.newContext({viewport:{width:1600,height:900},serviceWorkers:'block'});
  await context.addInitScript(PROBE);
  let phase='boot';const requests={};
  context.on('request',request=>{(requests[phase]??=[]).push(shape(request.url()));});
  await context.route('**/*',async route=>{
    if(['GET','HEAD','OPTIONS'].includes(route.request().method()))return route.continue();
    report.blockedWrites++;return route.fulfill({status:204,body:''});
  });
  const page=await context.newPage();
  page.on('pageerror',error=>{if(report.pageErrors.length<40)report.pageErrors.push(`${name}: ${error.message.slice(0,200)}`);});
  page.on('dialog',dialog=>void dialog.accept());
  const enter=async label=>{phase=label;await page.evaluate(value=>{window.__life.phase=value;},label).catch(()=>{});};
  const close=async label=>{
    await pause(dwell);
    const snapshot=await page.evaluate(SNAPSHOT);
    const counted={};for(const shaped of requests[label]??[])counted[shaped]=(counted[shaped]??0)+1;
    snapshot.requests=Object.entries(counted).sort((a,b)=>b[1]-a[1]).slice(0,25);
    snapshot.requestTotal=(requests[label]??[]).length;
    snapshot.session=name;report.phases.push(snapshot);
    await page.screenshot({path:path.join(options.output,`${name}-${label}.png`)}).catch(()=>{});
  };
  try{
    await page.goto(new URL(`?diagnostics${hash}`,options.url).href,{waitUntil:'domcontentloaded',timeout:90000});
    await steps(page,enter,close);
  }finally{await context.close();}
}
const homeReady=page=>page.waitForFunction(()=>document.getElementById('home')?.open,null,{timeout:240000});
const studioOpen=(page,mode)=>page.waitForFunction(value=>{const shell=document.getElementById('studio-shell');return shell&&!shell.hidden&&shell.dataset.mode===value&&shell.querySelector('.studio-shell__page:not([hidden]) *');},mode,{timeout:120000});

// Home, then two OpsSim studios one after the other, each left for the mode cards.
await session('opssim','#/uam/design_analysis/vertiport',async(page,enter,close)=>{
  await studioOpen(page,'vertiport');await enter('studio-vertiport');await close('studio-vertiport');
  await page.click('[data-studio-back]');await homeReady(page);await enter('cards-after-vertiport');await close('cards-after-vertiport');
  await page.click('[data-mode="psu"]');await studioOpen(page,'psu');await enter('studio-psu');await close('studio-psu');
  await page.click('[data-studio-back]');await homeReady(page);await enter('cards-after-psu');await close('cards-after-psu');
  // Back to the domain ring (mode cards, then solutions, then "Domain") and over to
  // Satellite: the UAM studios are let go.
  await page.click('[data-home-back]',{timeout:10000});await pause(900);
  await page.locator('#home button:has-text("Domain"), #home button:has-text("도메인")').first().click({timeout:10000});await pause(1200);
  const satellite=page.locator('button[data-domain="satellite"]').first();
  await satellite.click({timeout:10000});await pause(1200);
  if(await page.evaluate(()=>!document.querySelector('#home [data-home-cards]')?.offsetParent))await satellite.click({timeout:10000}).catch(()=>{});
  await pause(1200);await enter('ring-to-satellite');await close('ring-to-satellite');
});
// The domain cards with nothing chosen.
await session('home','',async(page,enter,close)=>{await homeReady(page);await enter('home');await close('home');});
// The UAM shared map (integrated operations), then back to home over it.
await session('uam','#/uam/design_analysis/operations',async(page,enter,close)=>{
  await page.waitForFunction(()=>document.body.dataset.domain==='uam'&&!document.getElementById('operations-loading')?.open,null,{timeout:240000});
  await enter('uam-operations');await close('uam-operations');
  await page.click('#domain-badge');await homeReady(page);await enter('uam-home-over-map');await close('uam-home-over-map');
});
// The satellite workspace.
await session('satellite','#/satellite/satellite_observation',async(page,enter,close)=>{
  await page.waitForFunction(()=>document.body.dataset.domain==='satellite'&&!document.getElementById('home')?.open,null,{timeout:240000});
  await enter('satellite');await close('satellite');
});
await browser.close();
await writeFile(path.join(options.output,'report.json'),JSON.stringify(report,null,1));
for(const p of report.phases){
  console.log(`\n=== ${p.session} / ${p.phase}  (domain=${p.domain} home=${p.home} studio=${p.studio} kept studio pages=${p.studioPages} map rested=${p.mapRested} stream=${p.stream})`);
  console.log(`  main map frames: ${p.mainFrames}   requests: ${p.requestTotal}   webgl: ${p.webgl.length}   workers: ${p.workers.length}   sockets: ${p.sockets.length}   audio: ${p.audio.join(', ')||'-'}`);
  for(const line of p.intervals)console.log('  interval  '+line);
  for(const [site,n] of p.timeouts.slice(0,6))console.log(`  timeout x${n}  ${site}`);
  for(const [site,n] of p.frames.slice(0,4))console.log(`  rAF x${n}  ${site}`);
  for(const [url,n] of p.requests.slice(0,10))console.log(`  GET x${n}  ${url}`);
  for(const line of p.webgl)console.log('  webgl  '+line);
  for(const line of p.workers)console.log('  worker '+line);
  for(const line of p.sockets)console.log('  socket '+line);
}
console.log(`\nblocked writes ${report.blockedWrites}, page errors ${report.pageErrors.length}`);
for(const error of report.pageErrors)console.log('  '+error);
