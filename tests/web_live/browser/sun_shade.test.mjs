import test from 'node:test';
import assert from 'node:assert/strict';
import {SHADE_PLANS,SunShade,ringLeft,ringMiddle,shadowPasses} from '../../../visualization/web/sun_shade.js';
import {SKY_STEPS,SUN_SHADE_GLSL,CITY_HEIGHT_GLSL} from '../../../visualization/web/sun_shade_shader.js';
import {CityHeightDraws,standing} from '../../../visualization/web/city_height_draws.js';
import {atmosphereShader} from '../../../visualization/web/atmosphere_pass.js';
import {SCENE_QUALITY,lookParameters} from '../../../visualization/web/scene_look.js';
import {HILL_PLANS,HillShade,half,hillField} from '../../../visualization/web/hill_shade.js';

const places=({near,far,hills})=>[[...hills,HILL_PLANS.desk.span],
  ...near.slots.map(([x,y])=>[x,y,near.span]),...far.slots.map(([x,y])=>[x,y,far.span]),...near.sky.map(([x,y])=>[x,y,SKY_STEPS])];

test('every grade of quality has its pictures side by side in one texture',()=>{
  assert.deepEqual(Object.keys(SHADE_PLANS).sort(),Object.keys(SCENE_QUALITY).sort());
  for(const [name,plan] of Object.entries(SHADE_PLANS)){
    const list=places(plan);
    for(const [x,y,size] of list)assert.ok(x>=0&&y>=0&&x+size<=plan.width&&y+size<=plan.height,`${name} ${x},${y}`);
    for(let i=0;i<list.length;i++)for(let k=i+1;k<list.length;k++){
      const [ax,ay,as]=list[i],[bx,by,bs]=list[k];
      assert.ok(ax+as<=bx||bx+bs<=ax||ay+as<=by||by+bs<=ay,`${name}: ${list[i]} lies on ${list[k]}`);
    }
    assert.equal(plan.near.span%SKY_STEPS===0||plan.near.span%256===0,true);
    assert.ok(plan.width*plan.height*8<=64e6,'and stays within 64 MB');
  }
  assert.ok(SHADE_PLANS.low.width*SHADE_PLANS.low.height*8<=29e6,'the light grade within 29');
});

test('the passes reach as far as the longest shadow, and give what looking at every place would',()=>{
  const span=512,metres=2;
  for(const elevation of [7,18,24,60]){
    const tangent=Math.tan(elevation*Math.PI/180),passes=shadowPasses(span,metres,tangent);
    assert.ok(2**passes>=Math.min(span,420/tangent/metres),`${elevation} degrees`);
    let heights=Float64Array.from({length:span},(_,i)=>i%97===50?120:i%31===7?25:-4000),field=heights.slice();
    for(let k=0;k<passes;k++){
      const reach=2**k,next=field.slice();
      for(let i=0;i+reach<span;i++)next[i]=Math.max(field[i],field[i+reach]-reach*metres*tangent);
      field=next;
    }
    for(let i=0;i<span;i+=13){
      let high=-4000;
      for(let j=i;j<Math.min(span,i+2**passes);j++)high=Math.max(high,heights[j]-(j-i)*metres*tangent);
      assert.ok(Math.abs(high-field[i])<1e-6,`${elevation} degrees, place ${i}`);
    }
  }
});

test('a picture moves by whole steps only, and not for every step of the eye',()=>{
  const size={span:1024,metres:2},level=[1,0],down=[0,0];
  for(const eye of [[0,0],[13.7,-912.4],[5000.1,77]]){
    const [x,y]=ringMiddle(eye,level,size);
    assert.ok(Number.isInteger(x/64)&&Number.isInteger(y/64),'whole steps, or its shadows would crawl');
    assert.ok(Math.abs(x-eye[0]-1024*.3)<=32&&Math.abs(y-eye[1])<=32,'ahead of a level look');
    assert.equal(ringLeft(eye,level,[x,y],size),false);
    assert.equal(ringLeft([eye[0]+90,eye[1]],level,[x,y],size),false);
    assert.equal(ringLeft([eye[0]+300,eye[1]],level,[x,y],size),true);
  }
  assert.deepEqual(ringMiddle([10,10],down,size),[0,0],'straight down it lies round the eye');
});

