import {platformWebResource} from './web_resource_paths.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {resolveTheme,applyTheme,THEME_KEY} from '../../../platform/web/design_system/theme.js';

const web=new URL('../../../platform/web/',import.meta.url);
const read=name=>readFileSync(platformWebResource(name),'utf8');
const tokens=read('design_system/tokens.css');

function block(selector){
  const start=tokens.indexOf(selector+'{');assert.ok(start>=0,selector);
  const body=tokens.slice(start+selector.length+1,tokens.indexOf('\n}',start));
  return Object.fromEntries([...body.matchAll(/(--adt-[a-z0-9-]+):([^;]+);/g)].map(m=>[m[1],m[2].trim()]));
}
const dark=block(':root'),light={...dark,...block(':root[data-theme="light"]')};
function luminance(hex){
  const [r,g,b]=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
  return .2126*r+.7152*g+.0722*b;
}
const contrast=(a,b)=>{const [x,y]=[luminance(a),luminance(b)].sort((p,q)=>q-p);return (x+.05)/(y+.05);};

test('every semantic colour has a light value as well as a dark one',()=>{
  const colours=Object.keys(dark).filter(name=>name.startsWith('--adt-color-')||name.startsWith('--adt-ambient-'));
  assert.ok(colours.length>=25);
  const lightOwn=block(':root[data-theme="light"]');
  for(const name of colours)assert.ok(name in lightOwn,`${name} has a light value`);
});

// A tone may be written with an opacity or mixed from two tokens: what is seen is the colour over the ground it lies on.
const rgbOf=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
const hexOf=rgb=>'#'+rgb.map(v=>Math.round(v).toString(16).padStart(2,'0')).join('');
function seen(set,name,ground){
  const value=set[name]??name,mix=/^color-mix\(in srgb,\s*var\((--[a-z0-9-]+)\)\s*([\d.]+)%,\s*transparent\)$/.exec(value),raw=/^rgba\(([^)]+)\)$/.exec(value),alias=/^var\((--[a-z0-9-]+)\)$/.exec(value);
  if(alias)return seen(set,alias[1],ground);
  const [rgb,alpha]=mix?[rgbOf(seen(set,mix[1],ground)),mix[2]/100]:raw?[raw[1].split(',').slice(0,3).map(Number),Number(raw[1].split(',')[3])]:[rgbOf(value),1];
  return hexOf(rgb.map((v,i)=>v*alpha+rgbOf(ground)[i]*(1-alpha)));
}
test('every text step and every status word reads at 4.5:1 on each surface it can stand on, in both themes',()=>{
  const weak=[];
  for(const [theme,set] of [['dark',dark],['light',light]]){
    const solid=['--adt-color-bg','--adt-color-frame','--adt-color-surface-float','--adt-color-surface-overlay-solid'].filter(name=>set[name]);
    const check=(text,ground,what)=>{const ratio=contrast(seen(set,text,ground),ground);if(ratio<4.5)weak.push(`${theme} ${text} on ${what}: ${ratio.toFixed(2)}`);};
    for(const surface of solid){
      const ground=seen(set,surface,'#000000');
      for(const text of ['text-1','text-2','text-3','accent','status-ok','status-caution','status-danger','status-info'])check('--adt-color-'+text,ground,surface);
      for(const soft of ['raised','raised-hover','inset'])for(const text of ['text-1','text-2'])check('--adt-color-'+text,seen(set,'--adt-color-surface-'+soft,ground),surface+' '+soft);
      for(const tone of ['ok','caution','danger'])check('--adt-color-status-'+tone,seen(set,`--adt-color-${tone}-soft`,ground),surface+' '+tone+'-soft');
      check('--adt-color-accent',seen(set,'--adt-color-accent-soft',ground),surface+' accent-soft');
    }
    check('--adt-color-on-accent',seen(set,'--adt-color-accent','#000000'),'the blue button');
    check('--adt-color-on-tip',seen(set,'--adt-color-tip','#000000'),'the tip');
  }
  assert.deepEqual(weak,[]);
});

