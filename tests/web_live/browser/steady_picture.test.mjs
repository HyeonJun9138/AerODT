import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ATMOSPHERE_STAGE} from '../../../visualization/web/atmosphere_pass.js';
import {EXPOSURE_STAGE,FlightExposure,STEADY_STAGE} from '../../../visualization/web/flight_exposure.js';
import {LiveGlobe} from '../../../visualization/web/globe.js';
import {CRISP,KEEP,LINGER_MS,SETTLE_MS,STEADY_SHADER,SteadyPicture,shareAfter} from '../../../visualization/web/steady_picture.js';

const looking=(yaw,position)=>{
  const c=Math.cos(yaw),s=Math.sin(yaw),right=[c,-s,0],up=[0,0,1],back=[-s,-c,0];
  return {position,rotation:[right[0],up[0],back[0],right[1],up[1],back[1],right[2],up[2],back[2]]};
};
const FX=1.3,FY=2.3;

test('a view that comes to rest goes back to the plain picture gently, and all the way',()=>{
  assert.equal(shareAfter(0),KEEP);
  let last=KEEP;
  for(let ms=30;ms<SETTLE_MS;ms+=30){const share=shareAfter(ms);assert.ok(share<last&&share>0);last=share;}
  assert.equal(shareAfter(SETTLE_MS),0);
  assert.equal(shareAfter(Infinity),0,'a view that never moved');
  // The mean of the last twenty pictures: two thirds of a second at thirty a second, and a view that rests is plain sooner.
  assert.ok(KEEP>=.94&&KEEP<=.955&&SETTLE_MS<=500);
});

test('the curve the past is read with gives back what it is given',()=>{
  const at=f=>{const f2=f*f,f3=f2*f,k=CRISP;return [k*(2*f2-f3-f),(2-k)*f3+(k-3)*f2+1,(k-2)*f3+(3-2*k)*f2+k*f,k*(f3-f2)];};
  for(let f=0;f<=1;f+=.05)assert.ok(Math.abs(at(f).reduce((a,b)=>a+b)-1)<1e-12);
  assert.deepEqual(at(0).map(Math.abs),[0,1,0,0],'nothing moved: the very texel');
  assert.ok(Math.abs(at(1)[2]-1)<1e-12);
  // Read again and again a hair beside its place a row of windows would be gone within a second with a plain mean of two
  // texels. One that gives back more than there was keeps the trembling too: with .9 the far city trembled nearly twice as
  // much as with .5 (measured 2026-12-31), and nothing that was read once may grow.
  const kept=(f,every=4)=>{const w=at(f);let re=0,im=0;for(let i=0;i<4;i++){const a=2*Math.PI/every*(i-1-f);re+=w[i]*Math.cos(a);im+=w[i]*Math.sin(a);}return Math.hypot(re,im);};
  for(const f of [.1,.3,.5]){assert.ok(kept(f)>.86,`a row of four pixels at ${f}: ${kept(f)}`);for(let every=2;every<40;every++)assert.ok(kept(f,every)<=1.0005,`${every} pixels at ${f}: ${kept(f,every)}`);}
  assert.match(STEADY_SHADER,/clamp\(past,low,high\)/);
  assert.match(STEADY_SHADER,/float off=unlike\(past,kept\)/);
  assert.match(STEADY_SHADER,/keep\*=1\.-\(1\.-trust\)\*smoothstep\(\.02,\.1,off\);/,'what was something else is not laid over a car that drives by');
});

