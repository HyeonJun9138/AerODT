import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,statSync} from 'node:fs';
import {BEAD_HEIGHTS,FAR_FRAGMENT,FAR_VERTEX,FarAircraft,FarMark,LEAST_CLEAR,LEAST_PIXELS,clearShare,eyeRound,lampLevel,leastShown,markForHeight,sheetPlace,shownPixels,strobePulse} from '../../../visualization/web/far_aircraft.js';
import {EntityScene} from '../../../visualization/web/entity_scene.js';
import {FlightLayer} from '../../../visualization/web/flight_layer.js';

const folder=new URL('../../../models/visual_assets/aircraft/far_pictures/',import.meta.url);
const plan=JSON.parse(readFileSync(new URL('far_aircraft.json',folder),'utf8'));

test('each type has its two sheets, small enough to be loaded for one speck in the sky',()=>{
  assert.ok(['kp2a','kp2a_skid','joby_s4','amvlab_evtol','volocity','projectairsim_airtaxi','amvlab_a320'].every(id=>plan.pictures[id]));
  assert.equal(plan.heights_deg.length,7);
  assert.ok(plan.heights_deg.every((h,i,all)=>!i||h>all[i-1]));
  for(const [id,record] of Object.entries(plan.pictures)){
    for(const [file,limit] of [[record.colour,200000],[record.normal,120000]]){
      const at=new URL(file,folder);
      assert.ok(existsSync(at),file);
      assert.ok(statSync(at).size<limit,`${file} ${statSync(at).size}`);
      assert.equal(readFileSync(at).subarray(8,12).toString('latin1'),'WEBP');
    }
    assert.ok(record.size_m>5&&record.span_m>=record.size_m*.9,id);
    assert.ok([1,2].includes(record.states),id);
    assert.equal(record.centre_m.length,3);
    const {port,starboard}=record.lamps_m;
    assert.ok(port[1]>0&&starboard[1]<0,`${id}: red is to port, green to starboard`);
  }
});

test('an eye finds its picture: bearing off the nose, height over the wings, and one half serves both sides',()=>{
  assert.deepEqual(eyeRound(1,0,0),{bearing:0,height:0,mirror:1});
  const port=eyeRound(0,.8,.6),starboard=eyeRound(0,-.8,.6);
  assert.ok(Math.abs(port.bearing-90)<1e-9&&Math.abs(port.height-36.8699)<1e-3);
  assert.deepEqual([starboard.bearing,starboard.height,starboard.mirror],[port.bearing,port.height,-1]);
  const sheet={bearings:13,heights_deg:[-60,-28,-9,6,21,46,90]};
  assert.deepEqual(sheetPlace({bearing:0,height:-90},sheet),{column:0,row:0});
  assert.deepEqual(sheetPlace({bearing:180,height:90},sheet),{column:12,row:6});
  assert.deepEqual(sheetPlace({bearing:82.5,height:33.5},sheet),{column:5.5,row:4.5});
  // No steps while an aircraft turns or climbs past: the place moves on evenly.
  let last=null;
  for(let h=-60;h<=90;h+=.5){const {row}=sheetPlace({bearing:20,height:h},sheet);assert.ok(last===null||row>last&&row-last<.05);last=row;}
});

test('true size while there is one, and never less than can be found',()=>{
  for(const pixels of [24,32,40])assert.ok(Math.abs(shownPixels(pixels,LEAST_PIXELS.high)-pixels)<.35,'no jump against the model it gives way to');
  assert.ok(Math.abs(shownPixels(0,LEAST_PIXELS.low)-LEAST_PIXELS.low)<1e-9&&LEAST_PIXELS.low>=10&&LEAST_PIXELS.high<=18,'to be found, and still a small one');
  for(let p=0,last=0;p<60;p+=.5){const shown=shownPixels(p,11);assert.ok(shown>=last&&shown>=p);last=shown;}
});