test('corners are four steps: a mark, a control, a card, a panel',()=>{
  assert.deepEqual(['tag','control','card','panel'].map(step=>dark['--adt-radius-'+step]),['6px','10px','14px','16px']);
  const base=read('design_system/base.css');
  assert.doesNotMatch(base,/#[0-9a-fA-F]{3,8}\b|rgba?\(/,'shared parts take colour only from tokens');
  for(const part of ['.adt-btn:hover','.adt-card:hover','.adt-seg button:hover'])assert.ok(new RegExp(part.replace(/[.]/g,'\\.')+'[^{};]*\\{').test(base),`${part} reacts to the pointer`);
});

test('of a few choices only the chosen one stands on a plate: the pointer changes the word',()=>{
  for(const name of ['design_system/base.css','design_system/panels.css','display_settings.css'])
    for(const [rule,body] of read(name).matchAll(/[^{}]*(?:\.adt-seg|\.scene-choices) button:hover[^{}]*\{([^}]*)\}/g))
      assert.doesNotMatch(body,/background:(?!transparent)/,name+' '+rule.slice(0,80));
});

test('the theme is resolved the same way before first paint and in the module',()=>{
  const html=read('index.html');
  const source=html.match(/<script id="theme-early">([\s\S]*?)<\/script>/)?.[1];
  assert.ok(source&&html.indexOf('theme-early')<html.indexOf('tokens.css'),'the theme is set before any stylesheet');
  for(const [stored,prefersLight] of [[null,false],[null,true],['light',false],['dark',true],['bogus',true]]){
    const root={dataset:{}};
    new Function('localStorage','window','matchMedia','document',source)(
      {getItem:key=>(key===THEME_KEY?stored:null)},{matchMedia:true},()=>({matches:prefersLight}),{documentElement:root});
    assert.equal(root.dataset.theme,resolveTheme({stored,prefersLight}),`${stored}/${prefersLight}`);
  }
  const root={dataset:{}},saved=new Map();
  applyTheme('light',{document:{documentElement:root},storage:{setItem:(k,v)=>saved.set(k,v)}});
  assert.equal(root.dataset.theme,'light');assert.equal(saved.get(THEME_KEY),'light');
});

