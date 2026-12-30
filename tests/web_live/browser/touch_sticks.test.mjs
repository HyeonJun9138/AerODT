import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fakeDocument} from './fake_dom.mjs';
import {prefersTouch,stickPosition,stickMark,HOVER_MARKS,WING_MARKS,TouchSticks} from '../../../platform/web/shell/touch_sticks.js';

const read=path=>readFileSync(new URL('../../../'+path,import.meta.url),'utf8');

test('the primary pointer selects touch even on a wide tablet, not on a narrow mouse window',()=>{
  const device=(pointer,maxTouchPoints)=>({navigator:{maxTouchPoints}, matchMedia:q=>({matches:q==='(pointer: '+pointer+')'})});
  assert.ok(prefersTouch(device('coarse',5)));
  assert.ok(prefersTouch({navigator:{maxTouchPoints:2}}));
  assert.equal(prefersTouch(device('fine',10)),false);
  assert.equal(prefersTouch({innerWidth:320}),false);
  assert.equal(prefersTouch(null),false);
});

test('thumb travel has a dead centre, a progressive throw and a circular stop',()=>{
  assert.deepEqual(stickPosition(2,2,60),{x:0,y:0});
  assert.deepEqual(stickPosition(NaN,3,19),{x:0,y:0});
  const rim=stickPosition(48,64,40);
  assert.ok(Math.abs(rim.x-.6)<1e-9 && Math.abs(rim.y-.8)<1e-9);
  const {x}=stickPosition(30,0,60);
  assert.ok(x>.2 && x<.5);
});

test('vertical assistance catches thumb drift on both discs, tapering off before diagonal travel',()=>{
  const at=(angle,sign=1,r=90)=>stickPosition(Math.sin(angle*Math.PI/180)*r,sign*Math.cos(angle*Math.PI/180)*r,r);
  for(const sign of [-1,1])for(const side of [-1,1]){
    assert.equal(at(side*8,sign).x,0);
    assert.equal(Math.sign(at(side*8,sign).y),sign);
    let last=0;
    for(let n=0;n<=450;n++){
      const angle=n/10,p=at(side*angle,sign);
      assert.ok(Math.abs(p.x)>=last-1e-9 && Math.abs(p.x)-last<.006);
      assert.ok(Math.abs(Math.hypot(p.x,p.y)-1)<1e-8);
      last=Math.abs(p.x);
    }
    assert.ok(Math.abs(at(side*14,sign).x)>0 && Math.abs(at(side*14,sign).x)<.23);
    for(const angle of [25,45,87,90])assert.ok(Math.abs(at(side*angle,sign).x-side*Math.sin(angle*Math.PI/180))<1e-9);
  }
  const {a,b,controls,sent}=setup();controls.enable(true);
  a.onpointerdown(finger(1,54,12));b.onpointerdown(finger(2,246,88));
  const axes=sent.at(-1);assert.equal(axes.lx,0);assert.equal(axes.rx,0);
  assert.ok(axes.ly>0 && axes.ry<0);
  b.onpointermove(finger(2,270,70));assert.ok(sent.at(-1).rx>.2);
  controls.destroy();
});

function setup(){
  const events=new Map(),sent=[];
  const target={addEventListener:(k,f)=>events.set(k,f), removeEventListener:(k,f)=>{if(events.get(k)===f)events.delete(k);}};
  const document={...fakeDocument,...target};
  const controls=new TouchSticks({document,target,label:'test',onChange:v=>sent.push(v)});
  controls.describe(['up','down','left','right','power'],['up','down','left','right','move']);
  const [a,b]=controls.pads.map(({disc},i)=>{
    disc.getBoundingClientRect=()=>({left:i*200,top:0,width:100,height:100});
    disc.setPointerCapture=id=>{disc.holds=id;};
    disc.hasPointerCapture=id=>disc.holds===id;
    disc.releasePointerCapture=()=>{disc.holds=null;};
    return disc;
  });
  return {a,b,controls,events,sent,document};
}
const finger=(id,x,y)=>({button:0,buttons:1,pointerId:id,clientX:x,clientY:y,preventDefault(){},stopPropagation(){}});

