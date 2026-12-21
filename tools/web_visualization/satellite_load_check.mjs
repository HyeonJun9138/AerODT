// How heavy the satellite domain is in a real browser: what the live stream delivers
// (messages, bytes) and what the page spends on it (main-thread long tasks, frames), on
// the whole-Earth view and then zoomed in over Korea. Headless Edge on this PC's GPU.
// Only the view report reaches the server; every other non-GET request is answered 204
// here, so run it against a check server (it moves that server's view window).
// ADR 20261120_satellite_view_detail.
//
// usage: node satellite_load_check.mjs --url http://127.0.0.1:18871/ [--label after] [--output <dir>] [--seconds 10]
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../..');
const options={url:'http://127.0.0.1:18871/',label:'check',seconds:'10',
  output:path.join(root,'data/workspace/visualization_checks/satellite_load'),
  browser:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'};
for(let i=2;i<process.argv.length;i+=2){const key=process.argv[i].replace(/^--/,'');if(!(key in options)||!process.argv[i+1])throw new Error(`Unknown or missing argument ${key}`);options[key]=process.argv[i+1];}
const seconds=Number(options.seconds);
const {chromium}=await import(pathToFileURL(path.resolve(path.dirname(process.execPath),'../node_modules/playwright/index.mjs')).href);
await mkdir(options.output,{recursive:true});

// Installed before any page script: the live socket's messages and the page's long tasks.
const PROBE=()=>{
  const S=window.__load={longTasks:0,longTaskMs:0,frames:0};
  try{new PerformanceObserver(list=>{for(const entry of list.getEntries()){S.longTasks++;S.longTaskMs+=entry.duration;}})
    .observe({type:'longtask',buffered:true});}catch{}
  const hook=()=>{const scene=globalThis.aerodtDiagnostics?.globe?.viewer?.scene;
    if(!scene){setTimeout(hook,250);return;}scene.postRender.addEventListener(()=>{S.frames++;});};
  setTimeout(hook,250);
};

const browser=await chromium.launch({executablePath:options.browser,headless:true,
  args:['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist','--disable-gpu-vsync','--disable-frame-rate-limit']});
const page=await browser.newPage({viewport:{width:1920,height:1080}});
// The view report is let through: it is display input (which part of the sky to send)
// and the point of the check. Anything else that is not a GET is answered here.
await page.route('**/*',route=>route.request().method()==='GET'||route.request().url().includes('/api/live/view')
  ?route.continue():route.fulfill({status:204,body:''}));
// The live socket is opened by the tracking worker, out of the page's reach, so it is
// counted from the browser's side of the connection.
const wire={messages:0,bytes:0};
page.on('websocket',socket=>{if(socket.url().includes('/ws/live'))socket.on('framereceived',frame=>{wire.messages++;
  wire.bytes+=typeof frame.payload==='string'?frame.payload.length:frame.payload.byteLength;});});
await page.addInitScript(PROBE);
const started=Date.now();
await page.goto(new URL('?diagnostics#/satellite/satellite_observation',options.url).href);
const counted=()=>page.evaluate(()=>[...document.querySelectorAll('.display-menu-count')].map(node=>node.textContent.trim())
  .find(text=>text.includes('위성'))??'');
await page.waitForFunction(()=>[...document.querySelectorAll('.display-menu-count')]
  .some(node=>/위성 [1-9][\d,]*개/.test(node.textContent)),null,{timeout:180000});
const ready=(Date.now()-started)/1000;

async function measure(name){
  await page.waitForTimeout(4000);  // settle: view report, first full messages
  const before={...await page.evaluate(()=>({...window.__load,heap:performance.memory?.usedJSHeapSize??null})),...wire};
  await page.waitForTimeout(seconds*1000);
  const after={...await page.evaluate(()=>({...window.__load,heap:performance.memory?.usedJSHeapSize??null})),...wire};
  const delta=key=>after[key]-before[key];
  const result={view:name,count_text:await counted(),messages_per_s:+(delta('messages')/seconds).toFixed(2),
    mb_per_s:+(delta('bytes')/seconds/1e6).toFixed(2),mb_per_message:delta('messages')?+(delta('bytes')/delta('messages')/1e6).toFixed(2):0,
    long_task_ms_per_s:Math.round(delta('longTaskMs')/seconds),long_tasks_per_s:+(delta('longTasks')/seconds).toFixed(2),
    frames_per_s:+(delta('frames')/seconds).toFixed(1),heap_mb:after.heap?Math.round(after.heap/1e6):null};
  await page.screenshot({path:path.join(options.output,`${options.label}-${name}.png`)});
  return result;
}

const results={label:options.label,url:options.url,ready_s:ready,views:[]};
results.views.push(await measure('globe'));
await page.evaluate(()=>{const globe=globalThis.aerodtDiagnostics.globe,C=globe.C;
  globe.viewer.camera.setView({destination:C.Cartesian3.fromDegrees(127.5,36,2500000),orientation:{heading:0,pitch:-Math.PI/2,roll:0}});
  globe.viewer.scene.requestRender();});
await page.waitForTimeout(6000);  // the view report is sent at most every 4 s
results.views.push(await measure('korea_2500km'));
await browser.close();
await writeFile(path.join(options.output,`${options.label}.json`),JSON.stringify(results,null,2));
console.log(JSON.stringify(results,null,2));