test('no whole number stands among the fractions of the program',()=>{
  // 1*keep is no product in this language: the program does not link, and the map stands still.
  const code=STEADY_SHADER.replace(/\/\/.*$/gm,'');
  for(const [,left] of code.matchAll(/(?<![\w.\[])(\d+)\*[a-z]/g))assert.fail(`${left}*`);
  for(const [text] of code.matchAll(/(?:clamp|smoothstep|step|mix|max|min)\((?:[^()]|\([^()]*\))*\)/g))
    if(!/ivec|size-1/.test(text))assert.ok(!/[(,]-?\d+[,)]/.test(text),text);
});

// The words of the pass that say how far the past of a far place is believed, with their numbers.
const far=(()=>{
  const number=pattern=>STEADY_SHADER.match(pattern).slice(1).map(Number);
  const [least,octave,eighths,most]=number(/float reach\(float metres\)\{return clamp\(\(log2\(max\(metres,([\d.]+)\)\)-([\d.]+)\)\*([\d.]+),0\.,([\d.]+)\);\}/);
  const [range,holds]=number(/([\d.]+)\*told\+([\d.]+)\+doubt\);/),[step]=number(/doubt\+([\d.]+)\*sign\(way\)/),[from,gone]=number(/trust\*=1\.-smoothstep\(([\d.]+),([\d.]+),abs\(doubt\)\)/);
  const [aside,slack]=number(/min\(abs\(due\.x-([\d.]+)\),abs\(due\.y-[\d.]+\)\)>([\d.]+)/);
  const reach=metres=>Math.min(most,Math.max(0,(Math.log2(Math.max(metres,least))-octave)*eighths));
  const clamp=(x,a,b)=>Math.min(b,Math.max(a,x)),half=x=>{const e=Math.floor(Math.log2(Math.max(x,1e-9)))-10;return Math.round(x/2**e)*2**e;};
  return {
    told:(metres,doubt)=>half(range*Math.floor(reach(metres))+holds+doubt),
    read:kept=>{const level=Math.floor(kept/range);return {level,doubt:kept-range*level-holds};},
    same:(kept,metres)=>Math.abs(reach(metres)-Math.floor(kept/range)-aside)<=slack,
    next:(doubt,way)=>way?clamp(doubt+step*Math.sign(way),-holds,holds):Math.trunc(.5*doubt),
    trust:doubt=>{const t=clamp((Math.abs(doubt)-from)/(gone-from),0,1);return 1-t*t*(3-2*t);},
  };
})();

test('beside its colour each pixel of the past says to the last digit how far off it was and how it stood with the doubt',()=>{
  for(let metres=4;metres<3e6;metres*=1.07)for(let doubt=-7;doubt<=7;doubt++){
    const kept=far.told(metres,doubt),{level,doubt:back}=far.read(kept);
    assert.equal(back,doubt,`${metres} m`);assert.ok(level>=0&&level<=124&&kept<2048);
    if(metres>400)assert.ok(kept>2,'what a pixel drawn as it is leaves there (its own opacity, one at most) is told from it');
  }
  // From one picture to the next a place a kilometre off comes nearer by a few metres; an aircraft before the city, or the
  // far bank behind a house that goes by, is somewhere else.
  for(let metres=500;metres<40000;metres*=1.013){
    const kept=far.told(metres,0);
    for(const now of [.98,1,1.02])assert.ok(far.same(kept,metres*now),`${metres} m, then ${now} of it`);
    for(const now of [.5,.75,1.35,2,1e5])assert.ok(!far.same(kept,metres*now),`${metres} m, then ${now} of it`);
  }
});

test('far off chance does not end the belief in the past, a change that lasts does within three pictures',()=>{
  // A pixel of a stepped house front, a third of its pictures too bright, a third too dark, in any order.
  let seed=7,doubt=0,lost=0;const chance=()=>(seed=(seed*16807)%2147483647)/2147483647;
  for(let i=0;i<30000;i++){const r=chance();doubt=far.next(doubt,r<1/3?1:r<2/3?-1:0);if(far.trust(doubt)<.5)lost++;}
  assert.ok(lost/30000<.12,`${lost/300} in a hundred pictures`);
  doubt=0;const shown=[];
  for(let i=0;i<5;i++){doubt=far.next(doubt,1);shown.push(far.trust(doubt));}
  assert.ok(shown[0]===1&&shown[2]===0&&shown[4]===0,`a car comes: ${shown.map(x=>x.toFixed(2))}`);
  let after=0;while(far.trust(doubt=far.next(doubt,0))<1)after++;
  assert.ok(after<=1,'and the past is that of the car');
  // A change of hue alone is one too, and near things, the followed aircraft and what is told of with its way keep the rule for them.
  assert.match(STEADY_SHADER,/float way=abs\(by\.y\)>abs\(by\.z\)\?by\.y:by\.z;\s*if\(abs\(by\.x\)>=abs\(way\)\)way=by\.x;/);
  const [,from,whole]=STEADY_SHADER.match(/trust=sky\|\|near>0\.\|\|aside\?0\.:smoothstep\((\d+)\.,(\d+)\.,-ec\.z\)/).map(Number);
  assert.ok(whole>from);
  // The cars of the streets are gone before it begins: kept as it is, the past would rub them out.
  const cars=Number(readFileSync(new URL('../../../visualization/web/street_traffic.js',import.meta.url),'utf8').match(/this\.small\?490:(\d+)/)[1]);
  assert.ok(from>=cars,`${from} m, cars to ${cars} m`);
  assert.match(STEADY_SHADER,/closest=far;aside=true;then\.xyz=/);
  assert.match(STEADY_SHADER,/kept=mix\(kept,past,trust\);/);
});