test('stale movement is not replayed, but release at the window always clears the correct finger',()=>{
  const {a,b,controls,events,sent}=setup();
  controls.target.performance={now:()=>1000};
  controls.enable(true);
  a.onpointerdown({...finger(1,50,11),timeStamp:990});
  b.onpointerdown({...finger(2,280,50),timeStamp:990});
  b.onpointermove({...finger(2,208,50),timeStamp:150});
  assert.ok(sent.at(-1).rx>0);
  events.get('pointerup')({...finger(2),timeStamp:170});
  assert.equal(sent.at(-1).rx,0);assert.ok(sent.at(-1).ly>0);
  const mark=sent.length;
  b.onpointerup(finger(2));assert.equal(sent.length,mark);
  a.onpointercancel(finger(1));assert.equal(sent.at(-1),null);
  b.onpointerdown({...finger(3,210,50),timeStamp:310});
  assert.equal(sent.at(-1),null);
  controls.destroy();
});

test('after a frozen frame only a finger still captured after input dispatch can resume',()=>{
  const {b,controls,sent}=setup(),frames=[];
  let now=10;
  controls.target.performance={now:()=>now};
  controls.target.requestAnimationFrame=fn=>frames.push(fn);
  controls.enable(true);
  b.onpointerdown(finger(1,280,50));
  for(let i=0;i<6;i++){now+=90;assert.ok(controls.confirm());}
  now+=220;
  assert.equal(controls.confirm(),false);
  const n=sent.length;
  const draw=dt=>{now+=dt;frames.shift()();};
  draw(34);draw(34);assert.equal(sent.length,n);
  draw(80);draw(48);assert.equal(sent.length,n+1);assert.ok(sent.at(-1).rx>0);
  now+=820;
  assert.equal(controls.confirm(),false);
  draw(38);draw(38);
  b.onpointerup(finger(1));
  draw(160);
  assert.equal(sent.at(-1),null);assert.equal(sent.length,n+2);
  controls.destroy();
});

test('a late first press is verified before a stationary thumb is accepted and cannot survive release',()=>{
  const {a,controls,sent}=setup(),frames=[];
  let now=300;
  controls.target.performance={now:()=>now};
  controls.target.requestAnimationFrame=fn=>frames.push(fn);
  controls.enable(true);
  const recover=()=>{for(let i=0;i<3;i++){now+=72;for(const frame of frames.splice(0))frame();}};
  a.onpointerdown({...finger(1,50,11),timeStamp:50});
  assert.equal(sent.length,0);
  recover();assert.ok(sent.at(-1)?.ly>0);
  a.onpointerup(finger(1));
  a.onpointerdown({...finger(2,50,11),timeStamp:130});
  a.onpointerup(finger(2));
  recover();assert.equal(sent.at(-1),null);
  controls.destroy();
});

test('two releases behind a slow frame cannot re-arm the other hand between pointerups',()=>{
  const {a,b,controls,sent}=setup(),frames=[];
  let now=0;
  controls.target.performance={now:()=>now};
  controls.target.requestAnimationFrame=fn=>frames.push(fn);
  controls.enable(true);
  a.onpointerdown(finger(1,50,11));b.onpointerdown(finger(2,280,50));
  const before=sent.length;
  now+=800;
  b.onpointerup(finger(2));a.onpointerup(finger(1));
  for(const draw of frames.splice(0))draw();
  assert.ok(sent.slice(before).every(value=>value===null));
  controls.destroy();
});

test('independent captures ignore extra fingers and late cancellation, retaining the other hand',()=>{
  const {a,b,controls,sent}=setup();
  a.onpointerdown(finger(1,50,10));assert.equal(sent.length,0);
  controls.enable(true);
  a.onpointerdown(finger(1,50,10));
  b.onpointerdown(finger(2,290,50));
  const both=sent.at(-1);assert.equal(both.ly,1);assert.equal(both.rx,1);
  a.onpointerdown(finger(3,10,25));a.onpointermove(finger(3,25,10));a.onpointerup(finger(3));
  assert.equal(sent.at(-1),both);
  a.onlostpointercapture(finger(1));assert.equal(sent.at(-1).ly,0);
  assert.equal(sent.at(-1).rx,1);
  a.onpointerdown(finger(4,35,50));a.onpointercancel(finger(1));assert.ok(sent.at(-1).lx<0);
  a.onpointercancel(finger(4));b.onpointerup(finger(2));assert.equal(sent.at(-1),null);
  controls.destroy();
});

