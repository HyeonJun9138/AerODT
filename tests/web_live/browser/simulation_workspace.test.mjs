import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {readdirSync, readFileSync} from 'node:fs';
import {startWorkspace, bindWorkspace, joinWorkspace, workspaceUrl} from '../../../platform/web/shell/simulation_workspace.js';
import {socketUrl} from '../../../communication/browser/drone_camera_stream.js';

function tab({held, memory = new Map(), navigation = 'navigate'} = {}) {
  const events = new Map(), sent = [];
  return {
    location: new URL('http://dashboard.test:8766/'),
    crypto: webcrypto,
    performance: {getEntriesByType: () => [{type:navigation}]},
    sessionStorage: {getItem:key=>memory.get(key), setItem:(key,value)=>memory.set(key,value)},
    navigator: {locks: held && {async request(key, options, fn) {
      assert.equal(options.ifAvailable, true);
      if (held.has(key)) return fn(null);
      held.add(key);
      try { await fn({name:key}); } finally { held.delete(key); }
    }}},
    fetch(input, init) {
      if (input === '/api/health') return new Response(null, {headers:init.headers});
      sent.push([input, init]);
    },
    addEventListener: (key, listener) => events.set(key, listener),
    document: {addEventListener:(key, listener)=>events.set(key,listener)},
    events, sent,
  };
}

test('duplicate tabs reserve different slots and a reload recovers the same one', async()=>{
  const held = new Set(), memory = new Map();
  const a = tab({held}), b = tab({held, memory});
  await Promise.all([startWorkspace(a), startWorkspace(b)]);
  assert.notEqual(a.aerodtWorkspace, b.aerodtWorkspace);
  const copy = tab({held, memory:new Map(memory)});
  await startWorkspace(copy);
  assert.equal(new Set([a,b,copy].map(w=>w.aerodtWorkspace)).size,3);
  b.events.get('pagehide')({persisted:false});
  await Promise.resolve();
  const back = tab({held, memory, navigation:'reload'});
  await startWorkspace(back);
  assert.equal(back.aerodtWorkspace,b.aerodtWorkspace);
});

test('private renderer binds the reserved tab to the API and sockets', async()=>{
  const win=tab({held:new Set()}), handle='t23';
  win.aerodtRenderSlot=handle;
  await startWorkspace(win);
  assert.equal(win.aerodtWorkspace,handle);
  assert.equal(workspaceUrl(new URL('/ws/live',win.location.href),win).searchParams.get('adt_workspace'),handle);
});

test('LAN browser without Web Locks uses separate random slots and keeps one on reload', async()=>{
  const memory = new Map(), first = tab({memory});
  await startWorkspace(first);
  const next = tab({memory:new Map(memory)}), reload = tab({memory,navigation:'reload'});
  await Promise.all([startWorkspace(next),startWorkspace(reload)]);
  assert.match(first.aerodtWorkspace,/^[0-9a-f]{32}$/);
  assert.equal(reload.aerodtWorkspace,first.aerodtWorkspace);
  assert.notEqual(next.aerodtWorkspace,first.aerodtWorkspace);
});

test('only local API calls carry the slot and console headers and cancellation survive', async()=>{
  const win=tab(), signal=new AbortController().signal;
  bindWorkspace(win,'t2');
  const request = new Request(new URL('/api/simulation/scenario/control',win.location), {
    method:'POST',headers:{'X-AeroDT-Console':'flight'},body:'{}',
  });
  win.fetch(request, {signal});
  const [input, options] = win.sent[0];
  assert.equal(input,request);
  assert.equal(options.signal,signal);
  assert.equal(options.headers.get('X-AeroDT-Console'),'flight');
  assert.equal(options.headers.get('X-AeroDT-Workspace'),'t2');
  win.fetch('https://external.test/api/simulation');
  win.fetch('/api/visualization/vworld/tiles/1');
  win.fetch('/visual-assets/a.glb');
  for (const [,opt] of win.sent.slice(1)) assert.equal(opt,undefined);
  const link={href:'/api/sdc/record?format=json'};
  win.events.get('click')({target:{closest:()=>link}});
  assert.equal(link.href,'http://dashboard.test:8766/api/sdc/record?format=json&adt_workspace=t2');
});

test('a download inside a window with a shadow root carries the slot too', ()=>{
  const win=tab();
  bindWorkspace(win,'t4');
  const link={href:'/api/simulation/analysis/export?recording=current',matches:selector=>selector==='a[href]'};
  // Outside the shadow root the target is its host, which has no link around it.
  win.events.get('click')({target:{closest:()=>null},composedPath:()=>[{},link,{matches:()=>false},win]});
  assert.equal(link.href,'http://dashboard.test:8766/api/simulation/analysis/export?recording=current&adt_workspace=t4');
});

