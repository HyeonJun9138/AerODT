// `vw` and `vh` that stayed at the folded screen's size after the phone was opened or turned (2026-12-17, the operator's
// iPhone Duo from its home-screen icon): home's cards stood at about half their width in the middle of an empty screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {inWindowUnits,installViewportUnits} from '../../../platform/web/design_system/viewport_units.js';

const web=new URL('../../../platform/web/',import.meta.url);
const VW='var(--adt-window-vw)',VH='var(--adt-window-vh)';

// A declaration block as a rule answers it: its text whole, its declarations by name.
function block(text){
  const held=new Map();
  for(const part of text.split(/;(?![^(]*\))/)){const at=part.indexOf(':');if(at>0)held.set(part.slice(0,at).trim(),part.slice(at+1).trim());}
  const style={writes:0,reads:0,get cssText(){style.reads++;return [...held].map(([name,value])=>`${name}: ${value};`).join(' ');},
    setProperty(name,value,priority){style.writes++;held.set(name,priority?`${value} !important`:value);},get:name=>held.get(name)};
  return style;
}
const rule=(text,...inner)=>({style:block(text),cssRules:inner});
const group=(...inner)=>({cssRules:inner});
const sheet=(...rules)=>({cssRules:rules});

// A window `width` x `height` whose units still say `units`; `resize` is what the browser reports next.
function page({width=867,height=669,units={},sheets=[],shadows=[]}={}){
  const listeners=[],variables=new Map();let observed=[],notify=null;
  const element=()=>({style:{},dataset:{},children:[],attributes:{},append(...nodes){this.children.push(...nodes);},
    setAttribute(name,value){this.attributes[name]=value;},remove(){this.removed=true;}});
  const document={styleSheets:sheets,adoptedStyleSheets:[],documentElement:{...element(),style:{setProperty:(name,value)=>variables.set(name,value)}},
    createElement:element,querySelectorAll:()=>shadows.map(shadowRoot=>({shadowRoot})),
    addEventListener:(type,fn,capture)=>listeners.push({type,fn,capture})};
  // A shadow tree as a work window gets one: its load events stay inside it.
  const Element=class{attachShadow(){const inner=[];return {styleSheets:[],adoptedStyleSheets:[],inner,addEventListener:(type,fn)=>inner.push(fn)};}};
  const window={document,Element,ResizeObserver:class{constructor(fn){notify=fn;}observe(node){observed.push(node);}}};
  const size=node=>{
    const written=/^100([dsl]?)vw$/.exec(node.style.width??'');
    return written?{width:units[written[1]]??width,height:0}:{width,height};
  };
  const report=()=>notify(observed.map(target=>({target,contentRect:size(target)})));
  const fire=target=>{for(const {type,fn} of listeners)if(type==='load')fn({target});};
  return {window,document,variables,listeners,observed:()=>observed,report,fire,
    resize(next){({width=width,height=height}=next);if(next.units)units=next.units;report();}};
}

test('a length in the window\'s units reads as the same share of the window itself',()=>{
  const all=new Set(['']);
  assert.equal(inWindowUnits('27vw',all),`calc(27*${VW})`);
  assert.equal(inWindowUnits('clamp(18px, 4.5vh, 40px)',all),`clamp(18px, calc(4.5*${VH}), 40px)`);
  assert.equal(inWindowUnits('calc(50vw*-1 + -.5vh)',all),`calc(calc(50*${VW})*-1 + calc(-.5*${VH}))`);
  assert.equal(inWindowUnits('0px 10vw 5vh 10vw',all),`0px calc(10*${VW}) calc(5*${VH}) calc(10*${VW})`);
  assert.equal(inWindowUnits('3vmin 4vmax',all),`calc(3*min(${VW},${VH})) calc(4*max(${VW},${VH}))`);
});

