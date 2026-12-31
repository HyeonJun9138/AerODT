import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {LOW_CLOUDS_STAGE,LOW_SCALE,LowClouds,heapsTop,lightOf,lowCloudFade,lowKind,scrapRim} from '../../../visualization/web/low_clouds.js';
import {WorldLayers} from '../../../visualization/web/world_layers.js';
import {HEAP_STEPS,LOW_HEAPS_SHADER,LOW_LAY_SHADER,LOW_MARCH_SHADER,LOW_PLATES,LOW_SMOOTH_SHADER,LOW_STEPS} from '../../../visualization/web/low_clouds_shader.js';
import {SCRAPS,SHEET,WISPS,coarseScraps,unpackScraps} from '../../../visualization/web/low_clouds_volume.js';
import {ATMOSPHERE_SHADER,ATMOSPHERE_STAGE} from '../../../visualization/web/atmosphere_pass.js';
import {LOW_CLOUDS,SCENE_WEATHER,lookParameters} from '../../../visualization/web/scene_look.js';
import {mixLooks} from '../../../visualization/web/weather_change.js';

const look=(weather,more={})=>lookParameters({style:'realistic',time:'noon',weather,...more});

test('only bad weather brings clouds down to where aircraft fly',()=>{
  for(const weather of ['clear','fair','broken','haze']){
    const {low}=look(weather).cloud;
    assert.equal(lowKind(low).share,0,weather);
  }
  for(const weather of ['rain','snow','cloudy','fog'])assert.equal(lowKind(look(weather).cloud.low).share,1,weather);
  for(const weather of Object.keys(LOW_CLOUDS))for(const value of Object.values(LOW_CLOUDS[weather]))assert.ok(Number.isFinite(value));
});

test('the air over the decks and near the ground stays clear: only a fog comes down to it',()=>{
  for(const weather of Object.keys(SCENE_WEATHER))for(const ceiling of [undefined,250,300,450,900,2500]){
    const {cloud}=look(weather,{ceiling});
    if(cloud.low.share>0)assert.ok(cloud.low.base>=215,`${weather} ${ceiling}`);
    if(cloud.near>0)assert.ok(cloud.base>=250);
    assert.equal(cloud.low.fog>0,weather==='fog');
  }
});

test('the height a person gives the cloud is where it is met',()=>{
  // A sheet: the lower it hangs the more of the way lies in it, but never so much that a flight sees nothing for long.
  const shares=[900,700,500,400,300,250].map(ceiling=>look('rain',{ceiling}).cloud.low.share);
  assert.ok(shares.every((share,i)=>i===0||share>=shares[i-1]),shares.join());
  assert.ok(shares.at(-1)>.4&&shares.at(-1)<=.46,'measured along level flights: past this one sees nothing for half a minute');
  // The closed deck above it is painted, and is never painted where an eye could stand in it.
  assert.ok(look('rain',{ceiling:300}).cloud.base>=750);
  // Lifted it takes its scraps along, clear of the routes.
  assert.ok(look('rain',{ceiling:2000}).cloud.low.base>800);
  // Heaps stand in the air as soon as they hang within reach, and only then.
  const {cloud:near}=look('broken',{ceiling:500}),{cloud:far}=look('broken',{ceiling:1500});
  assert.deepEqual([near.base,near.low.heaps,near.near>0],[500,1,true]);
  assert.deepEqual([far.base,far.low.heaps,far.near],[1500,0,0]);
});

test('one goes before the other comes when the weather changes',()=>{
  const from=look('rain'),to=look('fair',{ceiling:400}),seen=[];
  for(let i=0;i<=20;i++)seen.push(lowKind(mixLooks(from,to,i/20).cloud.low));
  assert.equal(seen[0].kind,'scraps');assert.equal(seen.at(-1).kind,'heaps');
  assert.deepEqual([seen[0].share,seen.at(-1).share],[1,1]);
  const turn=seen.findIndex(({kind})=>kind==='heaps');
  assert.ok(seen[turn-1].share<.03&&seen[turn].share<.03,'nothing is swapped while it can be seen');
});

test('from the height of a map nothing of them is left',()=>{
  for(const top of [170,620,heapsTop(500)]){
    assert.equal(lowCloudFade(100,top),1);
    assert.equal(lowCloudFade(top+250,top),1);
    assert.equal(lowCloudFade(top+700,top),0);
  }
  assert.equal(lowCloudFade(2100,1900),0,'nor above two kilometres, whatever hangs there');
});

