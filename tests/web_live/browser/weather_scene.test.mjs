// Rain, snow and fog as they are seen: the drops round the eye, the uneven air behind them, what they
// leave on the city, and the way one weather goes over into the next.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PrecipitationVolume,precipitationSeeds,dropLight,RAIN_VERTEX,RAIN_FRAGMENT} from '../../../visualization/web/precipitation_volume.js';
import {mixLooks,dissolve,fogOf,DISSOLVE_S} from '../../../visualization/web/weather_change.js';
import {AIR_BANKS_GLSL} from '../../../visualization/web/air_banks_shader.js';
import {WEATHER_SURFACE_GLSL} from '../../../visualization/web/weather_surface_shader.js';
import {atmosphereShader} from '../../../visualization/web/atmosphere_pass.js';
import {lookParameters} from '../../../visualization/web/scene_look.js';

const look=(weather,time='noon')=>lookParameters({style:'realistic',time,weather,quality:'medium'},'medium');

test('one weather goes over into the next in every number, and directions are never mixed',()=>{
  const dry=look('fair'),wet=look('rain','sunset'),half=mixLooks(dry,wet,.5);
  assert.ok(Math.abs(half.precipitation.rain-wet.precipitation.rain/2)<1e-12);
  assert.ok(Math.abs(half.haze.extinction-(dry.haze.extinction+wet.haze.extinction)/2)<1e-12);
  assert.ok(Math.abs(half.tones.horizon[1]-(dry.tones.horizon[1]+wet.tones.horizon[1])/2)<1e-12);
  assert.equal(half.sun,wet.sun);assert.equal(half.light.vector,wet.light.vector);
  assert.equal(half.look,wet.look);assert.equal(half.quality,wet.quality);
  assert.deepEqual(Object.keys(half),Object.keys(wet),'whoever reads the look finds everything in it');
  assert.equal(dry.precipitation.rain,0,'neither look is written to');
});

test('a weather change starts at the last picture, ends at the new look and takes about two seconds',()=>{
  assert.ok(DISSOLVE_S>=1&&DISSOLVE_S<=2.5);
  const from=look('rain'),to=look('snow'),at=dissolve(from,to,1000);
  assert.equal(at(1000).precipitation.rain,from.precipitation.rain);
  let last=from.precipitation.rain;
  for(let t=100;t<1000*DISSOLVE_S;t+=100){
    const now=at(1000+t).precipitation;
    assert.ok(now.rain<=last&&last-now.rain<.12*from.precipitation.rain,'no step between two pictures');
    last=now.rain;
  }
  assert.equal(at(1000+1000*DISSOLVE_S),null);
  assert.equal(dissolve(null,to,0),null,'the first look of a session is there at once');
  assert.equal(dissolve(to,to,0),null);
});

test('the picture follows a slider while it is drawn along, and one step runs on into the next',()=>{
  const at=amount=>lookParameters({style:'realistic',time:'noon',weather:'rain',amount,quality:'medium'},'medium');
  const rate=p=>p.precipitation.rain,first=at(1),last=at(60);
  // One step: under way at once, no jump, whole in the end.
  const one=dissolve(first,last,0),share=t=>(rate(one(t))-rate(first))/(rate(last)-rate(first));
  assert.equal(share(0),0);
  assert.ok(share(100)>.2&&share(300)>.6&&share(1700)>.99);
  assert.equal(one(1000*DISSOLVE_S),null);
  // Another step every fiftieth of a second for a second and a half, the picture drawn in between.
  let shown=first;
  for(let k=1;k<=75;k++){
    const next=dissolve(shown,at(1+59*k/75),k*20)(k*20+20),moved=rate(next)-rate(shown);
    assert.ok(moved>=0&&moved<.04,'no step can be seen');
    shown=next;
  }
  assert.ok(rate(shown)>.85*rate(last),'close behind the hand when it stops');
});