test('nothing else is taken for one: names, addresses and the families of units that are right',()=>{
  const all=new Set(['']);
  for(const value of ['var(--card-10vw)','url("art/10vw.png")','a10vh','#10f','100%','12px','min(90%,420px)','100dvh','30svw','5lvh'])
    assert.equal(inWindowUnits(value,all),value,value);
  assert.equal(inWindowUnits('min(100dvh,60vw)',new Set(['d'])),`min(calc(100*${VH}),60vw)`);
});

test('while the units agree with the window no style is read, changed or listened for',()=>{
  const card=rule('width: 27vw'),home=page({sheets:[sheet(card)]});
  installViewportUnits({window:home.window});home.report();
  home.resize({width:669,height:869});home.resize({width:1920,height:1080});
  assert.equal(card.style.reads,0);assert.equal(card.style.writes,0);
  assert.equal(home.variables.size,0);assert.deepEqual(home.listeners,[]);
  // A page's own scroll bar is in `vw` and not in the window: that is how the unit is meant.
  home.resize({width:1903,height:1080,units:{'':1920}});
  assert.equal(card.style.writes,0);
});

test('units left at the folded size are written again from the window, everywhere they are used',()=>{
  const card=rule('width: 27vw; color: red'),nested=rule('gap: 2vh'),inMedia=rule('padding: 0 4vw !important'),step=rule('left: 10vw');
  const tall=rule('height: 100dvh'),plain=rule('width: 420px'),panel=rule('max-width: 36vw'),imported=rule('top: 5vh');
  const home=page({units:{'':466},sheets:[sheet(card,group(inMedia),{cssRules:[step]},rule('color: blue',nested),tall,plain,{styleSheet:sheet(imported)}),
    {get cssRules(){throw new Error('another origin');}}],shadows:[null,{styleSheets:[],adoptedStyleSheets:[sheet(panel)],addEventListener(){}}]});
  installViewportUnits({window:home.window});home.report();
  assert.deepEqual([...home.variables],[['--adt-window-vw','8.67px'],['--adt-window-vh','6.69px']]);
  assert.equal(card.style.get('width'),`calc(27*${VW})`);assert.equal(card.style.get('color'),'red');
  assert.equal(nested.style.get('gap'),`calc(2*${VH})`);
  assert.equal(inMedia.style.get('padding'),`0 calc(4*${VW}) !important`);
  assert.equal(step.style.get('left'),`calc(10*${VW})`);assert.equal(imported.style.get('top'),`calc(5*${VH})`);
  assert.equal(panel.style.get('max-width'),`calc(36*${VW})`,'the work windows\' own copies too');
  assert.equal(tall.style.get('height'),'100dvh','a family that is right is left as it is written');assert.equal(plain.style.writes,0);
});

test('from then on the window is followed, and each sheet that arrives later is written the same way',()=>{
  const card=rule('width: 27vw'),late=rule('width: 52vw'),home=page({units:{'':466},sheets:[sheet(card)]});
  installViewportUnits({window:home.window});home.report();
  const writes=card.style.writes;
  home.resize({width:669,height:869});
  assert.deepEqual([...home.variables.values()],['6.69px','8.69px']);
  home.resize({width:382,height:678,units:{}});
  assert.deepEqual([...home.variables.values()],['3.82px','6.78px'],'also once the units are right again: the rules no longer ask them');
  assert.equal(card.style.writes,writes,'the rules themselves are written once');
  home.fire({sheet:sheet(late)});home.fire({});
  assert.equal(late.style.get('width'),`calc(52*${VW})`);
});

test('a work window opened afterwards gets its sheets written too, also the copies kept from before',async()=>{
  // work_windows.js makes its copies once and gives them to every later window; those made before the phone was
  // turned still say vw, and no window may hold them when the rest is written.
  const kept=rule('max-width: 36vw'),linked=rule('width: 52vw'),home=page({units:{'':466},sheets:[sheet(rule('width: 27vw'))]});
  const native=home.window.Element.prototype.attachShadow;
  installViewportUnits({window:home.window});
  assert.equal(home.window.Element.prototype.attachShadow,native,'untouched while the units are right');
  home.report();
  const tree=new home.window.Element().attachShadow({mode:'open'});tree.adoptedStyleSheets=[sheet(kept)];
  await Promise.resolve();
  assert.equal(kept.style.get('max-width'),`calc(36*${VW})`,'before the window is first drawn');
  for(const fn of tree.inner)fn({target:{sheet:sheet(linked)}});
  assert.equal(linked.style.get('width'),`calc(52*${VW})`);
});