test('no stylesheet writes a colour of the old light theme (--lt-...)',()=>{
  const root=fileURLToPath(web),found=[];
  const walk=dir=>{for(const name of readdirSync(dir)){const path=join(dir,name);
    if(statSync(path).isDirectory())walk(path);
    else if(name.endsWith('.css')&&/var\(--lt-[a-z]+-[0-9a-f]{6,8}/.test(readFileSync(path,'utf8')))found.push(name);}};
  walk(root);
  assert.deepEqual(found,[]);
});

test('flight displays stay dark in either theme',()=>{
  for(const name of ['cockpit_avionics.css','cockpit_console.css','aircraft_camera_panel.css'])
    assert.doesNotMatch(read(name),/var\(--lt-/,`${name} is not re-coloured for the light theme`);
});

test('flight displays have one dark set of their own, the same in both themes, whose words read on its glass over any map',()=>{
  const flight=Object.keys(dark).filter(name=>name.startsWith('--adt-flight-'));
  for(const name of ['--adt-flight-ground','--adt-flight-surface','--adt-flight-surface-strong','--adt-flight-border','--adt-flight-text-1','--adt-flight-text-2',
    '--adt-flight-text-3','--adt-flight-accent','--adt-flight-ok','--adt-flight-caution','--adt-flight-danger','--adt-flight-sky','--adt-flight-earth','--adt-flight-symbol'])
    assert.ok(flight.includes(name),name);
  const lightOwn=block(':root[data-theme="light"]');
  assert.deepEqual(flight.filter(name=>name in lightOwn),[],'the light theme leaves the flight set alone');
  // The glass over the brightest map and the darkest one, and the solid face: every word and status colour at 4.5:1.
  const [r,g,b,a]=dark['--adt-flight-surface'].match(/[\d.]+/g).map(Number);
  const over=ground=>'#'+[r,g,b].map((value,k)=>Math.round(value*a+ground[k]*(1-a)).toString(16).padStart(2,'0')).join('');
  for(const face of [over([255,255,255]),over([0,0,0]),dark['--adt-flight-surface-strong']])
    for(const text of ['--adt-flight-text-1','--adt-flight-text-2','--adt-flight-text-3','--adt-flight-accent','--adt-flight-ok','--adt-flight-caution','--adt-flight-danger','--adt-flight-info']){
      const ratio=contrast(dark[text],face);
      assert.ok(ratio>=4.5,`${text} on ${face} is ${ratio.toFixed(2)}:1`);
    }
  assert.ok(contrast(dark['--adt-flight-accent'],dark['--adt-flight-on-accent'])>=4.5,'flight accent button text');
});

test('the flight displays point the shared tokens at the flight set instead of copying its colours',()=>{
  // The vehicle monitor's map place: no colour of its own at all.
  const monitor=read('domains/uam/live_twinning/vehicle_monitor.css');
  assert.doesNotMatch(monitor,/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  for(const [shared,flight] of [['surface-overlay','surface'],['surface-overlay-solid','surface-strong'],['text-1','text-1'],['text-3','text-3'],['status-ok','ok'],['status-danger','danger'],['field','field']])
    assert.match(monitor,new RegExp(`--adt-color-${shared}:var\\(--adt-flight-${flight}\\)`),shared);
  // Both follow the theme (2026-12-04): the flight set only in the dark theme, the frame's own glass in the light one.
  const monitorDark=monitor.slice(monitor.indexOf(':root:not([data-theme=light]) .vm-body{'));
  assert.match(monitorDark.slice(0,monitorDark.indexOf('}')),/--adt-color-surface-float:var\(--adt-flight-surface\)/);
  // DroneSim names the shared tokens --drs-*: the names stay, the values are the tokens'; the camera's ground stays dark.
  const drone=read('domains/drone/drone_studio.css'),set=drone.slice(drone.indexOf('.drs-studio {'),drone.indexOf('position: relative;',drone.indexOf('.drs-studio {')));
  for(const name of ['glass','glass-solid','raised','border','text-1','text-2','text-3','accent','accent-soft','on-accent','focus','ok','caution','danger','info','idle','shadow'])
    assert.match(set,new RegExp(`--drs-${name}: var\\(--adt-(?:color|shadow)-[a-z0-9-]+\\);`),name);
  assert.match(drone,/\.drs-camera-viewport \{[^}]*background: var\(--adt-flight-ground\)/,'a camera picture lies on the dark ground in both themes');
  assert.doesNotMatch(set.replace(/--drs-shadow-dialog:[^;]*;/,''),/#[0-9a-fA-F]{3,8}\b|rgba?\(/,'no copied colour left in the set');
  // 2026-12-30: what floats over a flight is the page's own panel, so the theme alone decides it; only instruments and pictures are dark.
  assert.doesNotMatch(drone,/--adt-color-[a-z0-9-]+: var\(--adt-flight-/);
  // The cabin display keeps its own glass and brighter status colours; its words, lines and pressed faces are the set's.
  const cabin=read('domains/uam/landing_assist/landing_assist.css');
  for(const [own,flight] of [['line','border'],['text-1','text-1'],['text-2','text-2'],['text-3','text-3'],['press','raised'],['press-strong','raised-hover']])
    assert.match(cabin,new RegExp(`--cd-${own}:var\\(--adt-flight-${flight}\\)`),own);
});

test('the words over the switches of the cockpit are in readable colours on white',()=>{
  for(const [file,parts] of [
    ['cockpit_console.css',['.cockpit-control-context','.cockpit-control-help','.cockpit-input-guide','.cockpit-pick-label','.cockpit-pick-value','.cockpit-control-state']]]){
    const css=read(file),own=css.slice(css.lastIndexOf(':root[data-theme="light"]'));
    for(const part of parts)assert.ok(own.includes(part),`${file} ${part}`);
    const named=[...own.matchAll(/[{;]color:([^;}]+)/g)].map(m=>m[1]);assert.ok(named.length);
    for(const colour of named){
      const token=/^var\((--adt-color-[a-z0-9-]+)\)$/.exec(colour)?.[1];
      assert.ok(token&&contrast(light[token],'#ffffff')>=4.5,`${file} ${colour}`);
    }
  }
});