test('a display that draws fewer pixels than it shows keeps enough of them for a pair of wings',()=>{
  for(const css of [.75,1,1.5,2,3])assert.equal(leastShown(LEAST_PIXELS.low,css),LEAST_PIXELS.low,'nothing changes where the points are fine');
  for(const css of [.5,.51,.56,.64])assert.ok(leastShown(LEAST_PIXELS.low,css)*css>=9-1e-9&&leastShown(LEAST_PIXELS.low,css)<=18);
  assert.equal(leastShown(21,.51),21,'one that is larger already stays as it is');
  for(const pixels of [32,40])assert.ok(shownPixels(pixels,leastShown(LEAST_PIXELS.high,.5))/pixels<1.006,'no jump against the model there either');
});

test('low over the city an aircraft, from map height a round bead, and nothing between them jumps',()=>{
  assert.equal(markForHeight(300).bead,0);assert.equal(markForHeight(BEAD_HEIGHTS[0]).bead,0);
  assert.equal(markForHeight(BEAD_HEIGHTS[1]).bead,1);assert.equal(markForHeight(400000).bead,1);
  assert.equal(markForHeight(NaN).bead,0);
  for(let h=0,last=markForHeight(0);h<30000;h+=50){
    const mark=markForHeight(h);
    assert.ok(Math.abs(mark.bead-last.bead)<.03&&Math.abs(mark.least-last.least)<.2&&Math.abs(mark.radius-last.radius)<.1);last=mark;
  }
});

test('lamps wait for the dark, and the white one breathes instead of flashing',()=>{
  assert.equal(lampLevel(1),0);
  assert.equal(lampLevel(0),1);
  assert.ok(lampLevel(.5)>.3&&lampLevel(.5)<.9);
  assert.ok(lampLevel(1,1)>0&&lampLevel(1,1)<.4,'under a dark deck a little');
  let largest=0;
  for(let t=0;t<3;t+=1/30)largest=Math.max(largest,Math.abs(strobePulse(t+1/30,.3)-strobePulse(t,.3)));
  assert.ok(largest<.3,'no hard step from one picture to the next');
  assert.equal(strobePulse(0,.2,true),strobePulse(.71,.9,true),'steady where motion is not wanted');
  assert.ok(Math.abs(strobePulse(1.5,.4)-strobePulse(0,.4))<1e-9);
});

test('what has no place in the depth is dimmed by the same air',()=>{
  const haze={x:3.912/5000,y:1500,z:1};
  assert.equal(clearShare(300,300,2000,null),1);
  const near=clearShare(300,300,500,haze),far=clearShare(300,300,5000,haze);
  assert.ok(near>.6&&far<.1&&far>0);
  assert.ok(clearShare(3000,300,5000,haze)>far,'less of it from above');
  // Fog may leave a faint outline of an aircraft but never nothing: its name is on the screen. What the air pass has
  // already dimmed is drawn once more, just strongly enough to come out at that share.
  assert.ok(LEAST_CLEAR>.25&&LEAST_CLEAR<.5);
  for(const clear of [0,.1,.3]){
    const kept=(LEAST_CLEAR-clear)/(1-clear);
    assert.ok(Math.abs(kept+clear*(1-kept)-LEAST_CLEAR)<1e-12);
  }
  assert.ok(FAR_FRAGMENT.includes(`clear=max(v_look.z,${LEAST_CLEAR}),kept=(clear-v_look.z)/max(1.-v_look.z,.001)`));
});