test('units that fall behind only when the phone is turned are caught then',()=>{
  const card=rule('width: 27vw; height: 100dvh'),home=page({width:382,height:678,sheets:[sheet(card)]});
  installViewportUnits({window:home.window});home.report();assert.equal(card.style.writes,0);
  home.resize({width:867,height:669,units:{'':382}});
  assert.equal(card.style.get('width'),`calc(27*${VW})`);assert.equal(card.style.get('height'),'100dvh');
  home.resize({width:669,height:869,units:{'':382,d:867}});
  assert.equal(card.style.get('height'),`calc(100*${VH})`,'a family can fall behind later than another');
});

test('the boxes it measures by are never seen, touched or scrolled to, and a browser without them is left alone',()=>{
  const home=page();installViewportUnits({window:home.window});
  const frame=home.document.documentElement.children[0];
  assert.equal(frame.attributes['aria-hidden'],'true');
  assert.match(frame.style.cssText,/position:fixed;inset:0 var\(--adt-edge-right,0px\) 0 0;/);assert.match(frame.style.cssText,/visibility:hidden;pointer-events:none;contain:strict/);
  assert.deepEqual(frame.children.map(box=>box.style.width),['100vw','100dvw','100svw','100lvw']);
  assert.equal(home.observed().length,5);
  const old=page();delete old.window.ResizeObserver;
  assert.doesNotThrow(()=>installViewportUnits({window:old.window}));assert.deepEqual(old.document.documentElement.children,[]);
  // A family the browser does not know leaves its box without a width.
  const card=rule('height: 100dvh'),partial=page({units:{d:0,s:0,l:0},sheets:[sheet(card)]});
  installViewportUnits({window:partial.window});partial.report();assert.equal(card.style.writes,0);
});

test('every use of the units in the app\'s own styles can be written again, whole',()=>{
  const all=new Set(['','d','s','l']);let uses=0;
  const read=dir=>{for(const entry of readdirSync(dir,{withFileTypes:true})){
    if(entry.isDirectory())read(new URL(`${entry.name}/`,dir));
    else if(entry.name.endsWith('.css')){
      const text=readFileSync(new URL(entry.name,dir),'utf8').replace(/\/\*[\s\S]*?\*\//g,'');
      for(const [declaration] of text.matchAll(/[\w-]+\s*:[^;{}]*?\dv(?:w|h|min|max)\b[^;{}]*/g)){
        uses++;const next=inWindowUnits(declaration.slice(declaration.indexOf(':')+1),all);
        assert.doesNotMatch(next.replace(/var\([^)]*\)/g,''),/\d[dsl]?v(?:w|h|min|max)\b/i,`${entry.name}: ${declaration}`);
        assert.equal(next.split('(').length,next.split(')').length,`${entry.name}: ${declaration}`);
      }
    }
  }};
  read(web);assert.ok(uses>100,`${uses} uses found`);
});

test('the page loads it ahead of the application, and nothing in it waits',()=>{
  const html=readFileSync(new URL('index.html',web),'utf8'),entry=readFileSync(new URL('design_system/viewport_units_entry.js',web),'utf8');
  const at=html.indexOf('<script type="module" id="viewport-units-entry" src="/static/design_system/viewport_units_entry.js"></script>');
  assert.ok(at>0&&at<html.indexOf('id="app-bootstrap"'));
  assert.match(entry,/^installViewportUnits\(\);$/m);assert.doesNotMatch(entry,/\bawait\b/);
});