test('each place is drawn once: a photographed house before its plain stand-in',()=>{
  const tile=(name,children=[],loaded=true)=>({name,children,content:loaded?{name,_model:{_sceneGraph:{}}}:{}});
  const plain=t=>t.name.startsWith('far'),drawn=root=>{const chosen=[];standing(root,plain,()=>true,chosen);return chosen.map(({name})=>name);};
  assert.deepEqual(drawn(tile('far',[tile('photo a'),tile('photo b')])),['photo a','photo b']);
  assert.deepEqual(drawn(tile('far',[tile('photo a'),tile('photo b',[],false)])),['photo a','far'],'a stand-in comes along as long as one is missing');
  assert.deepEqual(drawn(tile('photo a',[tile('photo a, sharper')])),['photo a'],'every sharpness hangs on the same walls');
  assert.deepEqual(drawn(tile('group',[tile('photo a'),tile('photo b',[],false)],false)),['photo a']);
});

test('the height pass removes only the replaced photo span, keeping the new deck and adjoining city',()=>{
  class Tileset {
    constructor(url,flags) {
      this.root={content:{_model:{_sceneGraph:{}},url}};
      Object.assign(this,flags);
    }
  }
  const photo=new Tileset('/3d/Seoul/Songpa-gu-bridge/B.b3dm?v=1',{aerodtPhotoCircle:null,aerodtRoadDeck:2});
  const city=new Tileset('/3d/Seoul/Songpa-gu-202404/B.b3dm',{aerodtPhotoCircle:null});
  const local=new Tileset('/road_bridges/vp002/bridges.glb',{aerodtGroundStructure:'vp002'});
  const list=[photo,city,local],found=[];
  const draws=Object.assign(Object.create(CityHeightDraws.prototype),{
    C:{Cesium3DTileset:Tileset},scene:{primitives:{length:list.length,get:i=>list[i]}},
    shapes:new WeakMap(list.map(t=>[t.root.content,[t]])),
    tile(model,view,taken=0,cut=null){found.push([model,cut]);return true;},
  });
  for(const ready of [2,0]){
    photo.aerodtRoadDeck=ready;found.length=0;
    const parts=draws.collect(()=>true);
    assert.equal(parts.deck,ready);
    assert.equal([...draws.draw(parts,{})].length,3);
    assert.deepEqual(found,[[photo,ready],[city,null],[local,null]]);
  }
});

test('a stand-in leaves out the houses whose photographs have come',()=>{
  const far={_header:{content:{uri:'x?texture=far'}}},ground=(...region)=>({_header:{content:{uri:'x'},boundingVolume:{region}}});
  const photo={...ground(100,200,140,260,0,9),parent:{parent:far}},elsewhere=ground(0,0,1,1,0,9);
  const turned=(m,p,to)=>Object.assign(to,{x:(p.x*m.cos+p.y*m.sin)/m.half,y:(p.y*m.cos-p.x*m.sin)/m.half});
  const C={Cartesian3:{fromRadians:(x,y,h,ellipsoid,to)=>Object.assign(to,{x,y}),subtract:(a,b,to)=>Object.assign(to,{x:a.x-b.x,y:a.y-b.y})},
    Matrix4:{multiplyByPointAsVector:turned}};
  const at={taken:[{},{}],takenHow:{}},origin={x:90,y:190},place={cos:Math.cos(.7),sin:Math.sin(.7),half:500};
  const many=CityHeightDraws.prototype.taken.call({C,at,scratch:{point:{}}},far,[{tile:photo},{tile:elsewhere},{tile:far}],{half:500,origin,place});
  assert.equal(many,1,'only what hangs under it');
  // Read as the tile program reads it.
  const out=(x,y)=>{const p=turned(place,{x:x-origin.x,y:y-origin.y},{}),{y:a,z:b}=at.takenHow,[one]=at.taken;
    return Math.abs(p.x*a+p.y*b-one.x)<one.z&&Math.abs(p.y*a-p.x*b-one.y)<one.w;};
  assert.ok(out(100,200)&&out(140,260)&&out(120,230));
  assert.ok(!out(95,230)&&!out(145,230)&&!out(120,195)&&!out(120,265));
});

test('a card without pictures of heights leaves the scene as it is',()=>{
  const scene={context:{webgl2:true,colorBufferHalfFloat:false,defaultTexture:'white'}};
  const C={Cartesian3:class{},Cartesian4:class{constructor(){this.x=this.y=this.z=this.w=0;}},Matrix4:class{},Framebuffer:1,VertexArray:1,PolygonPipeline:1,Cesium3DTileset:1};
  const shade=new SunShade(C,scene);
  shade.update(lookParameters({quality:'high'}),{},{});
  assert.equal(shade.uniforms.u_shadeMix().z,0,'nothing is shaded');
  assert.equal(shade.uniforms.u_shadeField(),'white');
  assert.equal(shade.uniforms.u_shadeNear(),shade.blank);
  assert.equal(scene.aerodtShadeField,undefined);
  // ...and one that fails halfway is not asked again.
  scene.context.colorBufferHalfFloat=true;const warn=console.warn;console.warn=()=>{};
  try{shade.update(lookParameters({quality:'high'}),{},{});}finally{console.warn=warn;}
  assert.equal(shade.failed,true);assert.equal(shade.uniforms.u_shadeMix().z,0);
});

