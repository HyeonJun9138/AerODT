import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import test from 'node:test';

const loader=registerHooks({resolve(id,context,next){
  const prefix='/visualization/';
  return id.startsWith(prefix)
    ?next(new URL('../../../../digital_twin/visualization/web/'+id.slice(prefix.length),import.meta.url).href,context)
    :next(id,context);
}});
const {LandingApproach,landingThreats}=await import('../../../../user_application/web/domains/drone/reality_view/landing_approach.js');
loader.deregister();
const {DepartureImageGuard,downwardRgbTile}=await import('../../../../user_application/web/domains/drone/reality_view/landing_camera.js');

const pose=(time_s,height_m=4.8,heading_deg=0)=>({time_s,height_m,heading_deg,north_m:0,east_m:0,
  forecast_motion:{north:0,east:0,up:0,turn:0}});
const track=(id,label,world,velocity,age=0)=>({id,label,world,velocity,age,hits:5,positionSigma:.22,displayAlpha:1});
const marker=(source='H',north_m=2,east_m=1)=>({source,north_m,east_m,u:.5,v:.5,confidence:.95});

test('the landing detector reads the actual downward tile in both pixel transport layouts',()=>{
  const packed=new Uint8Array(72);
  for(let i=0;i<6;i++)packed.fill(i+18,i*12,(i+1)*12);
  const rgb=downwardRgbTile(packed,2);
  assert.equal(rgb.channels,3);
  assert.deepEqual([...rgb.data],Array(12).fill(19));

  const atlas=new Uint8Array(96);
  for(let y=0;y<6;y++)for(let x=0;x<4;x++)atlas.set([10*y+x,0,0,255],4*(4*y+x));
  const rgba=downwardRgbTile(atlas,2);
  assert.equal(rgba.channels,4);
  assert.deepEqual([rgba.data[0],rgba.data[4],rgba.data[8],rgba.data[12]],[52,53,42,43]);
  assert.equal(downwardRgbTile(new Uint8Array(9),2),null);
});

test('a stationary departure view detects an entering foreground and its clearance',()=>{
  const side=80,background=new Uint8Array(side*side*3).fill(44);
  const foreground=background.slice();
  for(let y=13;y<43;y++)for(let x=27;x<39;x++)foreground.set([146,52,61],3*(side*y+x));
  const frame=data=>[{slot:4,image:{data,width:side,height:side,channels:3}}];
  const guard=new DepartureImageGuard();
  assert.equal(guard.observe(frame(background)),null);
  const obstruction=guard.observe(frame(foreground));
  assert.ok(obstruction.relative_deg<0&&obstruction.relative_deg>-40);
  assert.ok(guard.observe(frame(foreground)));
  assert.equal(guard.observe(frame(background)),null);
});

test('distant sidewalk traffic and a settled scenery change cannot keep the departure guard blocked',()=>{
  const side=80,base=new Uint8Array(side*side*3).fill(40);
  const view=data=>[{slot:4,image:{data,width:side,height:side,channels:3}}];
  const guard=new DepartureImageGuard();
  guard.observe(view(base),0);
  const far=base.slice();
  for(let y=29;y<49;y++)for(let x=24;x<41;x++)far.set([127,82,56],3*(side*y+x));
  assert.equal(guard.observe(view(far),.17),null);

  const newFacade=new Uint8Array(side*side*3).fill(86);
  guard.observe(view(newFacade),.34);
  let obstruction;
  for(let i=1;i<=12;i++)obstruction=guard.observe(view(newFacade),.34+.17*i);
  assert.equal(obstruction,null);
  const crossing=newFacade.slice();
  for(let y=10;y<42;y++)for(let x=36;x<48;x++)crossing.set([174,83,85],3*(side*y+x));
  assert.ok(guard.observe(view(crossing),2.55));
});

test('a real departure image obstruction below the rotors inhibits automatic takeoff',()=>{
  const approach=new LandingApproach();
  const optics={markers:[],point:null,departure:{relative_deg:-34}};
  const blocked=approach.observe(pose(1,.2,90),[],optics);
  assert.equal(blocked.departureClear,false);
  assert.equal(blocked.threats[0].bearing_deg,56);
  assert.equal(blocked.threats[0].kind,'motion');
  assert.equal(approach.observe(pose(2,.2,90),[],{markers:[],point:null}).departureClear,true);
});