test('fog lies in the low ground in the weather of that name only, and rises and goes with the change',()=>{
  assert.equal(fogOf(look('fog')),1);
  for(const weather of ['clear','fair','cloudy','haze','rain','snow'])assert.equal(fogOf(look(weather)),0);
  const lifting=dissolve(look('fog'),look('clear'),0);
  let last=1;
  for(let t=0;t<1000*DISSOLVE_S;t+=100){const now=fogOf(lifting(t));assert.ok(now<=last&&last-now<.12);last=now;}
  // A change that is itself interrupted goes on from where it stood.
  const half=lifting(500*DISSOLVE_S);
  assert.ok(Math.abs(fogOf(dissolve(half,look('fog'),0)(0))-fogOf(half))<1e-9);
});

test('a drop is about as bright as the air behind it: seen before a wall, hardly before the sky',()=>{
  const drop={},flake={},p=look('rain');
  dropLight(p,300,drop,flake);
  for(const k of ['x','y','z'])assert.ok(drop[k]>.5&&drop[k]<.98&&flake[k]<=1);
  const night=look('rain','night'),low={},high={};
  dropLight(night,60,low,flake);dropLight(night,900,high,flake);
  assert.ok(low.x<drop.x*.75,'dark at night');
  assert.ok(low.x-high.x>.1&&low.z-high.z<.06,'warm where the street lamps reach');
});

test('drops stand in three boxes ahead of the lens and hand over to one another',()=>{
  const seeds=precipitationSeeds(15360),count=[0,0,0];
  for(let i=1;i<seeds.length;i+=4)count[Math.floor(seeds[i])]++;
  assert.ok(count[0]>1000&&count[1]>2*count[0]&&count[2]>2*count[0],'few of them near, where one covers many pixels');
  assert.match(RAIN_VERTEX,/vec3 centre=-vec3\(localToEye\[0\]\.z,localToEye\[1\]\.z,localToEye\[2\]\.z\)\*span\*/);
  // Nothing is drawn at the faces of a box, where its copies change places.
  assert.match(RAIN_VERTEX,/edge=1\.-smoothstep\(\.7\d,\.98,max\(face\.x,max\(face\.y,face\.z\)\)\)/);
  // Flying faster makes streaks longer only up to a point, and thins the nearest: no tunnel round the eye.
  assert.match(RAIN_VERTEX,/trail=min\(trail,mix\(\d+\.,\d+\.,flake\)\*pixelScale\)/);
  assert.match(RAIN_VERTEX,/smoothstep\(12\.,60\.,flying\)/);
});

function scene(){
  class V{constructor(x=0,y=0,z=0,w=0){Object.assign(this,{x,y,z,w});}
    static clone(v,r=new V()){r.x=v.x;r.y=v.y;r.z=v.z;return r;}}
  const made=[],gone=[];
  const kept=name=>class{constructor(options){Object.assign(this,options);this.name=name;made.push(name);}destroy(){gone.push(name);}};
  class DrawCommand{constructor(options){Object.assign(this,options);}}
  const C={Cartesian3:V,Cartesian4:V,DrawCommand,Buffer:{createVertexBuffer:options=>options},BufferUsage:{STATIC_DRAW:1},
    ComponentDatatype:{FLOAT:5126},VertexArray:kept('array'),ShaderSource:class{constructor(o){Object.assign(this,o);}},
    ShaderProgram:{fromCache:options=>new (kept('program'))(options)},Pass:{OVERLAY:13},PrimitiveType:{TRIANGLE_STRIP:5},
    RenderState:{fromCache:state=>state},BlendEquation:{ADD:1},BlendFunction:{ONE:1,ZERO:0,ONE_MINUS_SOURCE_ALPHA:2},SceneMode:{SCENE3D:3}};
  const list=[],host={camera:{positionWC:new V(1,2,3)},context:{defaultTexture:'white'},requestRender(){},
    primitives:{add:p=>{list.push(p);return p;},remove:p=>{list.splice(list.indexOf(p),1);p.destroy();}}};
  const v={view:{x:0,y:0,z:10},weather:{x:0,y:0},east:new V(1,0,0),north:new V(0,1,0)};
  return {C,host,list,made,gone,v};
}

