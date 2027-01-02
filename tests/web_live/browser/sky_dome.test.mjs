import test from 'node:test';
import assert from 'node:assert/strict';
import {DOME_SHADE_M,DOME_SMALL,DOME_TILE,SkyDome,TABLE_ROWS,domeLayout,domeTiles,tableKey,tableSlice} from '../../../visualization/web/sky_dome.js';
import {SKY_DOME_GLSL} from '../../../visualization/web/sky_dome_shader.js';
import {SKY_COLUMNS,SKY_HEIGHTS,SKY_ROWS} from '../../../visualization/web/sky_radiance.js';
import {HEAP_TABLE,skinShift} from '../../../visualization/web/cloud_field.js';
import {cloudMap} from '../../../visualization/web/cloud_noise.js';
import {lookParameters} from '../../../visualization/web/scene_look.js';

const map=cloudMap(64),flush=()=>new Promise(done=>setImmediate(done));
const field={n:2,layers:2,tops:800,rims:[[-100,0],[0,.1],[100,.3]],bytes:new Uint8Array(16)};
const colours=value=>({pixels:new Uint8Array(SKY_COLUMNS*(SKY_ROWS*SKY_HEIGHTS.length+1)*4).fill(value),lit:[value,value,value],shade:[value,value,value],tint:[1,1,1]});
// An engine that only writes down what is asked of it.
function engine(){
  const held=new Set(),draws=[],uploads=[],passes=[],written=new Set(),lost=[];
  const own=name=>class{constructor(options){Object.assign(this,options);this.kind=name;held.add(this);}destroy(){held.delete(this);}generateMipmap(){}copyFrom(o){uploads.push(o);written.add(this);}};
  const vector=class{constructor(x=0,y=0,z=0,w=0){Object.assign(this,{x,y,z,w});}};
  // As Cesium 1.143 does: a new framebuffer leaves none bound, and the context is not told.
  const Framebuffer=class extends own('framebuffer'){constructor(o){super(o);o.context.bound=null;}};
  const C={Cartesian2:vector,Cartesian3:vector,Cartesian4:vector,Texture:own('texture'),Texture3D:own('cube'),Framebuffer,
    BoundingRectangle:class{},Sampler:class{},ShaderSource:class{constructor(o){Object.assign(this,o);}},RenderState:{fromCache:o=>o},
    TextureWrap:{},TextureMinificationFilter:{},TextureMagnificationFilter:{},PixelFormat:{},PixelDatatype:{}};
  const scene={renders:0,requestRender(){this.renders++;},context:{defaultTexture:{white:true},believed:undefined,bound:null,
    endFrame(){this.believed=undefined;this.bound=null;},
    createViewportQuadCommand(source,{uniformMap}){
      const shaderProgram=new (own('program'))({source});
      return {shaderProgram,execute(context,pass){
        const u=Object.fromEntries(Object.entries(uniformMap).map(([k,f])=>[k,{...f()}]));
        passes.push(pass);
        if(context.believed!==pass.framebuffer)context.believed=context.bound=pass.framebuffer;
        if(context.bound!==pass.framebuffer)lost.push(pass);
        if(u.u_skyTable){draws.table={...pass.viewport};return;}
        draws.push({pass,viewport:{...pass.viewport},part:u.u_paintPart,eye:u.u_paintEye,sun:u.u_paintSun,deck:u.u_deck,age:u.u_age});
      }};
    }}};
  return {C,scene,held,draws,uploads,passes,written,lost};
}
function fixture(options={}){
  const e=engine();let give;const noise=new Promise(done=>{give=()=>done({shape:new Uint8Array(4),detail:new Uint8Array(4),map,size:{shape:1,detail:1,map:64}});});
  const asked=[],fields=[],dome=new SkyDome(e.C,e.scene,{small:false,noise:()=>noise,field:async name=>{fields.push(name);return field;},table:async look=>{asked.push(look);return colours(asked.length*10);},...options});
  let now=0;const eye={x:100,y:200,h:300},ahead=[0,1,0];
  const frame=(more={})=>{now+=33;dome.update(now,{...eye},ahead,more);};
  return {...e,dome,asked,fields,give,eye,ahead,frame,look:(weather,time='noon',disc=512)=>dome.look(lookParameters({weather,time}),disc)};
}
// The first frame asks for the grain; a moment later it is there.
const start=async(f,weather)=>{f.look(weather);f.frame();f.give();await flush();};