function rig({mode=3,off=false,frontLayer=false,support=true}={}){
  const stages=[],log={copies:0,made:0,gone:0,asked:0};
  const collection={get length(){return stages.length;},get:i=>stages[i],add:s=>(stages.push(s),s),remove:s=>{const i=stages.indexOf(s);if(i>=0)stages.splice(i,1);return i>=0;}};
  class Cartesian{
    constructor(x=0,y=0,z=0,w=0){Object.assign(this,{x,y,z,w});}
    static clone(a,out){out.x=a.x;out.y=a.y;out.z=a.z;return out;}
    static subtract(a,b,out){out.x=a.x-b.x;out.y=a.y-b.y;out.z=a.z-b.z;return out;}
  }
  const by=(m,p,w,out)=>{const {x,y,z}=p;out.x=m[0]*x+m[4]*y+m[8]*z+m[12]*w;out.y=m[1]*x+m[5]*y+m[9]*z+m[13]*w;out.z=m[2]*x+m[6]*y+m[10]*z+m[14]*w;return out;};
  class Matrix4 extends Array{
    static fromArray(from,_,out){for(let i=0;i<16;i++)out[i]=from[i];return out;}
    static multiplyByPoint(m,p,out){return by(m,p,1,out);}
    static clone(m,out){for(let i=0;i<16;i++)out[i]=m[i];return out;}
    static multiply(a,b,out){const m=[];for(let c=0;c<4;c++)for(let r=0;r<4;r++){let sum=0;for(let k=0;k<4;k++)sum+=a[4*k+r]*b[4*c+k];m.push(sum);}return Matrix4.clone(m,out);}
    static inverse(m,out){
      const n=new Array(16).fill(0);n[15]=1;
      for(let r=0;r<3;r++){for(let c=0;c<3;c++)n[4*c+r]=m[4*r+c];n[12+r]=-(m[4*r]*m[12]+m[4*r+1]*m[13]+m[4*r+2]*m[14]);}
      return Matrix4.clone(n,out);
    }
  }
  const size={width:1600,height:900};
  const C={SceneMode:{SCENE3D:3},Matrix4,Cartesian3:Cartesian,Cartesian4:Cartesian,PixelFormat:{RGBA:'rgba'},PixelDatatype:{HALF_FLOAT:'half'},
    TextureWrap:{CLAMP_TO_EDGE:'edge'},TextureMinificationFilter:{LINEAR:'linear'},TextureMagnificationFilter:{LINEAR:'linear'},
    Sampler:class{constructor(o){Object.assign(this,o);}},
    Texture:class{constructor(o){Object.assign(this,o);log.made++;}copyFromFramebuffer(...at){log.copies++;log.copied=at;}destroy(){log.gone++;}},
    PostProcessStage:class{
      constructor(o){Object.assign(this,o,{enabled:true,ready:true,drawn:[]});}
      get outputTexture(){return {...size};}
      execute(){const u=this.uniforms;this.drawn.push({share:u.u_steady().x,front:u.u_steady().y,own:u.u_steady().z,up:{...u.u_up()},movers:u.u_movers().map(q=>({...q})),ways:u.u_ways().map(q=>({...q})),subject:{...u.u_subject()},before:[...u.u_before()],flown:[...u.u_flown()],past:u.u_past()});}
    }};
  const camera={positionWC:{x:0,y:0,z:0},frustum:{fovy:1,projectionMatrix:{0:FX,5:FY}},viewMatrix:null,positionCartographic:{height:180}};
  const put=(yaw,position)=>{
    const {rotation:r}=looking(yaw,position),p=position,m=new Array(16).fill(0);
    camera.positionWC={x:p[0],y:p[1],z:p[2]};
    for(let c=0;c<3;c++)for(let row=0;row<3;row++)m[4*c+row]=r[3*c+row];
    for(let row=0;row<3;row++)m[12+row]=-(r[row]*p[0]+r[3+row]*p[1]+r[6+row]*p[2]);
    m[15]=1;camera.viewMatrix=m;camera.inverseViewMatrix=Matrix4.inverse(m,[]);
  };
  put(0,[0,0,150]);collection.add({name:ATMOSPHERE_STAGE});
  const scene={mode,camera,context:{defaultTexture:'none',webgl2:support,halfFloatingPointTexture:support,colorBufferHalfFloat:support},postProcessStages:collection,
    requestRender(){log.asked++;},globe:{depthTestAgainstTerrain:true},
    ...(frontLayer?{_environmentState:{useOIT:true},_view:{oit:{_translucentMRTSupport:true,_accumulationTexture:'front',_revealageTexture:'weight',_opaqueTexture:'solid'}}}:{})};
  const steady=new SteadyPicture(C,scene,{off}),stage=()=>stages.find(s=>s.name===STEADY_STAGE),render=()=>{const s=stage();if(s?.enabled)s.execute('context');return s?.drawn.at(-1);};
  // A pan of a third of a pixel a picture, thirty pictures a second.
  const pan=(n,{from=0,turn=2.4e-4,options={}}={})=>{let drawn;for(let i=from+1;i<=from+n;i++){put(i*turn,[0,0,150]);steady.step(i*33,options);drawn=render();}return drawn;};
  return {C,steady,scene,stages,stage,put,pan,render,log,size,camera};
}

