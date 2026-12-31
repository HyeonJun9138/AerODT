// The strip of an iPhone Duo's clock beside the page (2026-12-31, the operator's phone, opened, from its home-screen icon): a dark
// empty band of 84 px at the right of every map. Where the phone gives the band, the pictures reach the edge and nothing else does.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {edgeRight,folds,installScreenEdges,pageWidth,stripOf} from '../../../platform/web/design_system/screen_edges.js';

const read=name=>readFileSync(new URL(`../../../${name}`,import.meta.url),'utf8');
const PLAIN='width=device-width,initial-scale=1';

// A phone with a clock at `side`, `strip` px of its screen wide. It gives the page that strip when the page asks to cover, if it `gives`.
function phone({width=951,height=669,side='right',strip=84,gives=true,standalone=true,reads=true}={}){
  const listeners={},timers=[],variables={},dataset={},attributes={content:PLAIN};let told=0;
  const meta={getAttribute:name=>attributes[name],setAttribute(name,value){attributes[name]=value;}};
  const covers=()=>gives&&/viewport-fit=cover/.test(attributes.content);
  const root={dataset,style:{setProperty:(name,value)=>{variables[name]=value;},removeProperty:name=>{delete variables[name];}},append(){},
    get clientWidth(){return window.innerWidth;}};
  const body={get clientWidth(){return window.innerWidth-(parseFloat(variables['--adt-edge-right'])||0);}};
  const window={navigator:{standalone},screen:{width,height,orientation:{angle:0}},Event:class{constructor(type){this.type=type;}},
    get innerWidth(){return width-(covers()||!['left','right'].includes(side)?0:strip);},
    get innerHeight(){return height-(covers()||side!=='top'?0:strip);},
    document:{documentElement:root,body,querySelector:()=>meta,createElement:()=>({style:{},setAttribute(){}})},
    getComputedStyle:()=>{const inset=name=>covers()&&reads&&side===name?`${strip}px`:'0px';return {paddingTop:inset('top'),paddingRight:inset('right'),paddingLeft:inset('left')};},
    addEventListener:(type,fn)=>(listeners[type]??=[]).push(fn),
    dispatchEvent:event=>{if(event.type==='resize')told++;for(const fn of listeners[event.type]??[])fn(event);},
    setTimeout:fn=>timers.push(fn),clearTimeout:id=>{timers[id-1]=null;}};
  const settle=()=>{for(let turn=0;turn<5;turn++)for(const fn of timers.splice(0))fn?.();};
  return {window,dataset,variables,get content(){return attributes.content;},get told(){return told;},settle,
    turn(next){({width=width,height=height,side=side}=next);window.screen={width,height,orientation:{angle:next.angle??0}};
      window.dispatchEvent({type:'resize'});settle();}};
}

// The page beside the clock of the outer screen, 382 x 678, is as long as any phone: there the screen itself is asked (`look`).
test('only a small, nearly square screen is a folding phone',()=>{
  for(const [w,h] of [[867,669],[951,669],[669,951],[466,678],[594,466]])assert.equal(folds(w,h),true,`${w}x${h}`);
  for(const [w,h] of [[390,844],[844,390],[430,932],[820,1180],[744,1133],[1180,820],[1920,1080],[0,0]])assert.equal(folds(w,h),false,`${w}x${h}`);
});

test('a strip at the right is taken; a clock at the top or the left sends the page back to its safe area',()=>{
  assert.equal(stripOf({right:84}),84);
  assert.equal(stripOf({}),0,'nothing was given');
  assert.equal(stripOf({},84),84,'the page became wider and the phone names no inset');
  assert.equal(stripOf({right:12}),0,'a rounded corner is no strip');
  assert.equal(stripOf({right:320}),0,'nor is a second window');
  assert.equal(stripOf({top:59}),null);assert.equal(stripOf({left:84}),null);assert.equal(stripOf({top:59,right:84}),null);
});

test('an open phone gives its strip: the page keeps clear of it and is told once',()=>{
  const p=phone();const edges=installScreenEdges({window:p.window});p.settle();
  assert.equal(edges.strip,84);assert.equal(p.dataset.edge,'right');assert.equal(p.variables['--adt-edge-right'],'84px');
  assert.match(p.content,/^width=device-width,initial-scale=1,viewport-fit=cover,minimum-scale=1$/);
  assert.equal(p.told,1);assert.equal(pageWidth(p.window),867,'what is placed keeps to the width it had');assert.equal(edgeRight(p.window),84);
});