test('the one-off noise worker frees its slot and never delays light on a capable device',async t=>{
  for(const name of ['Worker','navigator']){
    const descriptor=Object.getOwnPropertyDescriptor(globalThis,name);
    t.after(()=>{if(descriptor)Object.defineProperty(globalThis,name,descriptor);else delete globalThis[name];});
  }
  const workers=[];
  class Worker{
    constructor(){workers.push(this);this.jobs=[];}
    postMessage(job){this.jobs.push(job);}
    terminate(){this.closed=true;}
    answer(job){this.onmessage({data:job});}
  }
  Object.defineProperty(globalThis,'Worker',{configurable:true,value:Worker});
  for(const cores of [8,2]){
    Object.defineProperty(globalThis,'navigator',{configurable:true,value:{hardwareConcurrency:cores,deviceMemory:8}});
    const {SkyDome:Fresh}=await import('../../../visualization/web/sky_dome.js?test='+cores);
    const {C,scene}=engine(),dome=new Fresh(C,scene);
    const noise=dome.readNoise(false);
    const light=dome.readTable({sunElevation:12});
    assert.equal(workers.length,cores===8?2:1);
    const background=workers[0],lighting=workers.at(-1);
    lighting.answer(lighting.jobs.at(-1));await light;
    background.answer(background.jobs[0]);await noise;
    assert.equal(!!background.closed,cores===8);
    assert.ok(!lighting.closed);
    assert.equal(dome.readTable({sunElevation:12}),light);
    workers.length=0;
  }
});
const weights=dome=>[dome.values.wayA.w,dome.values.wayB.w];