test('no arrow is drawn: the shaders know a picture, a drop, a ring and lamps',()=>{
  assert.doesNotMatch(FAR_FRAGMENT+FAR_VERTEX,/\b(chevron|arrow|triangle)/i);
  // Some handheld graphics offer fifteen rows of varyings and the engine takes one for its depth.
  const varyings=FAR_VERTEX.match(/^(flat )?out /gm).length;
  assert.ok(varyings<=14,`${varyings}`);
  // The derivatives are taken before anything branches.
  const body=FAR_FRAGMENT.slice(FAR_FRAGMENT.indexOf('vec4 airframe(){'));
  assert.ok(body.indexOf('dFdx')<body.indexOf('return'));
  assert.doesNotMatch(FAR_FRAGMENT,/\btexture\s*\(|fwidth/);
});

function engine({broken=false,listing=plan}={}){
  const released=[],built={buffers:0,programs:0,textures:0};
  class Cartesian{constructor(x=0,y=0,z=0,w=0){Object.assign(this,{x,y,z,w});}
    static fromElements(x,y,z,out=new Cartesian()){out.x=x;out.y=y;out.z=z;return out;}
    static clone(a,out=new Cartesian()){return Object.assign(out,{x:a.x,y:a.y,z:a.z,w:a.w});}}
  const colour=(red,green,blue,alpha=1)=>({red,green,blue,alpha});
  const C={Cartesian2:Cartesian,Cartesian3:Cartesian,Cartesian4:Cartesian,Cartographic:class{},Color:{WHITE:colour(1,1,1)},
    BoundingSphere:class{constructor(center,radius){Object.assign(this,{center,radius});}},
    SceneMode:{MORPHING:0,COLUMBUS_VIEW:1,SCENE2D:2,SCENE3D:3},Pass:{OPAQUE:7,TRANSLUCENT:9},PrimitiveType:{TRIANGLES:4},
    BufferUsage:{STATIC_DRAW:1,DYNAMIC_DRAW:2},ComponentDatatype:{FLOAT:1,UNSIGNED_BYTE:2},BlendingState:{ALPHA_BLEND:{}},
    RenderState:{fromCache:s=>s},ShaderSource:class{},PixelFormat:{RG:1,RGBA:2},TextureWrap:{},TextureMinificationFilter:{},TextureMagnificationFilter:{},Sampler:class{},
    Buffer:{createVertexBuffer:options=>{if(broken)throw new Error('lost');built.buffers++;return {options,copyFromArrayView(view){this.sent=view.length;this.last=view.slice();},isDestroyed:()=>false,destroy:()=>released.push('buffer')};}},
    VertexArray:class{destroy(){released.push('array');}},ShaderProgram:{fromCache:()=>{built.programs++;return {destroy:()=>released.push('program')};}},
    DrawCommand:class{constructor(options){Object.assign(this,options);}},
    Texture:class{constructor(){built.textures++;}generateMipmap(){}destroy(){released.push('texture');}isDestroyed(){return false;}},
    Resource:{fetchJson:async()=>{if(!listing)throw new Error('missing');return listing;},fetchImage:async()=>({close(){}})}};
  const primitives=[];
  // The eye stands on the equator 500 m up and looks north over a level world.
  const eye=new Cartesian(6378637,0,0);
  const camera={positionWC:eye,positionCartographic:{height:500},frustum:{fovy:1},viewMatrix:[0,1,0,0,1,0,0,0,0,0,-1,0,0,-6378637,0,1]};
  const scene={context:{webgl2:true},primitives:{add:p=>(primitives.push(p),p),remove:p=>{primitives.splice(primitives.indexOf(p),1);p.destroy();}},
    camera,canvas:{clientHeight:900},drawingBufferHeight:900,drawingBufferWidth:1600,requestRender(){}};
  const ids=[];
  const frame=()=>({passes:{render:true},mode:3,camera,commandList:[],
    context:{defaultTexture:{},createPickId:o=>{ids.push(o);return {color:colour((ids.length&255)/255,(ids.length>>8)/255,0,0),destroy:()=>ids.splice(ids.indexOf(o),1)};}}});
  return {C,scene,frame,colour,built,released,primitives,ids,ahead:(metres,up=0)=>new Cartesian(6378637+up,0,metres)};
}
const settle=()=>new Promise(resolve=>setTimeout(resolve,0));

test('a covered map can prime the real bead batch without emitting geometry or registering false picks',async()=>{
  const {C,scene,frame,built,released,ids}=engine(),far=new FarAircraft(C,scene);
  await far.listing;
  const drawn=frame();let actual;
  scene.context=drawn.context;scene.frameState=drawn;
  scene.updateDerivedCommands=draw=>{actual=draw;};
  const primed=far.prepareBeadDraw();
  assert.ok(primed&&primed===actual&&primed===far.prepareBeadDraw());
  assert.equal(built.programs,1);
  far.update(drawn);
  assert.equal(ids.length,0);assert.equal(drawn.commandList.length,0);
  const bead=far.group('bead',null,0);
  assert.equal(bead.count,0);
  assert.ok(bead.batch.commands[0]===primed);
  far.destroy();
  assert.equal(released.filter(x=>x==='program').length,1);
  assert.equal(far.prepareBeadDraw(),undefined);
});

test('a covered watch ranks only airborne types, shares the normal uploads and lets pick passes pass',async()=>{
  const {C,scene,frame,built,released}=engine();scene.aerodtCovered=true;
  const far=new FarAircraft(C,scene,{small:true});await far.listing;
  const fleet=Object.assign(Object.create(EntityScene.prototype),{layers:{uam:{visible:true}},far,items:new Map()});
  for(const [j,assetId] of ['volocity','kp2a','kp2a','joby_s4','joby_s4','amvlab_evtol'].entries())
    fleet.items.set(j,{assetId,entity:{kind:'uam',source:'scenario',flight_phase:j===5?'gate_in':'cruise'}});
  await fleet.prepareWatchPictures(null,{connection:{saveData:true}});
  assert.equal(far.uploads.length,0);
  await fleet.prepareWatchPictures(null,{});await settle();
  assert.equal(far.uploads.length,2);
  assert.equal(far.ready('kp2a'),false);
  const draw={...frame(),frameNumber:1};
  far.update({...draw,passes:{pick:true}});
  assert.equal(built.textures,0);
  far.update(draw);far.update({...draw});
  assert.equal(built.textures,1);
  assert.equal(far.ready('kp2a'),false);
  far.update({...draw,frameNumber:2});
  assert.equal(built.textures,2);
  assert.equal(far.ready('kp2a'),true);
  assert.equal(far.sheets.get('volocity').state,'idle');
  far.update({...draw,frameNumber:3});
  far.destroy();
  assert.equal(released.filter(x=>x==='texture').length,3);
  assert.equal(far.uploads.length,0);
});

test('partial, failed and cancelled sheet loads release both bitmaps and any allocated texture',async()=>{
  for(const mode of ['cancel','late','mip','fetch']){
    const {C,scene,frame,built,released}=engine();
    let closed=0,finish;
    C.Resource.fetchImage=async({url})=>{
      if(url.includes('_normal')){
        if(mode==='fetch')throw Error('normal unavailable');
        if(mode==='late')await new Promise(resolve=>{finish=resolve;});
      }
      return {close(){closed++;}};
    };
    if(mode==='mip')C.Texture.prototype.generateMipmap=()=>{throw Error('no space');};
    const far=new FarAircraft(C,scene);await far.listing;
    far.ready('kp2a');await settle();
    far.update(frame());
    if(mode==='mip'||mode==='fetch')assert.equal(far.pictures('kp2a'),false);
    far.destroy();finish?.();await settle();
    assert.equal(released.filter(x=>x==='texture').length,built.textures);
    assert.equal(closed,mode==='fetch'?1:2);
    assert.equal(far.uploads.length,0);
  }
});

test('all aircraft of a type are one draw, and every mark answers a pick with its own aircraft',async()=>{
  const {C,scene,frame,colour,built,ids,ahead}=engine();
  assert.ok(FarAircraft.fits(C,scene));
  const layer=new FarAircraft(C,scene,{small:true,atmosphere:()=>null});
  await settle();
  const marks=Array.from({length:200},(_,i)=>{
    const mark=layer.add('UAM-'+i,{asset:'kp2a',kind:'uam',tint:colour(1,1,1)});
    mark.position=ahead(2000+20*i);mark.show=true;return mark;
  });
  let drawn=frame();layer.update(drawn);                       // asks for the sheet; until it is there, round beads
  assert.equal(drawn.commandList.length>0&&built.textures,0);
  await settle();
  layer.update(frame());layer.update(frame());
  layer.sheets.get('kp2a').since=-1e9;
  drawn=frame();layer.update(drawn);
  assert.equal(built.textures,2,'one pair of sheets for them all');
  const opaque=drawn.commandList.filter(c=>c.pass===C.Pass.OPAQUE);
  assert.equal(opaque.length,1);
  assert.equal(opaque[0].instanceCount,200);
  assert.equal(opaque[0].pickId,'v_pick');
  assert.deepEqual([ids[0].id,ids[0].primitive],['UAM-0',marks[0]]);
  // Asking what lies under a point hides what it has found and asks again before the next frame: that one is gone then.
  const asked={...frame(),passes:{pick:true}},group=layer.groups.get('kp2a up');
  layer.update(asked);
  assert.equal(asked.commandList.length,drawn.commandList.length);
  scene.aerodtBeadPick=layer;
  const core={...frame(),passes:{pick:true}};
  layer.update(core);
  assert.equal(core.commandList.length,opaque.length,'overlapping glow and trails have no vote on a centre press');
  assert.ok(core.commandList.every((draw,index)=>draw===opaque[index]));
  scene.aerodtBeadPick=undefined;
  assert.deepEqual([...group.batch.picks.subarray(4,8)],[2,0,0,0]);
  marks[1].show=false;layer.update({...frame(),passes:{pick:true}});
  assert.equal(group.batch.pickBuffer.last[7],255);
  assert.match(FAR_VERTEX,/pick\.a>\.99\?vec4\(2\.,2\.,2\.,1\.\)/);
  marks[1].show=true;layer.update({...frame(),passes:{pick:true}});
  assert.notEqual(group.batch.pickBuffer.last[7],255);
  const buffers=built.buffers;
  layer.update(frame());
  assert.equal(built.buffers,buffers,'nothing is made anew from picture to picture');
  marks.forEach(mark=>layer.remove(mark));
  assert.equal(ids.length,0);
  const empty=frame();layer.update(empty);
  assert.equal(empty.commandList.length,0);
  layer.destroy();assert.equal(scene.primitives&&layer.draws,false);
});

test('on a display drawing half of its pixels a far one takes up more of the picture, and still enough of the drawn ones',async()=>{
  const width=async drawn=>{
    const {C,scene,frame,colour,ahead}=engine();scene.drawingBufferHeight=drawn;scene.drawingBufferWidth=Math.round(drawn*16/9);
    const layer=new FarAircraft(C,scene,{atmosphere:()=>null});await settle();
    const mark=layer.add('UAM-1',{asset:'kp2a',kind:'uam',tint:colour(1,1,1)});mark.position=ahead(9000);mark.show=true;
    layer.update(frame());await settle();layer.update(frame());layer.update(frame());
    layer.sheets.get('kp2a').since=-1e9;layer.update(frame());
    const values=layer.groups.get('kp2a up').values;layer.destroy();return 2*values[3]/values[23];
  };
  const fine=await width(900),coarse=await width(459);
  assert.ok(coarse/459>1.2*fine/900,'larger in the picture');
  assert.ok(coarse<fine&&coarse>.62*fine,'and not a smear of a few pixels');
});

test('a mark says how far in front of its place it stands in the depth, for whoever looks for something that hides it',async()=>{
  const {C,scene,frame,colour,ahead}=engine();
  const layer=new FarAircraft(C,scene,{small:true,atmosphere:()=>null});
  await settle();
  const shift=Number(FAR_VERTEX.match(/room=place\.w\*([.\d]+);/)[1]);
  for(const asset of ['kp2a','amvlab_a320'])for(const metres of [900,3000,9000]){
    const mark=layer.add(asset+metres,{asset,kind:'uam',tint:colour(1,1,1)});mark.position=ahead(metres);mark.show=true;mark.shown=1;
    layer.update(frame());
    const group=[...layer.groups.values()].find(g=>g.count),wide=group.values[3],{centre_m,span_m}=plan.pictures[asset];
    // The shader brings it forward by `room`, and the middle of its body may lie nearer than the point it is placed by.
    const most=shift*wide+Math.hypot(...centre_m)*wide/(span_m/2);
    assert.ok(mark.ahead>=most&&mark.ahead<most*1.5+20,asset+' '+metres+' m: '+mark.ahead+' for '+most.toFixed(1));
    assert.equal(mark.ahead%20,0,'in steps: a check that takes several pictures is not begun anew for every metre');
    layer.remove(mark);
  }
  layer.destroy();
});

test('on the flat map the marks lie on the paper: in one slice of its depth, wherever the eye is put for it',async()=>{
  const {C,scene,frame,colour,ahead}=engine();
  const layer=new FarAircraft(C,scene,{small:true,atmosphere:()=>null});
  await settle();
  const mark=layer.add('U',{asset:'kp2a',kind:'uam',tint:colour(1,1,1)});mark.position=ahead(3000);mark.show=true;
  C.Cartographic.fromCartesian=()=>({});C.Ellipsoid={};
  // The engine's flat map: height, east, north, seen from two earth radii above.
  const eye=Object.assign(Object.create(Object.getPrototypeOf(mark.position)),{x:12756274,y:1000,z:2000,w:0});
  const drawn={...frame(),mode:C.SceneMode.SCENE2D,mapProjection:{project:(_,out)=>Object.assign(out,{x:1300,y:2400,z:450})},
    camera:{positionWC:eye,positionCartographic:{height:6000},frustum:{left:-3000,right:3000},viewMatrix:[0,0,1,0,1,0,0,0,0,1,0,0,-1000,-2000,-12756274,1]}};
  layer.update(drawn);
  const group=[...layer.groups.values()].find(g=>g.count);
  assert.deepEqual([...group.values.subarray(0,2)],[300,400]);
  assert.deepEqual([layer.bounds.center.x,layer.bounds.center.y,layer.bounds.center.z,layer.bounds.radius],[0,1000,2000,700]);
  assert.match(FAR_VERTEX,/if\(czm_sceneMode==czm_sceneMode2D\)shown\.z=czm_view\[3\]\.z\+room;/);
  layer.destroy();
});

test('a type without a sheet stays a bead, any airliner borrows the sheet of one, and a lost listing is no error',async()=>{
  for(const listing of [plan,null]){
    const {C,scene,frame,colour,ahead}=engine({listing}),lost=[];
    const layer=new FarAircraft(C,scene,{small:true,atmosphere:()=>null,onLost:()=>lost.push(1)});
    await settle();
    const own=layer.add('a',{asset:'lab_design',kind:'uam',tint:colour(1,1,1)}),liner=layer.add('b',{asset:'amvlab_b787',kind:'aircraft',tint:colour(1,1,1)});
    for(const mark of [own,liner]){mark.position=ahead(3000);mark.show=true;}
    const drawn=frame();layer.update(drawn);
    assert.ok(drawn.commandList.length>0,'they are there all the same');
    assert.equal(layer.sheetOf(own),null);
    assert.equal(layer.sheetOf(liner)?.record.asset,listing?'amvlab_a320':undefined);
    assert.equal(lost.length,0);
    layer.destroy();
  }
});

test('graphics that cannot draw them hand the aircraft back once, and never throw into the frame',async()=>{
  const {C,scene,frame,colour,ahead}=engine({broken:true});let lost=0;
  const layer=new FarAircraft(C,scene,{small:true,atmosphere:()=>null,onLost:()=>lost++});
  await settle();
  const mark=layer.add('a',{asset:'kp2a',kind:'uam',tint:colour(1,1,1)});mark.position=ahead(3000);mark.show=true;
  layer.update(frame());layer.update(frame());
  assert.equal(lost,1);assert.equal(layer.draws,false);
});

test('the scene holds a picture where it held a glyph, and goes back to the glyph when it must',()=>{
  const added=[],removed=[];
  const far={draws:true,add:(id,options)=>{const mark=Object.create(FarMark.prototype);Object.assign(mark,{id,...options});added.push(mark);return mark;},remove:mark=>removed.push(mark)};
  const scene=Object.assign(Object.create(EntityScene.prototype),{far,colors:{uam:'blue',scheduled:'green',aircraft:'grey'},scales:new Map(),assets:new Map(),items:new Map(),
    layers:{uam:{billboards:null},satellite:{}},samples:{renderTime:()=>0,headingAt:()=>72,telemetryAt:(_,__,t)=>Object.assign(t,{pitch_deg:3,roll_deg:-12})},
    manualSample:()=>null,sizeOf:()=>12.2,applyVisibility(){},endGlyphDissolve(){}});
  const item={entity:{entity_id:'U1',kind:'uam',orientation_source:'attitude',tilt_deg:88},assetId:'kp2a',position:{x:1}};
  scene.items.set('U1',item);
  const mark=scene.billboardFor(item);
  assert.equal(mark,added[0]);
  assert.deepEqual([mark.id,mark.size,mark.heading,mark.pitch,mark.roll,mark.tilt],['U1',12.2,72,3,-12,88]);
  assert.equal(scene.billboardFor(item),mark,'made once');
  assert.equal(scene.billboardFor({entity:{entity_id:'S1',kind:'satellite'}}),null,'satellites stay dots');
  far.draws=false;scene.farPicturesLost();
  assert.deepEqual(removed,[mark]);assert.equal(item.billboard,null);assert.equal(scene.needsLod,true);
});

test('in flight the picture serves until the model is large enough; on a deck a model that is there stays',()=>{
  const sizes=(entity,{pictures=true,model=null,map=false}={})=>EntityScene.prototype.modelSizes.call({far:{pictures:()=>pictures}},
    {entity:{kind:'uam',source:'scenario',...entity},assetId:'kp2a',model},map);
  assert.deepEqual(sizes({flight_phase:'cruise'}),{enter:40,hold:32});
  assert.deepEqual(sizes({flight_phase:'cruise'},{model:{}}),{enter:40,hold:32},'a model at hand does not come back as specks');
  assert.deepEqual(sizes({flight_phase:'parked'},{model:{}}),{enter:16,hold:12});
  assert.deepEqual(sizes({flight_phase:'parked'}),{enter:32,hold:24});
  assert.deepEqual(sizes({flight_phase:'cruise'},{pictures:false}),{enter:32,hold:24});
  assert.deepEqual(sizes({flight_phase:'cruise'},{map:true}),{enter:32,hold:24});
  assert.deepEqual(sizes({kind:'satellite'}),{enter:16,hold:12});
});

test('the chosen one, whose model stays from afar, gives it up for its picture and ring where the others do',()=>{
  let loaded=false,asked=0;
  const mark={show:false},scene=Object.assign(Object.create(EntityScene.prototype),{C:{Color:{}},layers:{uam:{visible:true,showModels:true}},
    far:{ready:()=>{asked++;return loaded;}},billboardFor:item=>item.billboard=mark,endGlyphDissolve(item){delete item.glyphFade;},
    emphasise(){},attachModelForFrame(item,on){item.modelAttached=on;},pilotOwned:()=>false});
  const item={entity:{kind:'uam',source:'scenario'},lod:'model',point:{},model:{ready:true,show:true},modelAttached:true,modelTexturesReady:true,
    handOver:{enter:40,hold:32},pixels:60,billboard:null};
  const at=pixels=>{item.pixels=pixels;scene.applyVisibility(item,true);return [item.model.show,mark.show&&item.glyphFade===undefined];};
  assert.deepEqual(at(60),[true,false]);
  assert.deepEqual(at(12),[true,false],'its picture is not here yet: no empty place, no bead for a moment');
  assert.ok(asked>0,'and it is sent for as soon as the aircraft is chosen');
  loaded=true;
  assert.deepEqual(at(36),[true,false]);
  assert.deepEqual(at(31),[false,true]);
  assert.deepEqual(at(37),[false,true],'no to and fro around one size');
  item.modelPartsPending=true;assert.deepEqual(at(12),[true,true],'its parts are prepared only while it is asked for: the picture stands for it');
  item.modelPartsPending=false;assert.deepEqual(at(12),[false,true]);
  // Its seat is asked for: from afar and out of sight the model stands in the scene, and goes again when nobody asks.
  Object.assign(item,{seatWantedUntil:performance.now()+1e6,lod:'billboard',modelAttached:false});
  assert.deepEqual(at(0),[true,true]);assert.equal(item.modelAttached,true);
  item.seatWantedUntil=0;assert.deepEqual(at(0),[false,true]);assert.equal(item.modelAttached,false);
  Object.assign(item,{lod:'model',modelAttached:true});
  assert.equal(at(41)[0],true,'the model is back, and the picture thins out over it');
  assert.ok(item.glyphFade!==undefined);
  scene.applyVisibility(Object.assign(item,{pixels:12,located:false}),false);
  assert.equal(item.model.show,true,'the others are told by their level of detail');
});

test('a planned flight hands over between its model and its picture at the sizes a day does',()=>{
  const point={show:true,pixelSize:15};
  const mark=Object.create(FarMark.prototype);Object.assign(mark,{size:12,opacity:1,show:false});
  const camera={positionWC:{x:0,y:0,z:0},frustum:{fovy:1}};
  const layer=Object.assign(Object.create(FlightLayer.prototype),{
    C:{Cartesian3:class{},NearFarScalar:class{},Matrix4:{getTranslation:(m,out)=>Object.assign(out,{x:m[12],y:m[13],z:m[14]})}},
    scene:{camera,canvas:{clientHeight:900},requestRender(){}},farMark:mark,far:{remove(){}},visible:true,asset:()=>({size_m:12}),
    vehicle:{marker:{point}},model:{ready:true,modelMatrix:[1,0,0,0,0,1,0,0,0,0,1,0,100,0,0,1]},modelTexturesReady:true,
    sample:{heading_deg:40,pitch_deg:2,roll_deg:5,tilt_deg:90},markerPosition:{x:100,y:0,z:0}});
  layer.syncFlightPoint();
  assert.equal(point.show,false,'no white dot beside it');
  assert.ok(mark.show&&mark.opacity===0,'close by it is the model alone');
  assert.deepEqual([mark.heading,mark.pitch,mark.roll,mark.tilt],[40,2,5,90]);
  layer.markerPosition={x:4000,y:0,z:0};layer.syncFlightPoint();
  assert.equal(mark.opacity,1);
  layer.markerPosition={x:300000,y:0,z:0};layer.syncFlightPoint();
  assert.equal(mark.show,false,'gone with the rest of the network');
  layer.markerPosition={x:4000,y:0,z:0};layer.display={aircraft:false};layer.syncFlightPoint();
  assert.equal(mark.show,false);
  layer.modelFailed=true;layer.syncFlightPoint();
  assert.equal(point.show,true,'the point carries a flight without a model');
});

test('far airframes share one precipitation sample and leave their existing sheets in place',async()=>{
  const {C,scene,frame,colour,built,ahead}=engine();
  const sky={active:true,parameters:{tones:{daylight:.72},precipitation:{rain:.6,snow:.3}}};
  const layer=new FarAircraft(C,scene,{small:true,atmosphere:()=>sky});
  await settle();
  const mark=layer.add('A',{asset:'kp2a',kind:'uam',tint:colour(1,1,1)});
  mark.position=ahead(1800);mark.show=true;
  layer.update(frame());await settle();layer.update(frame());layer.update(frame());
  layer.sheets.get('kp2a').since=-1e9;
  const first=frame();layer.update(first);
  const sample=first.commandList.find(c=>c.pass===C.Pass.OPAQUE).uniformMap.u_airFilm();
  const coat=()=>[...layer.groups.values()].find(group=>group.count).values[11];
  assert.equal(coat(),0,'current snowfall is not accumulated depth');
  mark.snowCover={mean:.625};
  assert.deepEqual([sample.x,sample.y],[.6,.3]);
  const before={...built};
  sky.active=false;
  const next=frame();layer.update(next);
  assert.equal(next.commandList.find(c=>c.pass===C.Pass.OPAQUE).uniformMap.u_airFilm(),sample);
  assert.deepEqual([sample.x,sample.y],[0,0]);
  assert.equal(coat(),.625,'after the shower the distant mark still has its own coating');
  assert.deepEqual(built,before);
  layer.destroy();
});