test('the cover prepares one hidden rain and snow program, reused across clear weather',()=>{
  const {C,host,list,made,gone,v}=scene(),rain=new PrecipitationVolume(C,host,640);
  const frame={passes:{render:true},mode:3,context:host.context,useLogDepth:true,frameNumber:1,commandList:[]};
  let calls=0;
  C.DrawCommand.prototype.aerodtParallelCompile={warm:()=>++calls>=2};
  rain.prepare();
  assert.equal(list.length,0);
  host.aerodtCovered=true;
  rain.prepare();rain.prepare();
  assert.equal(list.length,1);
  rain.update(look('clear'),v,200,true);
  list[0].update(frame);list[0].update(frame);
  assert.equal(calls,2);
  assert.equal(frame.commandList.length,0);
  assert.equal(rain.lastTime,null);
  host.aerodtCovered=false;
  for(const weather of ['rain','clear','snow']){
    rain.update(look(weather),v,200,true);
    list[0].update(frame);
  }
  assert.equal(calls,2);
  assert.equal(frame.commandList.length,2);
  assert.equal(frame.commandList[0],frame.commandList[1]);
  assert.deepEqual(made,['array','program']);
  rain.destroy();assert.deepEqual(gone,made);
});

test('rain is one draw after the air pass, only in the picture itself, and waits for its program',()=>{
  const {C,host,list,made,gone,v}=scene(),rain=new PrecipitationVolume(C,host,640);
  rain.update(look('rain'),v,200,true);
  const [primitive]=list,frame={passes:{render:true},mode:3,context:host.context,useLogDepth:true,frameNumber:1,commandList:[]};
  let linked=false;C.DrawCommand.prototype.aerodtParallelCompile={warm:()=>linked};
  primitive.update(frame);
  assert.equal(frame.commandList.length,0,'no picture waits for the graphics driver');
  linked=true;
  primitive.update({...frame,passes:{pick:true}});primitive.update({...frame,mode:2});
  assert.equal(frame.commandList.length,0,'nobody picks a drop, and a flat map has no rain');
  primitive.update(frame);
  const [command]=frame.commandList;
  assert.equal(command.pass,13,'over the finished picture: never hazed or graded, on phones as on computers');
  assert.equal(command.count*command.instanceCount,4*(640+42));
  assert.equal(command.renderState.depthMask,false);
  // The picture's own depth, asked for at every draw: a resize replaces it.
  assert.equal(command.uniformMap.u_sceneDepth(),'white');
  const depth={isDestroyed:()=>false};
  host._environmentState={useGlobeDepthFramebuffer:true};
  host._view={globeDepth:{colorFramebufferManager:{getDepthStencilTexture:()=>depth}}};
  assert.equal(command.uniformMap.u_sceneDepth(),depth);
  // Every uniform the two programs declare is supplied, and nothing else.
  const declared=new Set([...(RAIN_VERTEX+RAIN_FRAGMENT).matchAll(/^uniform \w+ (u_\w+)(?:\[\d+\])?;/gm)].map(m=>m[1]));
  assert.deepEqual(Object.keys(command.uniformMap).sort(),[...declared].sort());
  primitive.update({...frame,useLogDepth:false});
  assert.deepEqual(gone,['array','program'],'another way to write the depth needs another way to read it');
  assert.equal(made.length,4);
  rain.update(look('clear'),v,200,true);
  assert.equal(primitive.show,false);
  rain.destroy();
  assert.equal(list.length,0);assert.equal(gone.length,4);
});