test('a plate with a name on it is drawn as it is, whether it stands before everything or among the houses',()=>{
  const asked=STEADY_SHADER.indexOf('vec4 was=u_before*then'),front=STEADY_SHADER.indexOf('if(raw<1e-6)return;');
  const flat=STEADY_SHADER.search(/if\(own<\.9999999&&abs\(u_up\.z\)<\.99999&&\(level\.x&&level\.y\|\|level\.z&&level\.w\|\|level\.x&&level\.z\|\|level\.y&&level\.w\)\)return;/);
  assert.ok(front>0&&flat>front&&asked>flat,'before a place in the pictures before is sought for it');
});

test('a view that moves by parts of a pixel is laid over the pictures before it; one at rest is left alone',()=>{
  const {steady,stage,stages,pan,render,log}=rig();
  steady.step(10);assert.equal(stage(),undefined,'nothing has moved: no pass, no memory');
  const first=pan(1);
  assert.equal(first.share,0,'there is no past yet');assert.equal(log.copies,1);
  const next=pan(3,{from:1});
  assert.equal(next.share,KEEP);assert.equal(next.past.width,1600);
  assert.equal(log.made,1,'one buffer for the past');assert.deepEqual(log.copied,[0,0,0,0,1600,900]);
  assert.deepEqual(stages.map(s=>s.name),[ATMOSPHERE_STAGE,STEADY_STAGE]);
  // The place of a far point goes back by the pan: a third of a pixel of a picture 1600 wide.
  const m=next.before,x=(m[0]*0+m[8]*-1)/(m[3]*0+m[11]*-1);
  assert.ok(Math.abs(Math.abs(x)-FX*2.4e-4)<1e-7);
  let shares=[];
  for(let k=1;k<30;k++){steady.step(4*33+k*33);shares.push(render()?.share);}
  assert.ok(shares[3]<KEEP&&shares[3]>.5&&shares[10]<.25);assert.equal(shares.at(-1),0,'the plain picture');
  assert.ok(log.asked>=10,'and it is asked for though nothing else moves');
  const copies=log.copies;steady.step(4*33+SETTLE_MS+LINGER_MS+40);
  assert.equal(stage().enabled,false);assert.equal(log.gone,1,'the memory goes with the pass');
  render();assert.equal(log.copies,copies);
});