test('block, focus loss, rotation, tab switch and disposal release both hands atomically',()=>{
  for(const event of ['blur','orientationchange','pagehide','resize','visibilitychange','disable','destroy']){
    const {a,b,controls,sent,document,events}=setup();
    controls.enable(true);
    a.onpointerdown(finger(11,85,50));b.onpointerdown(finger(42,250,87));
    if(event==='disable')controls.enable(false);
    else if(event==='destroy')controls.destroy();
    else {document.hidden=true;events.get(event)();}
    a.onpointermove(finger(11,75,65));b.onpointermove(finger(42,250,90));
    assert.equal(sent.length,3);assert.equal(sent.at(-1),null);
    assert.ok(!a.holds&&!b.holds);
    controls.destroy();assert.equal(events.size,0);
  }
});

// 2026-12-16 user: "둘 다 원이라서", then "고정익 모드랑 멀티로터 모드가 같나". The two discs were alike, a ring of
// ticks and cross hairs, and what a push did was only in the small name above each. Now each disc carries what its
// pushes do to the aircraft, and they change with how it flies.
const TOWARD=['up','down','left','right'];
const SHAPES={chevron:'M-8 4 0 -4 8 4',more:'M-6 0H6M0 -6V6',less:'M-6 0H6'};
const drawn=pad=>pad.marks.map(path=>[path.getAttribute('data-toward'),path.getAttribute('d'),path.getAttribute('transform')]);
// Where a drawing's corners fall on the disc's field of 100 by 100, after its transform.
function corners({d,transform}){
  const numbers=d.replace(/A37 37 0 0 [01] /g,' ').replace(/H(-?\d+)/g,' $1 0 ').replace(/V(-?\d+)/g,' 0 $1 ').match(/-?\d+(\.\d+)?/g).map(Number);
  const [,x='0',y='0']=transform.match(/translate\((-?[\d.]+) (-?[\d.]+)\)/)??[];
  const turn=Number(transform.match(/rotate\((\d+)\)/)?.[1]??0)*Math.PI/180;
  const points=[];
  for(let index=0;index<numbers.length;index+=2){
    const [px,py]=[numbers[index],numbers[index+1]];
    points.push([Number(x)+px*Math.cos(turn)-py*Math.sin(turn),Number(y)+px*Math.sin(turn)+py*Math.cos(turn)]);
  }
  return points;
}

test('hovering, the two discs read apart: the left one climbs, descends and turns, the right one goes four ways',()=>{
  const {controls}=setup();
  for(const {disc} of controls.pads){
    const marks=disc.querySelector('.touch-stick__marks');
    assert.equal(marks.getAttribute('aria-hidden'),'true','a drawing of the names the discs already carry');
    assert.equal(marks.getAttribute('viewBox'),'0 0 100 100');
    assert.deepEqual(marks.children.map(path=>path.getAttribute('data-toward')),TOWARD);
  }
  // Until a room says otherwise the discs are a hovering drone's.
  assert.deepEqual([...HOVER_MARKS.map(side=>[...side])],[['up','down','turn-left','turn-right'],['up','down','left','right']]);
  const [left,right]=controls.pads.map(drawn);
  assert.deepEqual(left.map(([,d])=>/A37 37 /.test(d)),[false,false,true,true],'up and down are pushes, the sides turn (yaw)');
  assert.deepEqual(right.map(([,d])=>d),Array(4).fill(SHAPES.chevron),'four chevrons');
  assert.deepEqual(right.map(([,,transform])=>transform),['translate(50 15) rotate(0)','translate(50 85) rotate(180)','translate(15 50) rotate(270)','translate(85 50) rotate(90)'],
    'each points the way the aircraft goes');
  assert.notDeepEqual(left,right);
  // A turn to the right is the turn to the left, mirrored, each with its tip at the foot.
  const [ccw,cw]=[stickMark('left','turn-left'),stickMark('right','turn-right')];
  assert.match(ccw.d,/A37 37 0 0 0 /);assert.match(cw.d,/A37 37 0 0 1 /);
  const [here,there]=[corners(ccw),corners(cw)];
  assert.equal(here.length,there.length);
  for(const [index,[x,y]] of here.entries()){assert.ok(Math.abs(x+there[index][0]-100)<1e-9);assert.equal(y,there[index][1]);}
  // A turn is drawn only at the side it turns to; an unknown word draws nothing.
  assert.equal(stickMark('left','turn-right'),null);assert.equal(stickMark('up','turn-left'),null);
  assert.equal(stickMark('up','spin'),null);assert.equal(stickMark('middle','up'),null);assert.equal(stickMark('up',undefined),null);
  controls.destroy();
});