test('the skin of the scraps moves out with the share of a way that lies in cloud',()=>{
  let last=-Infinity;
  for(let share=0;share<=1;share+=.02){const rim=scrapRim(share);assert.ok(rim>=last);last=rim;}
  assert.equal(scrapRim(.238),0);
  assert.equal(scrapRim(NaN),scrapRim(0));
  assert.ok(scrapRim(9)<=120);
});

test('the light of a colour gives that colour back through the film of the sky',()=>{
  for(const c of [.05,.3,.68,.9])assert.ok(Math.abs((1-Math.exp(-lightOf([c])[0]))**.4545-c)<1e-3);
});

test('the grey picture unpacks into the two cubes, for a phone with every second cell',()=>{
  const {width,height}=SHEET,pixels=new Uint8Array(width*height*4);
  const at=(x,y,value)=>{pixels[(y*width+x)*4]=value;};
  const {cells,layers}=SCRAPS,across=width/cells,rows=layers/across*cells;
  // The second layer of each of the first two cubes, cell (3, 5).
  at(cells+3,5,77);at(cells+3,rows+5,201);
  const whole=unpackScraps(pixels,{}),half=unpackScraps(pixels,{half:true});
  assert.equal(whole.scraps.bytes.length,cells*cells*layers*2);
  assert.equal(whole.wisps.bytes.length,WISPS.cells**3*2);
  const i=((1*cells+5)*cells+3)*2;
  assert.deepEqual([...whole.scraps.bytes.slice(i,i+2)],[77,201]);
  assert.equal(half.scraps.bytes.length*4,whole.scraps.bytes.length);
});