test('the strip is known by the width that was gained where the phone names no inset',()=>{
  const p=phone({reads:false}),edges=installScreenEdges({window:p.window});p.settle();
  assert.equal(edges.strip,84);
});

test('a phone that keeps its strip leaves the page as it was',()=>{
  const p=phone({gives:false}),edges=installScreenEdges({window:p.window});p.settle();
  assert.equal(edges.strip,0);assert.equal(p.dataset.edge,undefined);assert.deepEqual(p.variables,{});assert.equal(p.told,0);
  assert.equal(pageWidth(p.window),867);assert.equal(edgeRight(p.window),0);
});

test('turned until the clock stands at the top the page goes back, and turned again it takes the strip again',()=>{
  const p=phone(),edges=installScreenEdges({window:p.window});p.settle();
  p.turn({width:669,height:951,side:'top',angle:90});
  assert.equal(edges.strip,0);assert.equal(p.dataset.edge,undefined);assert.equal(p.content,PLAIN);
  p.turn({width:951,height:669,side:'right',angle:0});
  assert.equal(edges.strip,84);assert.equal(p.dataset.edge,'right');
});

test('folded, the outer screen has its own strip',()=>{
  const p=phone(),edges=installScreenEdges({window:p.window});p.settle();
  p.turn({width:466,height:678,side:'right'});
  assert.equal(edges.strip,84);assert.equal(pageWidth(p.window),382);
});

test('a tab of the browser and every other device are never asked',()=>{
  for(const shape of [{standalone:false},{width:390,height:844,side:'top',strip:59},{width:1180,height:820,side:'top',strip:24}]){
    const p=phone(shape);installScreenEdges({window:p.window});p.settle();
    assert.equal(p.content,PLAIN);assert.equal(p.dataset.edge,undefined);assert.equal(p.told,0);
  }
  assert.equal(pageWidth({innerWidth:1920}),1920);assert.equal(edgeRight({innerWidth:1920}),0);assert.equal(edgeRight(undefined),0);
});

test('the body keeps clear of the strip and the clock stands on the frame; only pictures go on to the edge',()=>{
  const base=read('platform/web/design_system/base.css');
  assert.match(base,/:root\[data-edge="right"\]\{[^}]*\n\s*& body\{position:relative;width:calc\(100% - var\(--adt-edge-right\)\);height:100dvh;transform:translate\(0\)\}/);
  for(const [file,part] of [['platform/web/shell/frame.css','#globe'],['solutions/aam/flight_simulation/ui/mission/mission.css','.ms-map'],
    ['solutions/aam/flight_simulation/ui/drone_studio.css','.drs-world'],['solutions/aam/integrated_operations/ui/vertiport_studio/design_page.css','.dp-layer'],
    ['solutions/aam/integrated_operations/ui/comm_studio/comm_studio.css','.cs-map'],['solutions/cinema/studio/ui/model_gallery.css','.mg-scene']]){
    const css=read(file);assert.ok(css.includes('[data-edge="right"]')&&css.includes(part)&&css.includes('--adt-edge-right'),file);
  }
  assert.match(read('platform/web/design_system/viewport_units_entry.js'),/installScreenEdges\(\);\s*installViewportUnits\(\);/);
});

test('the bar of 임무 생성 has two rows where one row would break its words, and rows of their own on a phone',()=>{
  const css=read('solutions/aam/flight_simulation/ui/mission/mission.css');
  assert.match(css,/\.ms-stage\{[^}]*container:mission\/inline-size/);
  assert.match(css,/@container mission \(min-width:1140px\)/);assert.match(css,/@container mission \(max-width:1139px\)/);
  assert.match(css,/\.ms-field\[data-field="conditions"\]\{flex:0 0 auto\}/,'the speed and bearing do not run under the start button');
  assert.match(read('solutions/aam/flight_simulation/ui/mission/mission_page.js'), /this\.stage\.clientWidth < 1140/);
  assert.match(css,/@media\(max-width:640px\),\(max-width:860px\) and \(max-height:500px\)\{\s+\.ms\{padding:0/);
});