test('wingborne the same hands show other things: the left one more and less power, and the right one the nose going down when it is pushed up',()=>{
  const {controls}=setup();
  assert.deepEqual([...WING_MARKS.map(side=>[...side])],[['more','less','turn-left','turn-right'],['down','up','left','right']]);
  const hovering=controls.pads.map(drawn);
  controls.mark(...WING_MARKS);
  const [left,right]=controls.pads.map(drawn);
  assert.deepEqual(left.slice(0,2),[['up',SHAPES.more,'translate(50 15)'],['down',SHAPES.less,'translate(50 85)']],'a plus above, a minus below');
  assert.deepEqual(left.slice(2),hovering[0].slice(2),'the sides still turn it');
  // Pushed up, the nose goes down: the chevron at the top points down, the one at the foot up.
  assert.deepEqual(right.slice(0,2),[['up',SHAPES.chevron,'translate(50 15) rotate(180)'],['down',SHAPES.chevron,'translate(50 85) rotate(0)']]);
  assert.deepEqual(right.slice(2),hovering[1].slice(2));
  assert.notDeepEqual(left,hovering[0]);assert.notDeepEqual(right,hovering[1]);
  // Back to hovering, and a side with nothing to say is left empty.
  controls.mark(...HOVER_MARKS);assert.deepEqual(controls.pads.map(drawn),hovering);
  controls.mark(['up'],null);
  assert.deepEqual(controls.pads.map(pad=>drawn(pad).map(([,d])=>d)),[[SHAPES.chevron,'','',''],['','','','']]);
  // Every drawing stays inside the disc and leaves the thumb's rest in the middle free.
  const words=['up','down','left','right','turn-left','turn-right','more','less'];
  for(const toward of TOWARD)for(const does of words){
    const drawing=stickMark(toward,does);
    if(!drawing)continue;
    for(const [x,y] of corners(drawing)){
      const reach=Math.hypot(x-50,y-50);
      assert.ok(reach<46&&reach>25,`${toward} ${does}: ${reach.toFixed(1)}`);
    }
  }
  controls.destroy();
});

test('the rooms and the map say what the hands do as the aircraft changes: hovering, then wingborne',()=>{
  const room=read('solutions/aam/flight_simulation/ui/drone_studio.js');
  assert.match(room,/import \{TouchSticks, prefersTouch, HOVER_MARKS, WING_MARKS\} from '\.\.\/\.\.\/\.\.\/\.\.\/platform\/web\/shell\/touch_sticks\.js';/);
  assert.match(room,/const TAXI_MARKS = \[HOVER_MARKS\[0\],HOVER_MARKS\[0\]\];/,'either hand drives and turns on deck');
  assert.match(room,/const PILOT_MARKS = \{taxi:TAXI_MARKS, hover:HOVER_MARKS, cruise:WING_MARKS, vdtCruise:WING_MARKS, fixed:WING_MARKS, runway:WING_MARKS\};/);
  assert.match(room,/this\.sticks\.describe\(\.\.\.labels\);\s+this\.sticks\.mark\(\.\.\.PILOT_MARKS\[guide\]\);/,'with the names, whenever the guide changes');
  // Every guide the room names its pushes for has its marks.
  const guides=room.match(/const PILOT_GUIDES = \{([\s\S]*?)\n\};/)[1].match(/^  (\w+):/gm).map(line=>line.trim().slice(0,-1));
  const marked=room.match(/const PILOT_MARKS = \{(.*)\};/)[1].split(',').map(part=>part.trim().split(':')[0]);
  assert.deepEqual(guides.sort(),marked.sort());
  const cockpit=read('solutions/aam/integrated_operations/ui/cockpit/manual_flight_panel.js');
  assert.match(cockpit,/import \{TouchSticks, prefersTouch, HOVER_MARKS, WING_MARKS\} from '\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/platform\/web\/shell\/touch_sticks\.js';/);
  assert.match(cockpit,/'전후와 좌우'\]\],marks:HOVER_MARKS\}/);assert.match(cockpit,/'피치와 롤'\]\],marks:WING_MARKS\}/);
});