test('the camera receiver and live worker retain the launching workspace and original query', ()=>{
  const win=tab();
  bindWorkspace(win,'t3');
  const page=workspaceUrl(new URL('receiver.html?record=1#pair',win.location),win);
  assert.equal(page.hash,'#pair');
  const receiver=tab();
  bindWorkspace(receiver,page.searchParams.get('adt_workspace'));
  const socket=socketUrl('/api/v1/drone/reality-view/pair/receiver',page,receiver.aerodtWorkspace);
  assert.equal(socket.href,'ws://dashboard.test:8766/api/v1/drone/reality-view/pair/receiver?adt_workspace=t3');
  assert.equal(workspaceUrl(new URL('ws://dashboard.test/ws/live?scope=uam'),win).search,'?scope=uam&adt_workspace=t3');
});

test('a worker asks the server with the slot of the page that started it', async()=>{
  const page=tab();
  bindWorkspace(page,'t5');
  const started=workspaceUrl(new URL('/solutions/camera_worker.js',page.location),page);
  const sent=[], worker={location:started,fetch:(input,init)=>{sent.push([input,init]);}};
  joinWorkspace(worker);
  worker.fetch('/api/v1/drone/urban/wide-traffic?frame=3',{method:'POST',headers:{'Content-Type':'image/jpeg'}});
  worker.fetch('/api/visualization/vworld/tiles/1');
  assert.equal(sent[0][1].headers.get('X-AeroDT-Workspace'),'t5');
  assert.equal(sent[0][1].headers.get('Content-Type'),'image/jpeg');
  assert.equal(sent[1][1],undefined);
  // A worker started by a page without a slot asks as before.
  const plain={location:new URL('/solutions/camera_worker.js',page.location),fetch:worker.fetch}, before=plain.fetch;
  joinWorkspace(plain);
  assert.equal(plain.fetch,before);
});

test('every worker that asks behind the research lock carries the slot', ()=>{
  const root=new URL('../../../',import.meta.url), read=path=>readFileSync(path,'utf8');
  const locked=/_DEDICATED = \(([^)]*)\)/.exec(read(new URL('communication/web/research_access.py',root)))[1].match(/\/api\/[^"]+/g);
  assert.ok(locked.includes('/api/v1/drone/urban'));
  const workers=['communication','platform/web','solutions','visualization'].flatMap(folder=>
    readdirSync(new URL(folder+'/',root),{recursive:true,withFileTypes:true})
      .filter(entry=>entry.isFile() && entry.name.endsWith('_worker.js')));
  // The photograph's address stands in the module that the worker shares with the page.
  const asking=workers.filter(entry=>entry.name==='photoreal_worker.js'
    || locked.some(address=>read(`${entry.parentPath}/${entry.name}`).includes(address)));
  assert.ok(asking.some(entry=>entry.name==='live_street_worker.js'));
  for (const {name,parentPath} of asking) {
    assert.match(read(`${parentPath}/${name}`),/^joinWorkspace\(\);$/m,name);
    const starts=readdirSync(parentPath).filter(file=>file.endsWith('.js')).flatMap(file=>
      read(`${parentPath}/${file}`).match(new RegExp(`new Worker\\(.{0,20}new URL\\(['"]\\./${name}`,'g')) ?? []);
    assert.ok(starts.length,name);
    for (const start of starts) assert.match(start,/workspaceUrl\(/,name);
  }
});

test('native member keeps the account entry without a developer monitor', async()=>{
  const win=tab();
  win.fetch=async(_,init)=>new Response(null,{headers:{...init.headers,
    'X-AeroDT-Member':'native','X-AeroDT-Monitor':'available'}});
  await startWorkspace(win);
  assert.equal(win.aerodtHosted,true);
  assert.equal(win.aerodtMonitor,undefined);
});

test('opening an isolated workspace in English reports the actual reason for failure', async()=>{
  for (const [status, cause] of [[200,/restart/i],[403,/cookies/i],[503,/try again/i]]) {
    const win=tab();
    win.document.documentElement={lang:'en'};
    win.fetch=async()=>new Response(null,{status});
    await assert.rejects(startWorkspace(win),{name:'WorkspaceConnectionError', message:cause});
    assert.equal(win.aerodtWorkspace,undefined);
  }
});

test('a stale server or a full pool cannot silently open the shared console', async()=>{
  for (const status of [200,403,503]) {
    const win=tab();
    win.fetch=async()=>new Response(null,{status});
    await assert.rejects(startWorkspace(win),{name:'WorkspaceConnectionError'});
    assert.equal(win.aerodtWorkspace,undefined);
  }
});