test('a cut, a long wait and another eye begin without a past',()=>{
  const cut=rig();cut.pan(5);cut.put(1.2,[0,0,150]);cut.steady.step(6*33);assert.equal(cut.render().share,0);
  const jump=rig();jump.pan(5);jump.put(5*2.4e-4,[0,900,150]);jump.steady.step(6*33);assert.equal(jump.render().share,0);
  const wait=rig();wait.pan(5);wait.put(6*2.4e-4,[0,0,150]);wait.steady.step(5*33+900);assert.equal(wait.render().share,0);
  const pair=rig();pair.pan(5);const {copies}=pair.log;
  pair.put(.4,[30,0,150]);assert.equal(pair.render().share,0,'a second eye on the same scene');assert.equal(pair.log.copies,copies,'which leaves no past');
  pair.put(6*2.4e-4,[0,0,150]);pair.steady.step(6*33);assert.equal(pair.render().share,KEEP);
});

// An aircraft at a place far from the middle of the earth, as places are, turned about its upright axis.
const body=(yaw,[x,y,z])=>{const c=Math.cos(yaw),s=Math.sin(yaw);return [c,s,0,0,-s,c,0,0,0,0,1,0,x,y,z,1];};
const FAR=[-3040302.5,4049068,3865970.7],from=([x,y,z])=>[FAR[0]+x,FAR[1]+y,FAR[2]+z];
test('what is fixed to the followed aircraft is sought where it was, with the attitude it had',()=>{
  const {put,steady,render,camera}=rig();let drawn;const seen=[],tip=[4,7,1];
  for(let i=1;i<6;i++){
    // It turns by a fifth of a degree a picture under a view that only goes along.
    const at=from([0,30+i*1.7,-2]),m=body(i*.0035,at);
    put(0,from([0,i*1.7,0]));steady.step(i*33,{centre:{x:at[0],y:at[1],z:at[2]},body:m,radius:12});drawn=render();
    const world=[0,1,2].map(r=>m[r]*tip[0]+m[4+r]*tip[1]+m[8+r]*tip[2]+m[12+r]),v=camera.viewMatrix;
    seen.push([0,1,2].map(r=>v[r]*world[0]+v[4+r]*world[1]+v[8+r]*world[2]+v[12+r]));
  }
  assert.equal(drawn.share,KEEP);assert.equal(drawn.own,1);
  assert.ok(Math.abs(drawn.subject.z+30)<1e-6&&drawn.subject.w===12);
  const on=(m,p)=>{const row=r=>m[r]*p[0]+m[4+r]*p[1]+m[8+r]*p[2]+m[12+r];return [row(0)/row(3),row(1)/row(3)];};
  const [then,now]=seen.slice(-2),was=[FX*then[0]/-then[2],FY*then[1]/-then[2]],found=on(drawn.flown,now),still=on(drawn.before,now);
  assert.ok(Math.hypot(found[0]-was[0],found[1]-was[1])<1e-7,'the very place, to a ten-thousandth of a pixel');
  assert.ok(Math.hypot(still[0]-was[0],still[1]-was[1])>.005,'the ground there is somewhere else');
  // Another one is chosen, a hundred metres off: where the first was says nothing of it.
  const near=from([100,38.5,-2]);put(0,from([0,10.2,0]));steady.step(5.5*33,{centre:{x:near[0],y:near[1],z:near[2]},body:body(0,near),radius:12});assert.equal(render().own,0);
  // Not drawn as itself, or looked at from its own seat: what is near is left as it is.
  put(0,from([0,40,-1]));steady.step(6*33,{centre:{x:FAR[0],y:FAR[1]+70,z:FAR[2]},radius:12});assert.equal(render().own,0);
  put(0,from([0,41,-1]));steady.step(7*33,{centre:null,body:body(0,FAR),radius:9.6});drawn=render();
  assert.equal(drawn.own,0);assert.equal(drawn.share,KEEP);assert.deepEqual([drawn.subject.x,drawn.subject.y,drawn.subject.z],[0,0,0]);
});