test('a crossing bird predicts a left-side warning while a high flock stays clear',()=>{
  const threats=landingThreats(pose(2),[
    track(1,3,[-8,4.9,0],[3.4,0,0]),
    track(2,3,[8,12,0],[-3.4,0,0]),
    track(3,3,[2,4.6,-7],[0,0,-3]),
  ],null);
  const [crossing,high,leaving]=[1,2,3].map(id=>threats.find(t=>t.id===id));
  assert.equal(crossing.severity,'warning');
  assert.equal(crossing.relative_deg,-90);
  assert.ok(crossing.eta_s>=1.4&&crossing.eta_s<=2.4);
  assert.ok(crossing.path.at(-1)[0]>crossing.path[0][0]);
  assert.equal(high.severity,'info');
  assert.equal(leaving.severity,'info');
});

test('a pedestrian can obstruct the projected landing area before the drone descends',()=>{
  const target=marker('H',0,2);
  const threats=landingThreats(pose(3,8),[
    track('crossing',1,[-2,.85,0],[1.8,0,0]),
    track('leaving',1,[-3,.85,-2],[-1.6,0,0]),
  ],target);
  const [crossing,leaving]=['crossing','leaving'].map(id=>threats.find(t=>t.id===id));
  assert.equal(crossing.severity,'warning');
  assert.ok(crossing.eta_s>0&&crossing.eta_s<=2);
  assert.equal(leaving.severity,'info');
});

test('a stopped pedestrian outside the landing footprint warns without blocking and moving into it blocks',()=>{
  const target=marker('H',0,2);
  const stationary={...track(1,15,[2,.57,1.27],[0,0,0]),motion:'stationary'};
  const occupying={...track(2,1,[2,.85,-.7],[0,0,0]),motion:'stationary'};
  const moving={...track(3,1,[2,.85,1.27],[0,0,-.9]),motion:'moving'};
  const [beside,onPad,crossing]=landingThreats(pose(2),[stationary,occupying,moving],target);
  assert.equal(beside.conflict,false);
  assert.equal(beside.severity,'caution');
  assert.equal(onPad.conflict,true);
  assert.equal(crossing.conflict,true);
});

test('the departure tube warns on a descending bird and excludes an old coast',()=>{
  const report=landingThreats(pose(1,.2,90),[
    track('vertical',3,[.2,3.2,0],[0,-1.5,0]),
    track('expired',3,[.2,.6,0],[0,0,0],1.8),
  ],null,true);
  assert.deepEqual(report.map(t=>t.id),['vertical']);
  assert.equal(report[0].severity,'warning');
});

test('a landing target needs separate camera exposures and becomes stale without confirmation',()=>{
  const approach=new LandingApproach();
  approach.choose('V');
  const optics={markers:[marker(),marker('V',3,1)],point:null};
  assert.equal(approach.observe(pose(1),[],optics).target,null);
  assert.equal(approach.observe(pose(1),[],optics).target,null);
  const ready=approach.observe(pose(1.16),[],optics);
  assert.equal(ready.target.source,'V');
  assert.equal(ready.target.north_m,3);
  approach.arm(true);
  const stale=approach.observe(pose(1.8),[],null);
  assert.equal(stale.target,null);
  assert.equal(stale.targetPending,true);
  assert.equal(stale.hold,false);
  const crossing=track(3,3,[-4,4.8,0],[2,0,0]);
  assert.equal(approach.observe(pose(1.9),[crossing],null).hold,true);
});

test('the selected camera point can hold and then resume after a crossing clears',()=>{
  const approach=new LandingApproach();
  approach.choose('point');
  const optics={markers:[],point:marker('point',0,2)};
  approach.observe(pose(1),[],optics);
  approach.observe(pose(1.16),[],optics);
  approach.arm(true);
  const crossing=track('crossing',1,[2,.82,0],[1.2,0,0]);
  assert.equal(approach.observe(pose(1.32),[crossing],optics).hold,true);
  assert.equal(approach.observe(pose(1.60),[],optics).hold,true);
  const clear=approach.observe(pose(2.02),[],optics);
  assert.equal(clear.target.source,'point');
  assert.equal(clear.hold,false);
  assert.equal(clear.armed,true);
  approach.choose('H');
  assert.equal(approach.observe(pose(2.18),[],optics).armed,false);
});