// Cesium's framebuffer status involves a synchronous WebGL round-trip.
// Track partial construction as well as closing an initialized field twice.
for(const failure of ['none','texture','framebuffer','incomplete','pass','program','command']){
  test('height resources are paired on '+failure+' over 20 entries and exits',()=>{
    for(let entry=0;entry<20;entry++){
      const active=new Set(),seen={},trip=(kind,index=2)=>{
        seen[kind]=(seen[kind]??0)+1;
        if(failure===kind&&seen[kind]===index)throw new Error(kind);
      };
      const asset=()=>{const item={destroy(){assert.ok(active.delete(item),'released once');}};active.add(item);return item;};
      const scene={context:{createViewportQuadCommand(){trip('pass');return {shaderProgram:asset()};}}};
      let checks=0;
      const C={Cartesian3:class{},Cartesian4:class{},Matrix4:class{},Sampler:class{},PassState:class{},
        TextureMinificationFilter:{},TextureMagnificationFilter:{},PixelDatatype:{},PixelFormat:{},
        Texture:class{constructor(){trip('texture');return asset();}},
        Framebuffer:class{
          constructor({colorTextures,destroyAttachments}){
            trip('framebuffer');
            this.owner=asset();this.into=destroyAttachments&&colorTextures[0];
          }
          get status(){return ++checks===2&&failure==='incomplete'?0:36053;}
          destroy(){this.owner.destroy();this.into?.destroy();}
        },
        ShaderProgram:{fromCache(){trip('program');return asset();}},
        DrawCommand:class{constructor(){trip('command',1);}}};
      const shade=new SunShade(C,scene);
      if(failure==='none')shade.open(SHADE_PLANS.high);
      else assert.throws(()=>shade.open(SHADE_PLANS.high),failure==='incomplete'?/picture/:new RegExp(failure));
      shade.clear();shade.clear();
      assert.equal(active.size,0,failure);
      assert.equal(shade.atlas??null,null);
      assert.equal(scene.aerodtShadeField??null,null);
      if(failure==='none')assert.equal(checks,7,'one validation per target');
    }
  });
}

test('a second eye finds the same place of the city in the picture',()=>{
  const scene={context:{uniformState:{inverseView:Array(16).fill(0)}}};
  const C={Cartesian3:class{},Cartesian4:class{},Matrix4:class{}},shade=new SunShade(C,scene),c=Math.cos(.7),s=Math.sin(.7);
  const frame={origin:{x:1000,y:-2000,z:500},x:{x:c,y:s,z:0},y:{x:-s,y:c,z:0},up:{x:0,y:0,z:1}};
  shade.rings={near:{span:1024,metres:2,slots:[[0,0],[0,1024]],sky:[[1024,1024],[1024,1536]],front:{frame,middle:[128,-64],slot:1,matrix:Array(16).fill(0)}}};
  const house={x:1210,y:-1890,z:533},seen=eye=>{
    [scene.context.uniformState.inverseView[12],scene.context.uniformState.inverseView[13],scene.context.uniformState.inverseView[14]]=eye;
    const m=shade.placed('near','front'),at=[house.x-eye[0],house.y-eye[1],house.z-eye[2],1];
    return [0,1,2].map(row=>at.reduce((sum,v,i)=>sum+v*m[row+4*i],0));
  };
  const [a,b,h]=shade.local(house,frame),own=seen([1500,-2300,900]),lens=seen([1190,-1905,541]);
  for(const place of [own,lens]){
    assert.ok(Math.abs(place[0]-((a-128)/2+512))<1e-6&&Math.abs(place[1]-((b+64)/2+512))<1e-6&&Math.abs(place[2]-h)<1e-6);
  }
  const m=shade.placed('near','front');
  assert.deepEqual([m[3],m[7],m[11],m[15]],[0,1024,1024,1536],'and where its shadows and its sky lie');
});