test('a car, a boat and another aircraft are each sought where they were',()=>{
  const {put,steady,render,camera}=rig(),told=[],roof=[.4,-.3,1.4];let drawn;
  const things=i=>add=>{
    add('car',{x:-3+i*.47,y:60,z:142},2.86,.1);add('parked',{x:9,y:60,z:142},2.86,.1);add('far',{x:0,y:4000,z:140},2.86,.1);
    add('behind',{x:0,y:-60-i,z:142},2.86,.1);add('other',{x:20,y:120-i*2,z:160},9,-1e3);
    if(i>2)add('new',{x:5+i,y:50,z:142},2.86,.1);
  };
  for(let i=1;i<4;i++){
    put(i*.002,[i*.5,0,150]);steady.step(i*33,{movers:things(i)});drawn=render();
    const v=camera.viewMatrix,p=[-3+i*.47+roof[0],60+roof[1],142+roof[2]];told.push([0,1,2].map(r=>v[r]*p[0]+v[4+r]*p[1]+v[8+r]*p[2]+v[12+r]));
  }
  assert.equal(drawn.share,KEEP);assert.equal(drawn.up.w,2,'not what stands still, is a speck, lies behind the eye or has only just come');
  assert.deepEqual(drawn.movers.slice(0,2).map(q=>q.w),[2.86,9]);assert.deepEqual(drawn.ways.slice(0,2).map(q=>q.w),[.1,-1e3]);
  assert.ok(Math.abs(drawn.up.y-1)<1e-3,'up on the screen');
  const [then,now]=told.slice(-2),{x,y,z}=drawn.ways[0],m=drawn.before,q=[now[0]+x,now[1]+y,now[2]+z],row=r=>m[r]*q[0]+m[4+r]*q[1]+m[8+r]*q[2]+m[12+r];
  assert.ok(Math.hypot(row(0)/row(3)-FX*then[0]/-then[2],row(1)/row(3)-FY*then[1]/-then[2])<1e-9,'its roof, to the pixel');
  // Drawn once more without a step nothing has gone anywhere; somewhere else all at once is no way.
  assert.equal(render().up.w,0);
  put(4*.002,[2,0,150]);steady.step(4*33,{movers:add=>{add('car',{x:90,y:60,z:142},2.86,.1);add('other',{x:20,y:112,z:160},9,-1e3);}});
  assert.equal(render().up.w,1);
  const crowd=rig();for(let i=1;i<4;i++){crowd.put(0,[0,0,150]);crowd.put(i*1e-3,[0,0,150]);
    crowd.steady.step(i*33,{movers:add=>{for(let k=0;k<60;k++)add(k,{x:-20+k*.7+i*.3,y:40+k,z:148},2.86,.1);}});drawn=crowd.render();}
  assert.equal(drawn.up.w,24);assert.ok(drawn.movers.every(q=>-q.z<72),'the largest of a crowd');
});

test('the past is sought through the lens it was drawn with, and a lens that zooms moves the picture',()=>{
  const {put,steady,render,camera,log}=rig(),place=[30,200,170];let drawn;
  const zoom=k=>{camera.frustum.projectionMatrix={0:FX*k,5:FY*k,8:.02*k,9:0};};
  for(let i=1;i<4;i++){zoom(1+i*.01);steady.step(i*33);drawn=render();}
  assert.equal(drawn.share,KEEP,'the camera stands, its lens does not');
  zoom(1.05);put(.004,[0,0,150]);steady.step(4*33);drawn=render();
  const v=camera.viewMatrix,m=drawn.before,q=[0,1,2].map(r=>v[r]*place[0]+v[4+r]*place[1]+v[8+r]*place[2]+v[12+r]),row=r=>m[r]*q[0]+m[4+r]*q[1]+m[8+r]*q[2]+m[12+r];
  // The picture before: straight ahead, through the lens of the third step.
  assert.ok(Math.abs(row(0)/row(3)-(FX*1.03*30/200-.02*1.03))<1e-9,'across');assert.ok(Math.abs(row(1)/row(3)-FY*1.03*20/200)<1e-9,'and up');
  // The same place seen through another glass is another eye: a small window beside the picture.
  const {copies}=log;steady.step(5*33);zoom(2);assert.equal(render().share,0);assert.equal(log.copies,copies);
});