test('two pictures, two shadows, two small skies and the table lie side by side in one texture',()=>{
  for(const [disc,hand] of [[1024,true],[1536,false],[2560,false]]){
    const l=domeLayout(disc,hand),parts=[];
    for(const slot of [0,1])parts.push([...l.sky(slot),disc,disc],[...l.shadeAt(slot),l.shade,l.shade],[...l.smallAt(slot),l.small,l.small]);
    parts.push([...l.table,SKY_COLUMNS,TABLE_ROWS]);
    for(const [x,y,w,h] of parts)assert.ok(x>=0&&y>=0&&x+w<=l.width&&y+h<=l.height);
    parts.forEach((a,i)=>parts.slice(i+1).forEach(b=>assert.ok(a[0]+a[2]<=b[0]||b[0]+b[2]<=a[0]||a[1]+a[3]<=b[1]||b[1]+b[3]<=a[1],'none over another')));
  }
  assert.ok(domeLayout(1024,true).width*domeLayout(1024,true).height*4<11e6,'11 MB on a phone');
  // Where the shader looks for them.
  assert.ok(SKY_DOME_GLSL.includes(`u_domeSize.w+${DOME_SMALL}.`)&&SKY_DOME_GLSL.includes(`/${DOME_SHADE_M}.`));
  const f=fixture();f.look('fair','noon',1536);const l=domeLayout(1536),{x,y,z,w}=f.dome.uniforms.u_domeSize();
  assert.deepEqual([1/x,1/y,z,w],[l.width,l.height,1536,l.shade]);
});
test('the tiles hold all of the sky and nothing beside it, and know which way they lie',()=>{
  const disc=1024,tiles=domeTiles(disc),covered=new Set();
  for(const t of tiles)for(let y=t.y;y<t.y+t.size;y+=32)for(let x=t.x;x<t.x+t.size;x+=32){
    const key=`${x},${y}`;assert.ok(!covered.has(key),'no place twice');covered.add(key);
  }
  for(let y=0;y<disc;y+=32)for(let x=0;x<disc;x+=32){
    const u=(x+16)/disc*2-1,v=(y+16)/disc*2-1;
    if(u*u+v*v<=1)assert.ok(covered.has(`${x},${y}`),`${x},${y}`);
  }
  for(const t of tiles){assert.ok(Math.abs(Math.hypot(...t.way)-1)<.02||t.way[2]<=0);assert.ok(t.cost>0);}
  assert.ok(tiles.some(t=>t.way[2]>.9));
});
test('the first picture is painted a little at a time, what is in view first, and fades in whole',async()=>{
  const f=fixture();f.look('fair');
  f.frame();f.frame();
  assert.equal(f.draws.length,0,'nothing to carve clouds from yet');
  assert.deepEqual(weights(f.dome),[0,0]);assert.ok(f.dome.ready&&f.dome.horizon,'but a sky is there from the first frame');
  f.give();await flush();
  let frames=0,most=0;
  while(!f.dome.fade&&frames<400){const before=f.draws.length;f.frame();most=Math.max(most,f.draws.length-before);frames++;assert.deepEqual(frames<400&&!f.dome.fade?weights(f.dome):[0,0],[0,0]);}
  assert.ok(frames>3&&frames<200,`${frames} frames`);
  // The light on the heaps comes first, layer by layer, each in its own place.
  const lit=f.draws.filter(d=>d.sun.w===2);
  assert.equal(lit.length,HEAP_TABLE.layers);assert.deepEqual(f.draws.slice(0,lit.length),lit);
  assert.equal(new Set(lit.map(d=>`${d.viewport.x},${d.viewport.y}`)).size,lit.length);
  assert.ok(lit.every(d=>d.pass.framebuffer===f.dome.sunBoard),'on a board of its own');
  assert.ok(Math.abs(f.draws.at(-1).deck.x-skinShift(field.rims,.115))<1e-9,'as much cloud as was asked for');
  const sky=f.draws.filter(d=>d.part.z<1),first=sky.slice(0,4);
  for(const d of first){assert.ok(d.part.y+d.part.w/2>.35&&Math.abs(d.part.x+d.part.z/2)<.6,'north lies up on the disc, and north is where the camera looks');}
  assert.equal(new Set(sky.map(d=>`${d.viewport.x},${d.viewport.y}`)).size,sky.length);
  let last=0;
  for(let n=0;n<120;n++){f.frame();const w=weights(f.dome)[0];assert.ok(w>=last&&w-last<.09,'no pop');last=w;}
  assert.equal(last,1);
  const done=f.draws.length;for(let n=0;n<200;n++)f.frame();
  assert.equal(f.draws.length,done,'a sky that has not moved is not painted again');
  // The engine sets a viewport only when it is handed another pass state than before.
  f.passes.slice(1).forEach((pass,n)=>assert.notEqual(pass,f.passes[n]));
  f.dome.clear();
});
test('an eye that flies on gets a new picture from where it is, and the old one moves with it until then',async()=>{
  const f=fixture();await start(f,'fair');
  for(let n=0;n<300;n++)f.frame();
  assert.deepEqual(weights(f.dome),[1,0]);
  f.eye.x+=150;f.frame();assert.equal(f.dome.painting,false);assert.equal(f.dome.values.wayA.x,150,'every pixel reads where the painting eye saw that cloud');
  f.eye.x+=90;f.frame();assert.equal(f.dome.painting,true);
  let sums=[];
  for(let n=0;n<300&&f.dome.painting;n++){f.frame();sums.push(weights(f.dome).reduce((a,b)=>a+b));}
  assert.ok(sums.every(s=>Math.abs(s-1)<1e-9),'one sky at every moment');
  assert.deepEqual(weights(f.dome),[0,1]);assert.ok(Math.abs(f.dome.values.wayB.x)<1e-9);
  f.dome.clear();
});
test('clouds boil: a sky that stands still is painted anew now and then, and not while the weather is paused',async()=>{
  const f=fixture();await start(f,'fair');
  for(let n=0;n<300;n++)f.frame({age:5});
  const done=f.draws.length,first=f.draws.at(-1).age;
  for(let n=0;n<100;n++)f.frame({age:20});
  assert.equal(f.draws.length,done);
  for(let n=0;n<300;n++)f.frame({age:40});
  assert.equal(f.draws.length,2*done-HEAP_TABLE.layers,'one more picture, in the same light');
  const crept=f.draws.at(-1).age.x-first.x;assert.ok(crept>10&&crept<60,`${crept} m`);
  assert.ok(f.draws.slice(done).every(d=>d.age.x===f.draws[done].age.x),'all of one picture at one moment');
  f.dome.clear();
});
test('nothing is ever written into the picture that is painted on: the driver would bring back what was there before',async()=>{
  const f=fixture();await start(f,'fair');for(let n=0;n<60;n++)f.frame();
  f.look('rain');await flush();for(let n=0;n<60;n++)f.frame();
  assert.ok(f.uploads.length>3&&f.draws.length>10&&!f.written.has(f.dome.texture)&&f.written.has(f.dome.table));
  const [x,y]=domeLayout(512).table;
  assert.deepEqual([f.draws.table.x,f.draws.table.y,f.draws.table.width,f.draws.table.height],[x,y,SKY_COLUMNS,TABLE_ROWS],'the table is laid in its own place');
});
test('no piece goes nowhere when somebody makes a framebuffer between two updates',async()=>{
  const f=fixture();await start(f,'fair');for(let n=0;n<3;n++)f.frame();
  const other=()=>new f.C.Framebuffer({context:f.scene.context});
  f.look('rain');f.frame();other();f.frame();other();f.frame();
  assert.ok(f.passes.length>20);assert.equal(f.lost.length,0);
});
test('a new weather is painted at once and more quickly, and dissolves in',async()=>{
  const f=fixture();await start(f,'fair');
  for(let n=0;n<300;n++)f.frame();
  const calm=f.draws.length;
  f.look('rain');f.frame();
  assert.equal(f.dome.job.urgent,true);assert.equal(weights(f.dome)[0],1,'the old sky stays until the new one is whole');
  let frames=0;while(weights(f.dome)[1]<1&&frames<300){f.frame();frames++;assert.ok(Math.abs(weights(f.dome)[0]+weights(f.dome)[1]-1)<1e-9);}
  assert.ok(frames<90,`${frames} pictures at 30 a second`);
  assert.ok(f.draws.at(-1).deck.x>1&&!f.dome.field,'a deck, no longer heaps');
  assert.equal([...f.held].filter(o=>o.kind==='cube').length,2,'whose volume went back');
  assert.ok(f.draws.length>calm);
  // The colours went over in between, and the light with them.
  await flush();for(let n=0;n<80;n++)f.frame();
  assert.equal(f.asked.length,2);assert.equal(f.dome.values.lit.x,20);
  // Back and forth asks for nothing that is under way already.
  f.look('rain');assert.equal(f.asked.length,2);
  f.dome.clear();
});
test('dragging the cover slider keeps at most the current worker request and the last one',async()=>{
  const calls=[],done=[];
  const f=fixture({table:look=>new Promise(resolve=>{calls.push(look);done.push(resolve);})});
  f.look('fair');
  for(let coverage=16;coverage<=65;coverage++)f.dome.look(lookParameters({weather:'fair',coverage}),512);
  assert.equal(calls.length,1);
  done[0](colours(10));await flush();
  assert.equal(calls.length,2);assert.equal(calls[1].visibility,lookParameters({weather:'fair',coverage:65}).haze.visibility);
  done[1](colours(20));await flush();
  assert.equal(f.dome.tableFade.to.lit[0],20);
  f.dome.clear();
});