test('the uneven air is read once for city and sky, in few places, and takes no derivative',()=>{
  for(const streets of [true,false]){
    const text=atmosphereShader({streets});
    assert.equal((text.match(/=airBanks\(/g)??[]).length,1);
    assert.match(text,/#define BANK_STEPS [3-6]\n/);
    // Over the even haze, under whatever is transparent and near.
    assert.ok(text.indexOf('=airBanks(')>text.lastIndexOf('color=mix(color,haze,airOpacity);'));
    assert.ok(text.indexOf('=airBanks(')<text.indexOf('color=foreground.rgb+(1.-foreground.a)*color;'));
  }
  assert.doesNotMatch(AIR_BANKS_GLSL+WEATHER_SURFACE_GLSL,/dFdx|dFdy|fwidth|[^A-Za-z]texture\(/);
  // It is over the ground and moves with the wind, not with the camera, and leans the way the drops fall.
  assert.match(AIR_BANKS_GLSL,/u_view\.xy\+u_weather\.xy\+course\*s-u_lean\.xy\*/);
  // Only differences of the shared picture count: one that failed to load is white, and gives the average.
  assert.match(AIR_BANKS_GLSL,/cell\.a-cell\.b-\.046/);assert.match(AIR_BANKS_GLSL,/cell\.r-cell\.g/);
  assert.equal(AIR_BANKS_GLSL.split('textureLod(').length-1,1,'one read a step: every pixel of the picture takes them all');
  assert.match(AIR_BANKS_GLSL,/parts=float\(BANK_STEPS\)-1\.\+fog;/,'a read less without fog, and the last part shrinks to nothing on the way there');
});

test('snow lies on everything that faces up as far as the eye reaches, not on walls, and roads are driven through it',()=>{
  const text=atmosphereShader({streets:true});
  // It ends only where the haze has hidden everything: no white ring in the middle of the city.
  const depth=Number(text.match(/if\(u_weather\.z\+u_weather\.w>0\.&&d\*u_haze\.x\*exp\(-max\(0\.,h0\)\/u_haze\.y\)<(\d+(?:\.\d*)?)\)\{\s*weatherLaid=1\.;[^\n]*\n(?:\s*growing=color;\n)?\s*color=citySurface/)[1]);
  assert.ok(Math.exp(-depth)<.01,'less than a hundredth of it is still seen there');
  const snow=WEATHER_SURFACE_GLSL.slice(WEATHER_SURFACE_GLSL.indexOf('if(u_weather.w>0.&&'));
  assert.match(snow,/coat>\.003/);
  assert.match(WEATHER_SURFACE_GLSL,/float slope=smoothstep\(\.34,\.64,facing\);\s*float coat=slope\*beyond;/);
  assert.match(snow,/wheelPath|paths/);
  assert.match(snow,/leaves/);
  // A row of pixels along every parapet belongs to the parapet, not to the street behind it.
  assert.match(WEATHER_SURFACE_GLSL,/across=alongSurface\(vec2\(1\.,0\.\),ec\);along=alongSurface\(vec2\(0\.,1\.\),ec\);/);
  assert.match(WEATHER_SURFACE_GLSL,/dot\(a,a\)<dot\(b,b\)\?a:b/);
  // Streets are not drawn on a pale deck or roof that stands over them.
  assert.match(WEATHER_SURFACE_GLSL,/float road=.*mix\(smoothstep\(\.9,\.97,facing\)\*\(1\.-smoothstep\(\.36,\.50,own\)\*smoothstep\(17\.,20\.,raised\)\),1\.,earth\);/);
  // Swept as well: whatever is raised, level and as dark by day as only asphalt is.
  assert.match(WEATHER_SURFACE_GLSL,/float own=luma\/mix\(\.34,1\.,u_sun\.z\);/);
  assert.match(WEATHER_SURFACE_GLSL,/float swept=\(1\.-earth\)\*step\(\.5,raised\)\*grey/);
  // A stream is told from its bank by colour, which only the day shows.
  assert.match(WEATHER_SURFACE_GLSL,/float pool=.*[\s\S]*?smoothstep\(\.35,\.8,u_sun\.z\):0\.;/);
  assert.match(WEATHER_SURFACE_GLSL,/float laid=weatherLaid\*earth;/,'the ground\'s own shader may dress the ground instead');
  assert.match(WEATHER_SURFACE_GLSL,/mine=1\.-laid\*\(1\.-road\);/,'but the roads are dressed here');
  assert.match(WEATHER_SURFACE_GLSL,/laid\*=smoothstep\(\.1,\.6,u_sun\.z\);/,'and so is the snow of the night');
});