test('the shade is one picture more for the air pass, read without derivatives',()=>{
  for(const text of [SUN_SHADE_GLSL,CITY_HEIGHT_GLSL]){
    assert.equal(text.match(/uniform\s+sampler2D/g).length,1);
    assert.doesNotMatch(text,/\btexture\s*\(|dFdx|dFdy|fwidth/);
    assert.match(text,/precision highp sampler2D;[\s\S]*u_shadeField;\s*precision lowp sampler2D;/,'heights do not fit into eight bits');
  }
  assert.match(SUN_SHADE_GLSL,/float sunShade\(vec3 ec,float d\)\{return shadeSeen\.x;\}[\s\S]*float skyShade\(vec3 ec,float d\)\{return shadeSeen\.y;\}/,'whoever asks reads the answer');
  const body=atmosphereShader({streets:true}),main=body.slice(body.indexOf('void main(){')),at=text=>main.indexOf(text);
  assert.equal(main.split('seeShade(').length,2,'which is looked up once');
  assert.ok(at('seeShade(')>0&&at('seeShade(')<at('surfaceField(')&&at('surfaceField(')<at('cityShade('),'before a surface is painted, and laid on it after');
  assert.doesNotMatch(SUN_SHADE_GLSL,/gl_FragCoord\.xy\s*,\s*vec2\(/,'pictures give way to each other in one tone, not in a pattern of pixels');
});

test('shadows are deep at noon, faint on the ground at sunset and gone under cloud',()=>{
  const shade=(time,weather)=>lookParameters({time,weather}).shade;
  const left=({ground})=>(1-ground)**.55;   // what of a colour stays where the sun is taken away
  assert.ok(left(shade('noon','clear'))>.28&&left(shade('noon','clear'))<.42);
  assert.ok(left(shade('morning','clear'))>left(shade('noon','clear')));
  assert.ok(left(shade('sunset','clear'))>.7&&shade('sunset','clear').wall>.75,'a low sun still lights the walls that face it');
  assert.ok(left(shade('noon','cloudy'))>.93);
  assert.equal(shade('night','clear').strength,0);
  const {sun,sky}=shade('sunset','clear');
  assert.ok(sun[0]/sun[2]>1.6&&sky[2]>sky[0],'warm light and cool shade');
});

test('the golden hour is whole at sunset, a part of morning and afternoon, and gone at noon, by night and under cloud',()=>{
  const low=(time,weather='clear')=>lookParameters({time,weather}).shade.low;
  assert.ok(low('sunset')>.9);
  assert.ok(low('morning')>.35&&low('morning')<.85&&low('afternoon')>.15&&low('afternoon')<low('morning'));
  assert.equal(low('noon'),0);assert.equal(low('night'),0);assert.ok(low('sunset','cloudy')<.05);
  for(const time of ['sunset','morning','afternoon']){
    const {lowSun,lowSky}=lookParameters({time,weather:'clear'}).shade,bright=([r,g,b])=>.2126*r+.7152*g+.0722*b;
    assert.ok(lowSun[0]>lowSun[1]&&lowSun[1]>lowSun[2]&&lowSky[2]>lowSky[0],time);
    assert.ok(Math.abs(bright(lowSun)-1)<.04&&Math.abs(bright(lowSky)-1)<.05,'colours only: how much there is of each is the shader\'s');
  }
});

test('a ridge takes the low sun from what lies behind it, as far as the sun lets its shadow reach',()=>{
  const span=64,metres=100,tangent=.1,heights=new Float32Array(span*span);
  for(let row=0;row<span;row++)heights[row*span+40]=300;
  const field=hillField(heights,span,metres,tangent),shadow=col=>field[(20*span+col)*4],facing=col=>field[(20*span+col)*4+1];
  assert.ok(Math.abs(shadow(30)-(300-10*metres*tangent))<1e-3,'ten steps behind it');
  assert.ok(shadow(12)>0&&shadow(9)<0,'thirty steps long');
  assert.ok(shadow(45)<=0,'nothing towards the sun');
  assert.ok(shadow(40)<300,'and none on itself');
  const flat=Math.sin(Math.atan(tangent));
  assert.ok(Math.abs(facing(10)-flat)<1e-6&&facing(41)>.7&&facing(39)===0,'level, towards it, away from it');
});

test('sixteen bits hold the heights to half a metre',()=>{
  const read=h=>{const e=h>>10&31,m=h&1023;return (h&0x8000?-1:1)*(e?2**(e-15)*(1+m/1024):0);};
  for(const v of [0,1,.1045,-37.25,412.4,1950,-9000])assert.ok(Math.abs(read(half(v))-v)<=Math.max(.0002,Math.abs(v)/2000),`${v}: ${read(half(v))}`);
  assert.equal(read(half(1e9)),65504);
});

test('watch overview reuses the terrain frame at phone altitude, and resets for a new city or sun',()=>{
  class V {
    constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
    static fromRadians(lon,lat,h,world,out){return Object.assign(out,{x:lon*6371000,y:lat*6371000,z:h});}
    static clone(v,out){return Object.assign(out,v);}
    static distance(a,b){return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);}
    static dot(a,b){return a.x*b.x+a.y*b.y+a.z*b.z;}
    static angleBetween(a,b){return Math.abs(a.x-b.x);}
    static cross(a,b,out){return Object.assign(out,{x:a.y*b.z-a.z*b.y,y:a.z*b.x-a.x*b.z,z:a.x*b.y-a.y*b.x});}
    static normalize(v,out){return this.clone(v,out);}
  }
  const camera={positionWC:new V(0,0,53470),positionCartographic:{longitude:0,latitude:0,height:53470}};
  const shade=new SunShade({Cartesian3:V,Cartesian4:class{},Matrix4:class{}},{camera},{reach:24000});
  const sun=new V(.8,0,.6),up=new V(0,0,1);
  shade.aim(sun,up);
  const seoul=shade.frame;
  shade.aim(sun,up);
  assert.equal(shade.frame,seoul,'a stationary camera cannot restart 65,536 terrain samples every frame');
  camera.positionCartographic.height=camera.positionWC.z=91000;
  camera.positionWC.x=4000;camera.positionCartographic.longitude=4000/6371000;
  shade.aim(sun,up);
  assert.equal(shade.frame,seoul);
  camera.positionWC.x=300000;camera.positionCartographic.longitude=300000/6371000;
  shade.aim(sun,up);
  const ulsan=shade.frame;
  assert.notEqual(ulsan,seoul);
  shade.aim(new V(.6,0,.8),up);
  assert.notEqual(shade.frame,ulsan);
});

test('unavailable hill tiles back off instead of rebuilding the height grid every frame and recover',async()=>{
  const C={Matrix4:class{},Cartesian3:{angleBetween:()=>0},Cartographic:{fromCartesian:()=>({longitude:2.2,latitude:.65,height:40})}};
  const frame={origin:{},x:{x:1,y:0,z:0},y:{x:0,y:1,z:0},tangent:.2};
  let ready=false,now=0;
  const scene={globe:{terrainProvider:{metadata:{},requestTileGeometry:async()=>ready?{_width:2,_height:2,_buffer:[1,2,3,4]}:null}}};
  const hills=new HillShade(C,scene,{span:8,metres:140,level:11},{now:()=>now});
  const tick=()=>hills.update(frame,[0,0,55000],[1,0],1,32);
  tick();await new Promise(done=>setTimeout(done,10));
  now=40;tick();assert.equal(hills.job,null);
  ready=true;now=30000;tick();await new Promise(done=>setTimeout(done,12));
  assert.equal(tick(),true);assert.ok(hills.front);hills.clear();
});

test('without the packaged terrain, or when none of it comes, the hills throw no shadow',async()=>{
  const C={Matrix4:class{},Cartesian3:{angleBetween:()=>0},Cartographic:{fromCartesian:()=>({longitude:2.2,latitude:.65,height:40})}};
  const x={x:1,y:0,z:0},frame={origin:{},x,y:{x:0,y:1,z:0},up:{x:0,y:0,z:1},sun:{},tangent:.12},scene={globe:{terrainProvider:{}},requestRender(){}};
  const plan={span:16,metres:140,level:11},hills=new HillShade(C,scene,plan);
  assert.equal(hills.update(frame,[0,0,300],[1,0],1,16),false);assert.equal(hills.job,null);
  let asked=0;
  scene.globe.terrainProvider={metadata:{},requestTileGeometry(){asked++;return Promise.reject(new Error('gone'));}};
  hills.update(frame,[0,0,300],[1,0],1,16);
  await new Promise(done=>setTimeout(done,5));
  assert.ok(asked>0&&!hills.made&&!hills.front&&hills.job===null);
  // Heights that come make a picture, which eases in and is not made again for a small step of the eye.
  const good=new HillShade(C,scene,plan);
  scene.globe.terrainProvider.requestTileGeometry=()=>Promise.resolve({_width:3,_height:3,_buffer:new Float32Array(9).fill(55)});
  good.update(frame,[0,0,300],[1,0],1,16);await new Promise(done=>setTimeout(done,5));
  assert.equal(good.update(frame,[0,0,300],[1,0],1,16),true);assert.equal(good.presence,0);
  good.update(frame,[90,0,300],[1,0],1,100);assert.ok(good.presence>0&&good.presence<.2);assert.equal(good.job,null);
  good.update(frame,[90,0,300],[1,0],0,100);assert.ok(good.presence<.07,'gone again when the sun is high');
});