test('the mark the thumb is pushed towards lights, with the word above saying the same, and both rest when it is let go',()=>{
  const {a,b,controls}=setup();
  controls.enable(true);
  assert.equal(a.getAttribute('data-toward'),null);
  a.onpointerdown(finger(1,50,10));
  assert.equal(a.getAttribute('data-toward'),'up');assert.equal(controls.pads[0].name.textContent,'up');
  a.onpointermove(finger(1,15,55));
  assert.equal(a.getAttribute('data-toward'),'left');assert.equal(controls.pads[0].name.textContent,'left');
  b.onpointerdown(finger(2,290,52));
  assert.equal(b.getAttribute('data-toward'),'right');assert.equal(a.getAttribute('data-toward'),'left','each hand its own');
  a.onpointerup(finger(1));
  assert.equal(a.getAttribute('data-toward'),null);assert.equal(controls.pads[0].name.textContent,'power');
  controls.cancel();assert.equal(b.getAttribute('data-toward'),null);
  // A room that has not named the pushes yet still gets the marks lit.
  const bare=new TouchSticks({document:{...fakeDocument,addEventListener(){},removeEventListener(){}},target:{},label:'bare',onChange(){}});
  const disc=bare.pads[0].disc;
  disc.getBoundingClientRect=()=>({left:0,top:0,width:100,height:100});disc.setPointerCapture=()=>{};disc.hasPointerCapture=()=>false;
  bare.enable(true);disc.onpointerdown(finger(5,50,90));
  assert.equal(disc.getAttribute('data-toward'),'down');
  controls.destroy();bare.destroy();
});

test('a plain disc with its marks: no ring of ticks, no cross hairs, and the words above without a middle dot',()=>{
  const css=read('platform/web/shell/touch_sticks.css');
  assert.ok(!/repeating-conic-gradient|touch-stick__disc::before/.test(css),'the ring of ticks read as a compass');
  assert.ok(!/linear-gradient/.test(css),'no cross hairs');
  assert.match(css,/\.touch-stick__marks path \{\s+fill: none;\s+stroke: var\(--adt-flight-text-2\);\s+stroke-width: 2\.5px;/);
  assert.match(css,/vector-effect: non-scaling-stroke;/,'the same weight of line on a small phone and a tablet');
  for(const toward of ['up','down','left','right'])
    assert.ok(css.includes(`.touch-stick__disc[data-toward="${toward}"] path[data-toward="${toward}"]`),toward);
  assert.match(css,/path\[data-toward="right"\] \{ stroke: var\(--adt-flight-focus\); \}/);
  // The marks are under the thumb in the disc, and take no press of their own.
  assert.match(css,/\.touch-stick__marks \{[^}]*pointer-events: none;/);
  assert.match(read('platform/web/shell/touch_sticks.js'),/\},marks,thumb\);/);
  const cockpit=read('solutions/aam/integrated_operations/ui/cockpit/manual_flight_panel.js');
  assert.match(cockpit,/'왼쪽 회전','오른쪽 회전','출력과 회전'\]/);assert.match(cockpit,/'왼쪽 기울임','오른쪽 기울임','피치와 롤'\]/);
  const words=cockpit.match(/const STICKS=\{[\s\S]*?\n\};/)[0];
  assert.ok(words.length>40&&!words.includes('·'),'no middle dot between words');
});