const FAMILY={march:LOW_MARCH_SHADER,heaps:LOW_HEAPS_SHADER,soft:LOW_SMOOTH_SHADER,lay:LOW_LAY_SHADER};
test('the programs read without asking for a slope and walk only so far',()=>{
  for(const [name,text] of Object.entries(FAMILY)){
    const code=text.replace(/\/\/.*$/gm,'');
    assert.doesNotMatch(code.replace(/textureLod|textureSize|texelFetch/g,''),/\btexture\s*\(|dFdx|dFdy|fwidth/,name);
    assert.equal((code.match(/void main\(/g)??[]).length,1,name);
  }
  assert.ok(LOW_STEPS<=80&&HEAP_STEPS<=72);
});
test('the air before the clouds is the air of the finished picture',()=>{
  for(const name of ['float opticalDepth','vec3 throughAir','vec3 cityDome']){
    const body=text=>text.slice(text.indexOf(name),text.indexOf('}',text.indexOf(name))+1).replace(/\s+/g,' ');
    assert.ok(body(ATMOSPHERE_SHADER).length>40);
    assert.equal(body(LOW_SMOOTH_SHADER),body(ATMOSPHERE_SHADER),name);
  }
});

// ---- the engine, as far as this needs it ------------------------------------------------------------------
class Three{constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
  static clone(a,r=new Three()){r.x=a.x;r.y=a.y;r.z=a.z;return r;}
  static subtract(a,b,r){r.x=a.x-b.x;r.y=a.y-b.y;r.z=a.z-b.z;return r;}
  static dot(a,b){return a.x*b.x+a.y*b.y+a.z*b.z;}}
class Four{constructor(x=0,y=0,z=0,w=0){Object.assign(this,{x,y,z,w});}}
class Two{constructor(){this.x=this.y=0;}}
function engine({small=false,webgl2=true}={}){
  const made=[],list=[],air={name:ATMOSPHERE_STAGE};
  list.push(air);
  const stages={get length(){return list.length;},get:i=>list[i],add(s){list.push(s);return s;},remove(s){list.splice(list.indexOf(s),1);}};
  const scene={context:{webgl2,colorBufferHalfFloat:true,defaultTexture:{}},postProcessStages:stages,logarithmicDepthBuffer:true,drawingBufferHeight:900,
    camera:{positionWC:new Three(),frustum:{fovy:.8}},globe:{getHeight:()=>scene.ground},ground:40,requestRender(){}};
  class Stage{constructor(o){Object.assign(this,o,{enabled:true});made.push(this);}}
  const C={Cartesian2:Two,Cartesian3:Three,Cartesian4:Four,Texture3D:class{destroy(){this.gone=true;}},PostProcessStage:Stage,PostProcessStageComposite:Stage,
    ShaderSource:class{constructor(o){Object.assign(this,o);}},PixelDatatype:{HALF_FLOAT:1,UNSIGNED_BYTE:2},PixelFormat:{RGBA:1}};
  const values={east:new Three(1,0,0),north:new Three(0,1,0),sun:new Three(0,0,1),haze:new Four(),cloud:new Four(),grade:new Three(),view:new Four(0,0,0,1)};
  const dome={uniforms:Object.fromEntries(['u_skyDome','u_domeWayA','u_domeWayB','u_domeShell','u_domeSize','u_domeLight','u_skyLit','u_skyShade','u_airTint'].map(k=>[k,()=>0])),
    values:{lit:new Three(1,1,1),shade:new Three(.3,.3,.3)},heaps:null,heapPlace:eye=>({x:eye.x,y:eye.y,creep:[0,0]})};
  const frame={stage:ATMOSPHERE_STAGE,values,dome,fade:()=>1,groundKept:()=>false,groundDepth:()=>({}),front:()=>null};
  const low=new LowClouds(C,scene,frame,{small});
  low.volume={ready:true,scraps:{destroy(){}},wisps:{destroy(){}},users:1};   // as if it had been read
  return {C,scene,frame,dome,low,made,list,air};
}
const eye=(height=300)=>({place:{height},eye:{x:1000,y:2000,h:height},fade:1,horizon:[.66,.67,.69]});
function run(e,weather,{from=0,ms=3000,step=40,height,more}={}){
  let now=from;const p=typeof weather==='string'?look(weather,more):weather;
  for(;now<=from+ms;now+=step)e.low.update(now,{...eye(height),look:p});
  return now;
}

test('nothing is drawn, loaded or linked in weather without them, high above them, or on an old machine',()=>{
  for(const [e,weather,height] of [[engine(),'fair',300],[engine(),'rain',2600],[engine({webgl2:false}),'rain',300]]){
    e.low.volume=null;
    run(e,weather,{height});
    assert.equal(e.low.stage,null);assert.equal(e.low.volume,null);
    assert.deepEqual(Object.keys(e.low.links),[]);
  }
});

test('they are laid over the finished air, stay behind it when it is made anew, and go when the weather does',()=>{
  const e=engine();let now=run(e,'rain');
  assert.deepEqual(e.list.map(s=>s.name),[ATMOSPHERE_STAGE,LOW_CLOUDS_STAGE]);
  e.list.shift();e.list.push(e.air);                                   // its program changed: it is put at the end
  now=run(e,'rain',{from:now,ms:80});
  assert.deepEqual(e.list.map(s=>s.name),[ATMOSPHERE_STAGE,LOW_CLOUDS_STAGE]);
  assert.equal(e.low.stage.enabled,true);
  now=run(e,'clear',{from:now,ms:1000});
  assert.equal(e.low.stage.enabled,true,'the buffers are not rebuilt at once');
  run(e,'clear',{from:now,ms:3000});
  assert.equal(e.low.stage.enabled,false);
  e.low.clear();
  assert.deepEqual(e.list.map(s=>s.name),[ATMOSPHERE_STAGE]);
});

test('every program is given exactly what it asks for',()=>{
  // The painter's sources bring along what only the painter uses; a compiler drops it.
  const spared={heaps:['u_paintPart','u_cloudMap']},own=/uniform\s+(?:highp\s+)?\w+\s+(u_\w+)/g;
  const check=(stage,name)=>{
    const asked=[...stage.fragmentShader.matchAll(own)].map(m=>m[1]).filter(u=>!(spared[name]??[]).includes(u)).sort();
    assert.deepEqual(Object.keys(stage.uniforms).sort(),[...new Set(asked)],stage.name);
  };
  const e=engine();run(e,'rain');
  const [march,soft,lay]=e.made;
  check(march,'march');check(soft,'soft');check(lay,'lay');
  const h=engine();h.dome.heaps={key:'a',name:'x',detail:{},sunlight:{},shift:0,deck:{numbers:[0,400,900,7000],grain:[.055,1,0,0],light:[0,.5,.8]}};
  h.C.Texture3D=class{destroy(){}generateMipmap(){}};
  run(h,'fair',{more:{ceiling:400}});
  check(h.made[0],'heaps');
});

test('a phone gets a smaller picture, and its colours are made in the small one too',()=>{
  const e=engine({small:true}),desk=engine();run(e,'snow');run(desk,'snow');
  assert.equal(desk.low.small,false);
  for(const [low,size] of [[e.low,'handheld'],[desk.low,'desktop']]){
    // What costs time is done in the two small draws; the one over the whole picture only lays it on.
    assert.deepEqual(low.stage.stages.map(stage=>stage.textureScale),[LOW_SCALE.scraps[size],LOW_SCALE.scraps[size],undefined]);
  }
  assert.doesNotMatch(LOW_LAY_SHADER,/u_skyDome|airLight|throughAir|opticalDepth/);
});

test('torn edges are drawn fine enough not to be seen as squares, and a light setting changes the picture at once',()=>{
  // A third of the picture each way and more on a desk: with 2/9 the scraps were a mosaic (2026-12-31).
  assert.ok(LOW_SCALE.scraps.desktop>=.4&&LOW_SCALE.scraps.light>=1/3&&LOW_SCALE.scraps.handheld>=1/4);
  const e=engine();let now=run(e,'cloudy');
  const first=e.low.stage;
  assert.equal(first.stages[0].textureScale,LOW_SCALE.scraps.desktop);
  now=run(e,'cloudy',{from:now,ms:200,more:{quality:'low'}});
  assert.notEqual(e.low.stage,first);
  assert.equal(e.low.stage.stages[0].textureScale,LOW_SCALE.scraps.light);
  const light=e.low.stage;run(e,'cloudy',{from:now,ms:200,more:{quality:'low'}});
  assert.equal(e.low.stage,light,'built once');
  assert.equal(e.list.filter(s=>s.name===LOW_CLOUDS_STAGE).length,1);
});
test('the wisps are read as coarse as a ray sees them',()=>{
  assert.match(LOW_MARCH_SHADER,/float grain=max\(d\*texel/);
  // Every reading of them inside a cloud asks for a level that follows the ray, and none for the finest one outright.
  const inside=LOW_MARCH_SHADER.slice(LOW_MARCH_SHADER.indexOf('float grain='),LOW_MARCH_SHADER.indexOf('float mist='));
  const read=inside.slice(0,inside.indexOf('if(fog)')).split('textureLod(u_wisps,').slice(1);
  assert.equal(read.length,4);
  for(const text of read)assert.match(text,/max\(0\.,(seen|log2\(grain)/);
  assert.doesNotMatch(LOW_MARCH_SHADER,/undefined|NaN/);
});
test('an eddy moves the edge of a cloud by less than its own size',()=>{
  // Moved by more, the edge folds over itself and comes out as crumbs (the owner, 2027-01-01: "되게 픽셀같고").
  const reach=Number(LOW_MARCH_SHADER.match(/\(roll\.r-roll\.g\)\*\.35\)\*(\d+)\./)[1]),small=Number(LOW_MARCH_SHADER.match(/body\.x\+=\(w\.r-\.5\)\*(\d+)\./)[1]);
  assert.ok(reach/2<WISPS.great/8,`${reach}`);
  assert.ok(small/2<WISPS.broad/8,`${small}`);
  assert.ok(Number.isInteger(WISPS.broad*WISPS.cells/WISPS.great),'the great ones close where the wind starts anew');
});
test('a ray joins its places and ends on what stands in its way',()=>{
  assert.match(LOW_MARCH_SHADER,/float mean=\.5\*\(thick\+\(held<0\.\?thick:held\)\)/);
  assert.match(LOW_MARCH_SHADER,/d=min\(d\+on,end\)/);
  // The same walk along a line, through a cloud that thickens and thins evenly: wherever the ray begins its steps, it
  // meets the same cloud. Step by step it missed up to a half of a thin one.
  const cloud=x=>.02*Math.max(0,1-Math.abs(x-100)/30),walk=(from,step)=>{let d=from,held=-1,gap=from,sum=0;
    for(let i=0;i<80;i++){const thick=cloud(d);sum+=.5*(thick+(held<0?thick:held))*gap;if(d>=200)break;held=thick;gap=Math.min(step,200-d);d=Math.min(d+step,200);}return sum;};
  const met=Array.from({length:12},(_,i)=>walk(i*18/12,18));
  assert.ok(Math.max(...met)-Math.min(...met)<.12*.6,met.map(v=>v.toFixed(3)).join());
});

test('nothing appears at once: what is ready late fades in',()=>{
  const e=engine();e.low.volume.ready=false;
  let now=run(e,'rain',{ms:2000});
  assert.equal(e.low.stage,null);
  e.low.volume.ready=true;
  const shown=[];
  for(let i=0;i<45;i++,now+=40){e.low.update(now,{...eye(),look:look('rain')});shown.push(e.low.values.layer.w);}
  assert.ok(shown.every((v,i)=>i===0||v>=shown[i-1]&&v-shown[i-1]<.09),shown.map(v=>v.toFixed(2)).join());
  assert.equal(shown.at(-1),1);
});

test('they do not come up before their stage is drawn, nor faster because a picture took long',()=>{
  const e=engine();
  e.low.update(0,{...eye(),look:look('rain')});
  e.low.stage.ready=false;
  let now=run(e,'rain',{from:40,ms:800});
  assert.equal(e.low.arrived,0);
  e.low.stage.ready=true;
  e.low.update(now+=500,{...eye(),look:look('rain')});
  assert.ok(e.low.arrived>0&&e.low.arrived<.05);
});

test('the followed aircraft is told to the program while it is followed, and let go of slowly',()=>{
  const e=engine(),p=look('rain');
  for(let now=0;now<=2000;now+=40){e.low.follow(new Three(30,40,-5),now);e.low.update(now,{...eye(),look:p});}
  const {subject}=e.low.values;
  assert.deepEqual([subject.x,subject.y,subject.z,subject.w],[30,40,-5,1]);
  e.low.update(2600,{...eye(),look:p});
  assert.ok(subject.w<1&&subject.w>.1,'half way out');
  run(e,'rain',{from:2640,ms:1200});
  assert.equal(subject.w,0);
});

test('who looks at the map sees it: round an eye that nobody flies the clouds part, softly, down to what it looks at',()=>{
  const e=engine(),{open}=e.low.values,way=e.scene.camera.directionWC=new Three(1,0,0),ground=e.scene.ground;
  let now=run(e,'rain',{height:ground+160});
  assert.equal(open.x,0,'from below nothing is in the way: they stay as they are');
  now=run(e,'rain',{from:now,height:ground+350});
  assert.equal(open.x,1);
  assert.ok(open.y>=1000&&open.z>open.y+1000,'about a kilometre and a half can be read, and nothing ends at an edge');
  const near=open.y;
  Object.assign(way,{x:.985,z:-.174});
  now=run(e,'rain',{from:now,height:ground+500});
  assert.ok(open.y>1.2*near&&open.y<=1680,'a view down to something farther off reaches it');
  const mist=height=>{const f=engine();run(f,'fog',{height:ground+height});return f.low.values.fog.z;};
  assert.ok(mist(450)<.6*mist(100)&&mist(450)>.4*mist(100),'and of what lies in a fog a little');
  // Somebody follows an aircraft now, or sits in it: the way leads through the clouds again.
  const seen=[];
  for(const last=now+2400;now<last;now+=40){e.low.follow(null,now,true);e.low.update(now,{...eye(ground+350),look:look('rain')});seen.push(open.x);}
  assert.equal(seen.at(-1),0);
  assert.ok(seen.every((v,i)=>i===0||v<=seen[i-1]&&seen[i-1]-v<.06),'nothing closes at once');
});

test('nobody flies blind for long: after some seconds in a cloud one begins to see through it, and outside it is forgotten',()=>{
  const e=engine(),{open}=e.low.values,ground=e.scene.ground,cells=value=>({bytes:new Uint8Array(4*4*2).fill(value),size:4,layers:2});
  const fly=(from,ms)=>{const seen=[];for(let now=from;now<from+ms;now+=100){e.low.follow(null,now,true);e.low.update(now,{...eye(ground+350),look:look('rain')});seen.push(open.x);}return seen;};
  fly(0,3000);
  e.low.volume.coarse=cells(255);
  const inside=fly(3000,12000);
  assert.ok(inside.slice(0,50).every(v=>v===0),'a cloud is a cloud for five seconds');
  assert.ok(inside[90]===1&&inside.at(-1)===1);
  assert.ok(open.w>=.05&&open.w<.2,'a thin place in it, not a hole');
  assert.ok(inside.every((v,i)=>i===0||v-inside[i-1]<.08));
  e.low.volume.coarse=cells(0);
  const outside=fly(15000,6000);
  assert.equal(outside.at(-1),0);
});

test('the page keeps a small copy of the volume that tells the same',()=>{
  const size=8,layers=4,bytes=new Uint8Array(size*size*layers*2).map((_,i)=>i%2?0:(i*37)%251);
  const {bytes:small,...kept}=coarseScraps({bytes,size,layers},4);
  assert.deepEqual(kept,{size:4,layers:2});
  let sum=0;
  for(const k of [2,3])for(const j of [4,5])for(const i of [6,7])sum+=bytes[2*((k*size+j)*size+i)];
  assert.equal(small[(1*4+2)*4+3],Math.round(sum/8));
});

test('glass and shade sink into a fog with the wall they are on, the bright lines of the map stay',()=>{
  assert.match(LOW_LAY_SHADER,/hides\*cover\*\.72\*smoothstep\(\.22,\.45,max\(mark\.r,max\(mark\.g,mark\.b\)\)\)/);
});

test('a name plate that is only partly there is looked past, and gives way to the cloud behind it by as much',()=>{
  const e=engine();
  Object.assign(e.scene,{canvas:{clientWidth:1000,clientHeight:500},
    cartesianToCanvasCoordinates:(at,result)=>at.behind?undefined:Object.assign(result,{x:at.x,y:at.y})});
  const plate=(x,more={})=>({position:{x,y:200,...more},dx:0,dy:-20,w:94,h:14,alpha:.3,distance:5000});
  e.low.plates=[plate(400),plate(500,{behind:true}),plate(-300),...Array.from({length:9},(_,i)=>plate(100*i))];
  run(e,'rain');
  const {plates,marks,plateCount}=e.low.values;
  assert.equal(plateCount,LOW_PLATES,'no more than the programs have room for');
  // Its middle, counted from below, and half its sides with a rim: all in shares of the picture.
  assert.deepEqual([plates[0].x,plates[0].y,plates[0].z,plates[0].w].map(n=>+n.toFixed(4)),[.4,.64,.05,.02]);
  assert.deepEqual([marks[0].x,marks[0].y],[.3,5000]);
  assert.equal(plates[1].x,0,'one behind the eye or beside the picture takes no place');
  e.low.plates=null;run(e,'rain',{from:4000,ms:40});
  assert.equal(e.low.values.plateCount,0);
});

test('the camera on an aircraft of the flight room flies through what its pilot flies through',()=>{
  const page=readFileSync(new URL('../../../solutions/aam/flight_simulation/ui/drone_scene.js',import.meta.url),'utf8');
  const worldView=new Function('groundIn','return function '+page.slice(page.indexOf('worldView(index) {'),page.indexOf('  // Keep the measurement camera')).trim())(()=>true);
  const at={x:1},viewer={camera:{positionWC:{x:0}},scene:{globe:{}}},C={Cartesian3:{distance:()=>30}};
  const tell=view=>[0,1].map(index=>{
    const told=[],room={view,map:viewer,feed:viewer,dronePosition:at,buildings:[{},{}],C,sky:{elapsed:0,worlds:[{started:true},{started:true}]}};
    WorldLayers.prototype.fly.call({air:{lowClouds:{follow:(centre,now,flown)=>told.push(centre,flown)}}},0,worldView.call(room,index));
    return told;
  });
  assert.deepEqual(tell('chase'),[[at,true],[null,true]],'from behind: the aircraft stays in sight there only');
  assert.deepEqual(tell('top'),[[at,true],[null,true]],'from above as well');
  assert.deepEqual(tell('pilot'),[[null,true],[null,true]],'in the seat');
  assert.deepEqual(tell('ground'),[[null,false],[null,true]],'someone who watches from the ground looks at the map');
});
test('only a low sun shades the waves of a fog, on the side away from it',()=>{
  const slope=(weather,sun)=>{const e=engine();e.frame.values.sun=sun;run(e,weather,{ms:400});return e.low.values.side;};
  const low=slope('fog',new Three(.99,0,.12)),high=slope('fog',new Three(.35,0,.94));
  assert.ok(low.x>0&&Math.abs(low.y)<1e-9,'the next height is asked for towards the sun');
  assert.ok(low.z>8*high.z&&high.z>0,'high up it hardly matters which way a wave leans');
  for(const [weather,sun] of [['fog',new Three(0,0,1)],['fog',new Three(.9,0,-.4)],['rain',new Three(.99,0,.12)]])
    assert.equal(slope(weather,sun).z,0);
});
test('a height read from a tile of the whole globe never sends the clouds out of the picture',()=>{
  // The flight rooms begin on such a tile: 54 km below the sea, and at 1.2 m/s the level would never come back up.
  const e=engine();e.scene.ground=-54397;
  let now=run(e,'rain',{ms:600});
  assert.equal(e.low.ground,0);assert.ok(e.low.amount>0,'they are there while the terrain loads');
  e.scene.ground=60;now=run(e,'rain',{from:now,ms:600});
  assert.equal(e.low.ground,60,'the first height of the land itself is taken outright');
  e.scene.ground=-54397;now=run(e,'rain',{from:now,ms:900});
  assert.equal(e.low.ground,60,'and kept when a later one is no height of the land');
  // Out of sight they take every height as it comes: a page refines its terrain while it opens.
  const high=engine();high.scene.ground=-90;now=run(high,'rain',{ms:400,height:2600});
  high.scene.ground=30;run(high,'rain',{from:now,ms:400,height:2600});
  assert.equal(high.low.ground,30);
});
test('the clouds follow the land down quickly and up slowly, and are put right after a jump',()=>{
  const e=engine(),p=look('rain');let now=run(e,'rain',{ms:400});
  assert.equal(e.low.ground,40);
  e.scene.ground=240;now=run(e,p,{from:now,ms:2000});
  assert.ok(e.low.ground>40&&e.low.ground<45,'a hill stands up into them');
  e.scene.ground=0;run(e,p,{from:now,ms:2000});
  assert.ok(e.low.ground<34);
  e.scene.ground=100;
  e.low.update(9000,{...eye(),eye:{x:90000,y:0,h:300},look:p});
  assert.equal(e.low.ground,100);
});

test('heaps on screen are kept until they have faded, then the new ones come',()=>{
  const e=engine();
  const heaps=key=>({key,name:key,detail:{},sunlight:{},shift:0,deck:{numbers:[0,400,900,7000],grain:[.055,1,0,0],light:[0,.5,.8]}});
  e.dome.heaps=heaps('a');
  let now=run(e,'fair',{ms:2400,more:{ceiling:400}});
  const first=e.low.heaps;
  assert.equal(first.key,'a');assert.equal(e.low.arrived,1);
  e.dome.heaps={...heaps('a'),key:'a-450'};
  now=run(e,'fair',{from:now,ms:400,more:{ceiling:450}});
  assert.equal(e.low.heaps,first);assert.equal(e.low.heaps.key,'a-450');
  assert.equal(e.low.arrived,1,'an edit within the same volume keeps it visible');
  e.dome.heaps=heaps('b');
  now=run(e,'fair',{from:now,ms:400,more:{ceiling:400}});
  assert.equal(e.low.heaps,first,'still fading');
  now=run(e,'fair',{from:now,ms:3600,more:{ceiling:400}});
  assert.equal(e.low.heaps.key,'b');assert.equal(e.low.arrived,1);
  assert.equal(first.held.gone,true,'the field in hand was let go of');
  e.low.clear();
  assert.equal(e.low.heaps,null);
});

test('the module file names all of it',()=>{
  const module=readFileSync(new URL('../../../platform/modules/visualization.module.json',import.meta.url),'utf8');
  for(const name of ['visualization/web/low_clouds.js','visualization/web/low_clouds_shader.js','visualization/web/low_clouds_volume.js',
    'visualization/web/low_clouds_worker.js','models/visual_assets/environment/low_clouds','tools/visual_assets/build_low_clouds.py',
    'tests/web_live/browser/low_clouds.test.mjs'])assert.ok(module.includes(`"${name}"`),name);
});