test('changing the hour relights the same volume and a reversed fade starts from the displayed blend',async()=>{
  const f=fixture();await start(f,'fair');
  for(let i=0;i<300;i++)f.frame();
  const name=f.dome.fieldName,shift=f.dome.shift;
  f.look('fair','sunset');
  assert.equal(f.dome.fieldName,name);assert.equal(f.dome.shift,shift);
  for(let i=0;i<200&&weights(f.dome)[1]<.3;i++)f.frame();
  const old=weights(f.dome)[1];assert.ok(old>.2&&old<.5);
  f.look('fair');f.frame();
  assert.ok(Math.abs(weights(f.dome)[1]-old)<.05);
  for(let i=0;i<10;i++)f.frame();
  assert.ok(weights(f.dome)[1]<old,'the unwanted bank does not keep growing');
  f.dome.clear();
});
test('under the deck there are clouds, above it none are drawn and none are painted',async()=>{
  const f=fixture();await start(f,'cloudy');
  for(let n=0;n<300;n++)f.frame();
  assert.equal(f.dome.values.shell.w,1);
  f.frame({under:.4});assert.equal(f.dome.values.shell.w,.4);
  const done=f.draws.length;f.eye.x+=5000;
  for(let n=0;n<30;n++)f.frame({under:0});
  assert.equal(f.draws.length,done);assert.deepEqual(weights(f.dome),[0,0]);assert.equal(f.dome.values.light.z,0,'nor their shadow');
  f.dome.clear();
});
test('a clear day paints its few fibres and throws no shadow; night clouds throw none either',async()=>{
  const f=fixture();await start(f,'clear');
  for(let n=0;n<300;n++)f.frame();
  assert.equal(f.dome.values.light.z,0);
  f.look('fair');f.frame();assert.ok(f.dome.values.light.z>.1&&f.dome.values.light.z<.5,'soft, and never the whole of the light');
  f.look('fair','night');f.frame();assert.equal(f.dome.values.light.z,0);
  f.dome.clear();
});
test('everything goes back when the last viewer of a page leaves, and a missing worker leaves an open sky',async()=>{
  const f=fixture();await start(f,'fair');
  for(let n=0;n<50;n++)f.frame();
  const second=new SkyDome(f.C,f.scene,{small:false,noise:()=>{throw new Error('asked twice');},field:()=>{throw new Error('asked twice');},table:async()=>colours(9)});
  second.look(lookParameters({weather:'fair'}),512);second.update(1,{x:0,y:0,h:200},[0,1,0]);
  const cubes=()=>[...f.held].filter(o=>o.kind==='cube').length;
  assert.equal(cubes(),3,'one grain and one field for both');
  f.dome.clear();assert.equal(cubes(),3);second.clear();
  assert.equal(f.held.size,0,[...f.held].map(o=>o.kind).join());
  const bare=fixture({noise:()=>Promise.reject(new Error('no worker'))});
  bare.look('fair');bare.frame();await flush();for(let n=0;n<40;n++)bare.frame();
  assert.equal(bare.draws.length,0);assert.ok(bare.dome.ready&&bare.dome.horizon);
  bare.dome.clear();assert.equal(bare.held.size,0);
  // An engine that knows no cubes of noise (or none of this) is left with its colours.
  const old=fixture();delete old.C.Texture3D;await start(old,'fair');for(let n=0;n<5;n++)old.frame();
  assert.equal(old.draws.length,0);assert.ok(old.dome.ready);old.dome.clear();
});
test('heaps wait for their field, a sky without them does not, and one that cannot be had is left out',async()=>{
  let bring;const f=fixture({field:()=>new Promise(done=>{bring=()=>done(field);})});await start(f,'fair');
  for(let n=0;n<20;n++)f.frame();
  assert.equal(f.draws.length,0);assert.ok(f.dome.ready&&f.dome.horizon,'the open sky meanwhile');
  bring();await flush();for(let n=0;n<200;n++)f.frame();
  assert.deepEqual(weights(f.dome),[1,0]);f.dome.clear();
  const clear=fixture({field:()=>{throw new Error('no heaps on a clear day');}});await start(clear,'clear');
  for(let n=0;n<200;n++)clear.frame();
  assert.deepEqual(weights(clear.dome),[1,0]);clear.dome.clear();
  const lost=fixture({field:()=>Promise.reject(new Error('404'))});await start(lost,'fair');await flush();
  for(let n=0;n<60;n++)lost.frame();
  assert.equal(lost.draws.length,0);assert.ok(lost.dome.ready);lost.dome.clear();assert.equal(lost.held.size,0);
});
test('another sun paints the light on the heaps anew, another place does not',async()=>{
  const f=fixture();await start(f,'fair');for(let n=0;n<300;n++)f.frame();
  const layers=()=>f.draws.filter(d=>d.sun.w===2).length;
  assert.equal(layers(),HEAP_TABLE.layers);
  f.eye.x+=5000;for(let n=0;n<300;n++)f.frame();
  assert.equal(layers(),HEAP_TABLE.layers);
  f.look('fair','sunset');f.frame();await flush();for(let n=0;n<300;n++)f.frame();
  assert.equal(layers(),2*HEAP_TABLE.layers);
  f.dome.clear();assert.equal(f.held.size,0);
});
test('from every height distance fades into the horizon that is seen from there',async()=>{
  const {skyTable}=await import('../../../visualization/web/sky_radiance.js');
  const f=fixture({table:async look=>skyTable(look)});await start(f,'cloudy');
  const row=SKY_COLUMNS*4,far=(TABLE_ROWS-1)*row;
  for(const h of [60,900,2000,9000,30000]){
    f.eye.h=h;f.frame();for(let n=0;n<70;n++)f.frame();
    const bytes=f.uploads.at(-1).source.arrayBufferView;
    for(let i=0;i<row;i++)assert.ok(Math.abs(bytes[far+i]-bytes[row+i])<=1,`${h} m`);
  }
  f.dome.clear();
});
test('a table is asked for by what it depends on, and read between heights without a jump',()=>{
  const p=lookParameters({}),look={sunElevation:p.sun.elevation,visibility:p.haze.visibility,overcast:0,depth:0};
  assert.equal(tableKey(look),tableKey({...look,wind:3}));assert.notEqual(tableKey(look),tableKey({...look,overcast:1}));
  let last=tableSlice(0);assert.equal(last,0);
  for(let h=0;h<400000;h+=250){const s=tableSlice(h);assert.ok(s>=last&&s-last<.11&&s<=SKY_HEIGHTS.length-1);last=s;}
  assert.equal(last,SKY_HEIGHTS.length-1);assert.equal(tableSlice(NaN),0);
});
test('from far above heaps blend into a sheet without an empty sky or a change of texture scale',async()=>{
  const f=fixture(),high={under:0,over:1,opening:{x:0,y:0,east:38000,north:19000}};await start(f,'broken');
  f.eye.h=14000;
  const until=async done=>{for(let i=0;i<600&&!done();i++){f.frame({...high,budget:4});await flush();}};
  await until(()=>f.dome.show>=0&&!f.dome.painting&&!f.dome.fade);
  const {over,overDeck:d}=f.dome.values,sides=new Set(),heaps=over.z,floor=d.x;
  f.look('cloudy');
  let least=1;
  await until(()=>{
    const shown=d.z+d.w;sides.add(over.z);least=Math.min(least,shown);
    if(d.z>0&&d.w>0){
      assert.equal(f.dome.values.overSpan.x,heaps);
      assert.notEqual(f.dome.values.overSpan.y,heaps);
      assert.equal(f.dome.values.overSpan.z,1);
      assert.ok(d.x>=Math.min(floor,1250)&&d.x<=Math.max(floor,1250));
    }
    return sides.size>1&&!f.dome.fade&&!f.dome.painting;
  });
  assert.ok(sides.size>2);assert.ok(least>.999,`${least}`);assert.equal(d.z+d.w,1);
  f.dome.clear();
});
test('from far above the same slots hold the field looked down on, and the sky from below comes back afterwards',async()=>{
  const f=fixture(),high={under:0,over:1,opening:{x:0,y:0,east:38000,north:19000}};await start(f,'broken');
  f.eye.h=14000;
  for(let i=0;i<400&&!(f.dome.show>=0&&!f.dome.painting);i++){f.frame({...high,budget:4});await flush();}
  const {over,overDeck,overSun}=f.dome.values;
  assert.deepEqual(weights(f.dome),[0,0],'nothing is seen of a sky picture');
  assert.equal(overDeck.z+overDeck.w,1);assert.equal(over.w,1);assert.ok(over.z>40000&&overSun.x>.8);
  const down=f.draws.filter(d=>d.sun.w===3),size=f.dome.layout.disc**2+f.dome.layout.shade**2+f.dome.layout.small**2;
  assert.equal(down.reduce((sum,d)=>sum+d.viewport.width**2,0),size,'the whole square, once');
  assert.ok(!f.draws.some(d=>d.sun.w===0),'and no sky that nobody sees');
  // It goes on beside itself: another place needs no other picture.
  const before=f.draws.length;f.eye.x+=90000;
  for(let i=0;i<20;i++)f.frame({...high,budget:4});
  assert.equal(f.draws.length,before);
  f.eye.h=300;
  for(let i=0;i<400&&!(f.draws.some(d=>d.sun.w===0)&&!f.dome.painting);i++)f.frame({under:1,budget:4});
  assert.equal(Math.max(...weights(f.dome)),1);assert.equal(over.w,0);
});