test('the map tells of every aircraft but the one it follows, near ones by their size and far ones by their small picture',()=>{
  const at=n=>({x:n,y:0,z:0}),item=(id,o)=>[id,{entity:{entity_id:id,kind:'uam',flight_phase:'cruise'},position:at(id),assetId:'a',...o}],model={show:true};
  const g={tracking:true,selected:1,entityScene:{sizeOf:()=>10},C:{Cartesian3:Object,Matrix4:{getTranslation:(m,out)=>Object.assign(out,m)}},
    items:new Map([item(1,{model}),item(2,{model}),item(3,{model:{show:false},billboard:{show:true,ahead:40}}),item(4,{billboard:{show:false}}),
      item(5,{model,entity:{entity_id:5,kind:'aircraft'}}),item(6,{model,entity:{entity_id:6,kind:'satellite'}}),item(7,{model,entity:{entity_id:7,kind:'uam',flight_phase:'taxi_out'}})])};
  const told=()=>{const l=[];LiveGlobe.prototype.otherAircraft.call(g,(key,p,reach,floor)=>l.push([typeof key==='object'?'flight':key,p.x,reach,floor]));return l;};
  assert.deepEqual(told(),[[2,2,8,-1e3],[3,3,40,-1e3],[5,5,8,-1e3],[7,7,8,.1]]);
  g.items.get(1).model={show:false};g.items.get(1).billboard={show:true,ahead:20};assert.deepEqual(told()[0],[1,1,20,-1e3],'followed from so far that it is a small picture');
  // The aircraft of a single flight is none of the traffic. Let go of, it goes its own way like the others.
  g.items.clear();g.flightLayer={model:{show:true,modelMatrix:at(9)},asset:()=>({size_m:20})};
  assert.deepEqual(told(),[['flight',9,16,-1e3]]);g.flightAnchor=at(9);assert.deepEqual(told(),[]);
});

test('the last digits of a camera that is worked out again do not make another eye of it',()=>{
  const {steady,render,pan,put,camera,log}=rig();pan(4);
  put(5*2.4e-4,[0,0,150]);camera.positionWC={x:1e-7,y:-3e-8,z:150+2e-7};
  steady.step(5*33);camera.positionWC={x:0,y:0,z:150};
  const {copies}=log;assert.equal(render().share,KEEP);assert.equal(log.copies,copies+1);
});

test('it stands between the air and the short exposure, whichever of them comes later',()=>{
  const {C,scene,steady,stages,pan}=rig(),names=()=>stages.map(s=>s.name);
  const exposure=new FlightExposure(C,scene);scene.aerodtAtmosphere={active:true};
  exposure.ready=true;exposure.place();pan(2);assert.deepEqual(names(),[ATMOSPHERE_STAGE,EXPOSURE_STAGE,STEADY_STAGE]);
  exposure.place();assert.deepEqual(names(),[ATMOSPHERE_STAGE,STEADY_STAGE,EXPOSURE_STAGE],'the trails are not taken for the past');
  // The air is put in anew when its program changes: it goes to the end, and the two follow.
  stages.push(stages.shift());pan(2,{from:2});exposure.place();
  assert.deepEqual(names(),[ATMOSPHERE_STAGE,STEADY_STAGE,EXPOSURE_STAGE]);
  steady.destroy();assert.deepEqual(names(),[ATMOSPHERE_STAGE,EXPOSURE_STAGE]);
});

test('another size of the picture keeps the past for its first one',()=>{
  const {pan,size,log}=rig();pan(4);Object.assign(size,{width:1200,height:675});
  const drawn=pan(1,{from:4});assert.equal(drawn.share,KEEP);assert.equal(drawn.past.width,1600);
  assert.equal(pan(1,{from:5}).past.width,1200);assert.deepEqual([log.made,log.gone],[2,1]);
});

test('a slow display, the flat map, a card without the format and a phone do without it',()=>{
  const lean=rig();lean.pan(4,{options:{lean:true}});assert.equal(lean.stage(),undefined);
  const on=rig();on.pan(4);on.pan(1,{from:4,options:{lean:true}});assert.equal(on.steady.share,0,'one that has just become slow');
  const flat=rig({mode:2});flat.pan(4);assert.equal(flat.stage(),undefined);
  for(const how of [{support:false},{off:true}]){const r=rig(how);r.pan(4);assert.equal(r.stage(),undefined);r.steady.rest();r.steady.destroy();}
  assert.equal(rig({frontLayer:true}).pan(3).front,1);
});
