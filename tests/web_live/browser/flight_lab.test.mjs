import {browserResourceFile} from './web_resource_paths.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {aircraftBasis,selectTraces,displaySpeed,relativeAir,rotorStep,streamlines} from '../../../solutions/aam/aircraft_analysis/ui/airflow.js';
import {chamberLighting} from '../../../solutions/aam/aircraft_analysis/ui/chamber_lighting.js';
import {cameraFraction,chamber,confineCamera} from '../../../solutions/aam/aircraft_analysis/ui/section_geometry.js';
import {FlightLab,sampleAt} from '../../../solutions/aam/aircraft_analysis/ui/studio.js';
import {drawing} from '../../../solutions/aam/aircraft_design/ui/drafting.js';
import {field,graph,num,designValue,inputs} from '../../../solutions/aam/aircraft_analysis/ui/instruments.js';
import {withPersonalAircraft} from '../../../solutions/cinema/studio/ui/gallery_index.js';
import {loadFlightChoices} from '../../../solutions/aam/flight_simulation/ui/flight_choices.js';
import {plannedAircraft} from '../../../solutions/aam/integrated_operations/ui/planning/single_flight_aircraft.js';
import {openDesign,wantedDesign,wantedPick} from '../../../platform/web/shell/flight_lab_link.js';
import {AAM_CARDS,SOLUTION_CARDS,domainArt} from '../../../platform/web/shell/domain_carousel.js';

import {solveContours,prepareContours} from '../../../solutions/aam/aircraft_analysis/ui/potential_flow.js';
import {makeSpecimen,validFoil,airfoil,specimenSolution,specimenPaths,specimenWakePaths} from '../../../solutions/aam/aircraft_analysis/ui/tunnel_specimens.js';
import {sectionWake,containsPoint} from '../../../solutions/aam/aircraft_analysis/ui/section_wake.js';
import {wakePlane,wakeSections} from '../../../solutions/aam/aircraft_analysis/ui/wake_sections.js';
import {rotorCurl,propellerTraces} from '../../../solutions/aam/aircraft_analysis/ui/powered_traces.js';
import {inletVector} from '../../../solutions/aam/aircraft_analysis/ui/section_geometry.js';
import {specimenPanel} from '../../../solutions/aam/aircraft_analysis/ui/test_article.js';
import {sectionPressure,pressureReference,showProbe,visualization} from '../../../solutions/aam/aircraft_analysis/ui/pressure_display.js';
import {airframeBarrier,buildSkinBarrier,clearStep} from '../../../solutions/aam/aircraft_analysis/ui/airframe_clearance.js';
import {wakeAt,withoutSource} from '../../../solutions/aam/aircraft_analysis/ui/powered_wake.js';
import {solveState,projectPressure} from '../../../solutions/aam/aircraft_analysis/ui/surface_sections.js';
import {prepareModel,surfaceSolution} from '../../../solutions/aam/aircraft_analysis/ui/surface_job.js';
import {refineSkin} from '../../../solutions/aam/aircraft_analysis/ui/skin_sampling.js';
import {readProgress} from '../../../solutions/aam/aircraft_analysis/ui/progress.js';
import {canApply} from '../../../solutions/aam/aircraft_analysis/ui/design_comparison.js';

const id='lab_'+'a'.repeat(24);
const base='/api/v1/flight-lab/models/'+id;
const craft={id,name:'한강',revision:2,ready:true,electric_design:true,passenger_capacity:0,
  model_url:base+'.glb',preview_url:base+'.png',extent_m:3,
  propellers:[{node:'Rotor_0',axis:'y',turn:-1}],tilt:{nodes:[{name:'Tilt_0',axis:'z',sign:-1}]}};

test('AAM is parted into design, flight simulation and operations',()=>{
  assert.deepEqual(SOLUTION_CARDS.map(x=>x.id),['aam','satellite','cinema']);
  assert.deepEqual(AAM_CARDS.map(x=>x.id),['flight_design','drone','uam']);
  assert.deepEqual(AAM_CARDS.map(x=>x.label.ko),['설계','비행 시뮬레이션','운용']);
  assert.deepEqual(AAM_CARDS.map(x=>x.label.en),['Design','Flight simulation','Operations']);
  assert.ok(domainArt('flight_lab').endsWith('kp2_flow.png'));
});

test('what was made in 설계 is picked on the shelf of flights, also after the page is loaded anew',()=>{
  const store=new Map(),urls=[],heard=[];let reloads=0;
  const win={sessionStorage:{setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k),getItem:k=>store.get(k)??null},
    location:{reload(){reloads++;}},history:{replaceState:(_,__,route)=>urls.push(route)}};
  openDesign(win,'drone','kp2a','skid');
  assert.deepEqual([urls,reloads],[['#/drone'],1]);
  assert.deepEqual(wantedPick(win),{modelId:'kp2a',exterior:'skid'},'an aircraft of the program with its exterior');
  assert.equal(wantedPick(win),null,'once');
  openDesign(win,'drone',id);
  assert.deepEqual(wantedPick(win),{modelId:id});
  // Without an exterior, or for another page, the name of a ready aircraft is no design.
  openDesign(win,'drone','kp2a');openDesign(win,'test','kp2a','skid');openDesign(win,'drone','../secret','skid');
  assert.equal(reloads,2);assert.equal(wantedPick(win),null);
  store.set('aerodt.flight-lab.open.v1',JSON.stringify({target:'drone',id:'kp2a',exterior:'skid',at:Date.now()-130000}));
  assert.equal(wantedPick(win),null,'expired');
  // The app around the page takes it over and nothing is loaded anew.
  const app={...win,CustomEvent:class{constructor(type,init){Object.assign(this,{type},init);}},dispatchEvent(event){heard.push(event.detail);return false;}};
  openDesign(app,'drone','kp2a','wheels');
  assert.deepEqual([heard,reloads],[[{target:'drone',id:'kp2a',exterior:'wheels'}],2]);
});

test('a handoff is addressed to one view in one tab and expires',()=>{
  const store=new Map(),urls=[];
  const win={sessionStorage:{setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k),getItem:k=>store.get(k)},
    location:{reload(){}},history:{replaceState:(_,__,route)=>urls.push(route)}};
  openDesign(win,'drone','bad-key');
  openDesign(win,'constructor',id);
  assert.equal(urls.length,0);
  for(const gone of ['aam','cinema'])openDesign(win,gone,id);
  assert.equal(urls.length,0,'every aircraft is flown from the one flight simulation');
  openDesign(win,'drone',id);
  assert.equal(wantedDesign(win,'other'),null);
  assert.equal(wantedDesign(win,'drone'),id);
  assert.equal(wantedDesign(win,'drone'),null);
  assert.deepEqual(urls,['#/drone']);
  openDesign(win,'test','preset_alto');
  assert.equal(wantedDesign(win,'test'),null);
  openDesign(win,'test',id);openDesign(win,'design',id);
  assert.deepEqual(urls.splice(1),['#/uam/flight_design/check','#/uam/flight_design']);
  assert.equal(wantedDesign(win,'design'),id);
  openDesign(win,'design','preset_alto');
  assert.equal(wantedDesign(win,'design'),'preset_alto');
  for(const target of ['design','test']){
    openDesign(win,target,id);
    assert.equal(wantedDesign(win,target),id);
  }
  // A page that is there takes the design over; the reload is only for one that is not.
  let reloads=0;const heard=[];
  const page={...win,location:{reload(){reloads++;}},CustomEvent:class{constructor(type,init){Object.assign(this,{type},init);}},
    dispatchEvent(event){heard.push([event.type,event.detail.target]);return !event.cancelable;}};
  openDesign(page,'drone',id);
  assert.deepEqual([heard,reloads],[[['aerodt-open-design','drone']],0]);
  assert.equal(wantedDesign(page,'drone'),id);
  openDesign({...page,dispatchEvent:()=>true},'drone',id);
  assert.equal(reloads,1);assert.equal(wantedDesign(page,'drone'),id);
  openDesign(win,'drone',id);
  const k=store.keys().next().value;
  store.set(k,JSON.stringify({id,target:'drone',at:Date.now()-121000}));
  assert.equal(wantedDesign(win,'drone'),null);
});

test('the three destinations select the immutable owner model, and do not expose it as a library asset',async()=>{
  const stock={assets:[],groups:['stock']};
  const bogus={...craft,model_url:'https://example.invalid/asset.glb'};
  const index=withPersonalAircraft(stock,[bogus,craft]);
  assert.equal(stock.assets.length,0);
  assert.equal(index.assets.length,1);
  const asset=index.assets[0];
  assert.equal(asset.public,false);
  assert.equal(asset.variants[0].uri,craft.model_url);
  assert.equal(asset.motion.tilt[0].node,'Tilt_0');
  assert.equal(asset.spin.nodes[0].turn,-1);
  const [row]=plannedAircraft({visual_models:[craft]});
  assert.deepEqual(row.ways,['plan']);
  assert.equal(row.owned,true);
  assert.equal(row.capacity,0);
  assert.equal(row.preview,craft.preview_url);
  const options=await loadFlightChoices([{open:true,item:{opens:'drone_flight'}}],'ko',null,
    async()=>({ok:true,json:async()=>({models:[bogus,craft,craft],sites:[]})}));
  assert.deepEqual(options.groups.map(x=>x.id),['lab']);
  assert.equal(options.groups[0].items.length,1);
  assert.equal(options.groups[0].items[0].modelUrl,craft.model_url);
});

test('replay interpolates the short way around north and respects motor failures and stage edges',()=>{
  const a={stage:'cruise',heading_deg:359,altitude_m:21,rotors_rpm:[400,420],failed_motor:null};
  const b={stage:'cruise',heading_deg:1,altitude_m:23,rotors_rpm:[600,620],failed_motor:null};
  const trial={frames:[a,b]};
  assert.equal(sampleAt(trial,-1),a);
  assert.equal(sampleAt(trial,100),b);
  const frame=sampleAt(trial,.15);
  assert.equal(frame.heading_deg,0);
  assert.equal(frame.altitude_m,22);
  assert.deepEqual(frame.rotors_rpm,[500,520]);
  b.failed_motor=1;b.rotors_rpm[1]=0;
  assert.equal(sampleAt(trial,.19).rotors_rpm[1],420);
  b.stage='landing';
  assert.equal(sampleAt(trial,.19),a);
  assert.equal(sampleAt(trial,.2),b);
});

test('wingless and winged controls use different area bounds, and replay has a cursor',()=>{
  const lab={d:{airframe:'vtol-front-tiltrotor',area_m2:12},book:{limits:{area_m2:[0,100]}},options:{},t:ko=>ko};
  assert.match(field(lab,'area_m2'),/type="number"[^>]+min="0\.025"/);
  // Two decimals, as in the tables; the wing of a small drone keeps its digits.
  const area=value=>field({...lab,d:{...lab.d,area_m2:value}},'area_m2').match(/type="number"[^>]+value="([^"]+)"/)[1];
  assert.deepEqual([17.63112,14,.34561].map(area),['17.63','14','0.34561']);
  assert.equal(num(-.00001,2),'0.00');
  assert.match(graph('Height',[[0,0]],{playback:true}),/class="fl-cursor"/);
  assert.doesNotMatch(graph('Lift',[[1,2]]),/fl-cursor/);
});


test('AAM playback keeps per-drive speed and tilt, including stopped aft rotors',async()=>{
  const {readRun,sampleRun}=await import('../../../platform/web/flight_plan.js');
  const {measuredRotorGroups}=await import('../../../visualization/web/rotor_observation_pose.js');
  const visual={...craft,flight_model:{airframe:'vtol-front-tiltrotor',revision:2},
    propellers:[...craft.propellers,{node:'Rotor_1',axis:'y',turn:1}]};
  const plan={aircraft:{electric_visual:visual},legs:[],totals:{duration_s:1}};
  const a={t:0,kind:'air',tilt_deg:60,rotors_rpm:[600,0]};
  const series=readRun(plan,[a,{...a,t:1,tilt_deg:80,rotors_rpm:[1200,300]}]);
  const s=sampleRun(series,.5);
  const r=s.actuator_observation.rotors;
  assert.equal(s.actuator_fraction,.5);
  assert.equal(r.Rotor_1.speed_radps,0);
  assert.equal(r.Rotor_1.tilt_actual_rad,0);
  assert.equal(r.Rotor_0.speed_radps,20*Math.PI);
  assert.equal(r.Rotor_0.tilt_actual_rad,Math.PI/3);
  assert.equal(s.next_actuator_observation.rotors.Rotor_1.speed_radps,10*Math.PI);
  const groups=measuredRotorGroups({electric:true,tilt:craft.tilt,nodes:visual.propellers.map(p=>({name:p.node}))});
  assert.equal(groups[0].spec.tilt.nodes[0].name,'Tilt_0');
  assert.equal(groups[1].spec.tilt,null);
  assert.equal(readRun({},[a])[0].actuator_observation,undefined);
});

const vehicle={length_m:6,width_m:1.2,span_m:9,diameter_m:2,sweep_deg:5,dihedral_deg:2};
const section={geometry:{extent_m:10,wing:true,chord_m:1.2,wing_x_m:.3,wing_z_m:.23,
  height_m:1.15,motors:[{x:1.5,y:-3,z:.7,tilt:true,spin:-1},{x:1.5,y:3,z:.7,tilt:false,spin:1}]},
  coefficients:{ar:7.5}};
const close=(a,b,eps=1e-6)=>assert.ok(Math.abs(a-b)<eps,`${a} does not match ${b}`);

test('blower starts at the forward screen and reaches the opposite throat for every camera and pitch',()=>{
  for(const pitch of [-12,0,9,22]){
    const lines=streamlines(vehicle,section,{speed:46,cl:.68,basis:aircraftBasis(pitch)});
    assert.ok(lines.length>45);
    for(const {points,jet} of lines){
      assert.equal(jet,false);
      const first=points[0],last=points.at(-1);
      close(first[0],chamber.screen);
      close(last[0],-chamber.screen);
      for(const [x,y,z] of [first,last])assert.ok(Math.hypot(y,z)<chamber.screenRadius);
      for(const [i,p] of points.entries()){
        if(i)assert.ok(points[i-1][0]>p[0]);
        assert.ok(p.every(Number.isFinite));
      }
    }
  }
});

test('flow bends around the fuselage and positive lift deflects the aft sheet down',()=>{
  const inlet=streamlines(vehicle,section,{speed:42});
  const underLoad=streamlines(vehicle,section,{speed:42,cl:.97});
  const j=inlet.findIndex(k=>k.zi===0&&k.yi===0);
  const path=inlet[j].points,mid=path[(path.length-1)/2];
  assert.ok(mid[1]>section.geometry.height_m*.5/section.geometry.extent_m);
  const k=inlet.findIndex(line=>Math.abs(line.zi-.4)<.001&&line.yi===0);
  const aft=inlet[k].points.findIndex(p=>p[0]<-.37);
  assert.ok(underLoad[k].points[aft][1]<inlet[k].points[aft][1]);
  assert.equal(displaySpeed(0,12),0);
  assert.ok(displaySpeed(20,12)<displaySpeed(47,12));
});

test('high incidence and rotor-induced deflection cannot send a centreline through the ellipsoid',()=>{
  for(const pitch of [-12,4,22]){
    const basis=aircraftBasis(pitch);
    const field=streamlines(vehicle,section,{speed:16,tilt:0,cl:1.3,wake:10,basis},true);
    const radii=[vehicle.length_m,section.geometry.height_m,vehicle.width_m].map(d=>d/(2*section.geometry.extent_m));
    for(const {points,jet} of field){
      if(jet)continue;
      let prev;
      for(const [x,y,z] of points){
        const p=basis.map(([i,j,k],index)=>(i*x+j*y+k*z)/radii[index]);
        if(prev){
          // Closest point on the entire segment, in unit-sphere coordinates.
          const delta=p.map((v,i)=>v-prev[i]);
          const dot=prev.reduce((a,v,i)=>a+v*delta[i],0);
          const f=Math.min(1,Math.max(0,-dot/Math.hypot(...delta)**2));
          assert.ok(Math.hypot(...prev.map((v,i)=>v+f*delta[i]))>=1);
        }
        prev=p;
      }
    }
  }
});

test('blower off leaves only powered rotor wakes, aligned to tilt and clipped above the deck',()=>{
  assert.deepEqual(streamlines(vehicle,section,{speed:0}),[]);
  const hover=streamlines(vehicle,section,{wake:8,rpm:[900,0]});
  assert.ok(hover.length>0&&hover.every(k=>k.jet&&k.motor===0));
  for(const {points} of hover){
    assert.ok(points[0][1]>0&&points.at(-1)[1]<-.55);
    assert.ok(points.every(p=>p[1]>chamber.deck));
  }
  const tilt=streamlines(vehicle,section,{wake:9,rpm:[900,900],tilt:90,failed:1});
  assert.ok(tilt.every(k=>k.motor===0&&k.points.at(-1)[0]<-.49));
  const fixed=streamlines(vehicle,section,{wake:9,rpm:[900,900],tilt:90,failed:0});
  assert.ok(fixed.every(k=>k.motor===1&&k.points.at(-1)[1]<-.53));
});

test('an active forward lift disk deflects its local inlet stream and the disabled disk does not',()=>{
  const common={speed:29,wake:8,rpm:[800,800]};
  const sample=params=>streamlines(vehicle,section,params)
    .find(line=>!line.jet&&Math.abs(line.zi+.6)<.001&&line.yi===.25).points;
  const a=sample(common),b=sample({...common,failed:0}),c=sample({...common,tilt:90});
  const i=a.findIndex(p=>p[0]<-.15);
  assert.ok(a[i][1]<b[i][1]-.025);
  close(b[i][1],c[i][1]);
  close(a[0][1],b[0][1]);
});

test('a stopped rotor stays still, and drops in the frame rate cannot reverse the apparent blade motion',()=>{
  assert.equal(rotorStep(0,2,.05),0);
  close(rotorStep(60,2,.01),Math.PI/50);
  for(const blades of [2,4,12]){
    for(const dt of [.008,.016,.033,.08]){
      const step=rotorStep(3500,blades,dt);
      assert.ok(step>0&&step<Math.PI/blades);
    }
  }
});

test('body, motion, crosswind and the gust interval have distinct signs and clocks',()=>{
  const f={north_mps:16,east_mps:4,climb_mps:3,stage:'gust',time_s:6};
  assert.deepEqual(relativeAir(f,-2,4),[-16,-3,-6]);
  assert.deepEqual(relativeAir({...f,time_s:6.1},-2,4),[-16,-3,1]);
  assert.deepEqual(relativeAir({...f,time_s:10.5},-2,4),[-16,-3,1]);
  assert.deepEqual(relativeAir({...f,time_s:10.6},-2,4),[-16,-3,-6]);
  const halfway=sampleAt({frames:[f,{...f,north_mps:19,east_mps:-2}]},.15);
  close(halfway.north_mps,17.5);close(halfway.east_mps,1);
  const [nose,up,right]=aircraftBasis(11,25,90);
  assert.ok(nose[1]>0&&nose[2]>.96&&right[1]<0);
  for(const v of [nose,up,right])close(Math.hypot(...v),1);
  close(up.reduce((a,v,i)=>a+v*nose[i],0),0);
});

test('test lighting fades only the tunnel and ground plate, reverses and honours reduced motion',()=>{
  const wall={},strip={},plate={},root=(...materials)=>({
    traverse:visit=>materials.forEach(material=>visit({material}))
  });
  const advance=chamberLighting(root(wall,strip,wall),root([plate,wall,plate]));
  const uniforms=[wall,strip,plate].map(m=>{
    const shader={uniforms:{},fragmentShader:'#include <colorspace_fragment>'};
    m.onBeforeCompile(shader);
    assert.match(shader.fragmentShader,/#include <colorspace_fragment>\s+gl_FragColor\.rgb \*= chamberTint/);
    return shader.uniforms.chamberTint;
  });
  const tint=uniforms[0].value;
  assert.ok(uniforms.every(u=>u.value===tint));
  assert.deepEqual([...tint],[1,1,1]);
  assert.equal(advance(false,.016,false),false);
  assert.equal(advance(true,.08,false),true);
  const first=[...tint];
  assert.ok(first.every(v=>v>0&&v<1));
  advance(true,.08,false);
  assert.ok(tint.every((v,i)=>v<first[i]));
  advance(false,.08,false);
  assert.deepEqual([...tint],first);
  advance(true,.001,true);
  assert.ok(tint.every(v=>v>0&&v<.5));
  assert.equal(advance(true,.016,false),false);
  for(let i=0;i<20;i++)advance(false,.02,false);
  assert.deepEqual([...tint],[1,1,1]);
  assert.equal(advance(false,.016,false),false);
});

test('orbit and walkthrough stay inside the actual eight-sided tunnel and clear the rotor room',()=>{
  const {halfHeight:h,halfWidth:w,bevel:c,halfLength:l}=chamber;
  const inBounds=p=>{
    assert.ok(Math.abs(p.x)<=l-.07&&Math.abs(p.y)<=h-.07&&Math.abs(p.z)<=w-.07);
    assert.ok(Math.abs(p.y)+Math.abs(p.z)<h+w-c-.09);
  };
  const a={x:.02,y:-.03,z:.12};
  for(let i=0;i<2048;i++){
    const b={x:3*Math.cos(.23*i),y:2*Math.sin(.35*i),z:3*Math.cos(.72*i)};
    const fraction=cameraFraction(a,b);
    assert.ok(fraction>0&&fraction<=1);
    inBounds(Object.fromEntries(Object.keys(a).map(k=>[k,a[k]+fraction*(b[k]-a[k])])));
    inBounds(confineCamera({...b}));
  }
  close(cameraFraction(a,{x:.84,y:.5,z:-.3}),1);
});

function symmetricAirfoil(){
  return Array.from({length:81},(_,i)=>{
    const a=i*Math.PI/40,x=(1+Math.cos(a))/2;
    const y=.6*(.2969*Math.sqrt(x)-.126*x-.3516*x*x+.2843*x**3-.1036*x**4);
    return [x,y*Math.sign(Math.sin(a))];
  });
}
const oncoming=alpha=>(x,y,out)=>{out[0]=Math.cos(alpha);out[1]=Math.sin(alpha);};

test('surface panels reproduce the analytic pressure on a cylinder for more than one incidence',()=>{
  const loop=Array.from({length:81},(_,i)=>[Math.cos(Math.PI*i/40),Math.sin(Math.PI*i/40)]);
  const solve=prepareContours([{loop,lift:false}]);
  for(const a of [0,.07,-.18,.28]){
    const {panels}=solve(oncoming(a));
    for(const p of panels)close(p.cp,1-4*Math.sin(Math.atan2(p.my,p.mx)-a)**2,.0001);
    close(panels.reduce((acc,p)=>acc+p.cp*p.ny*p.length,0),0);
  }
  assert.equal(solveContours([{loop:[[1,1],[1,1]],lift:false}],oncoming(0)),null);
});

test('a Kutta section reverses its lift, keeps the preceding solve intact and reuses its geometry',()=>{
  const loops=[{loop:symmetricAirfoil(),lift:true}];
  const solve=prepareContours(loops);
  const positive=solve(oncoming(Math.PI/36)),negative=solve(oncoming(-Math.PI/36));
  const lift=({panels})=>panels.reduce((a,p)=>a-p.cp*p.ny*p.length,0);
  close(lift(solve(oncoming(0))),0);
  close(lift(positive),.60,.01);
  close(lift(positive),-lift(negative));
  close(positive.panels[0].speed,-positive.panels.at(-1).speed);
  assert.deepEqual(positive.panels,solveContours(loops,oncoming(Math.PI/36)).panels);
});

test('pressure display refinement preserves the indexed surface, area and winding',()=>{
  const p=[0,0,0,1,0,0,1,1,0,0,1,0],n=[0,0,1,0,0,1,0,0,1,0,0,1];
  const {pos,idx}=refineSkin(p,n,[0,1,2,0,2,3],.09);
  let area=0;
  for(let i=0;i<idx.length;i+=3){
    const [a,b,c]=[idx[i]*3,idx[i+1]*3,idx[i+2]*3];
    const tri=(pos[b]-pos[a])*(pos[c+1]-pos[a+1])-(pos[c]-pos[a])*(pos[b+1]-pos[a+1]);
    assert.ok(tri>0);area+=.5*tri;
  }
  close(area,1);
  assert.equal(pos.length/3,new Set(Array.from(idx)).size);
  assert.equal(pos.filter((_,i)=>i%3===2).every(z=>z===0),true);
});

function extrudedSection(y){
  const pos=[],idx=[],ny=[],loop=symmetricAirfoil();
  for(const [x,h] of loop){
    for(const z of [-.5,.5]){
      pos.push(.082-x*.21,y+h*.21,z);
      ny.push(Math.sign(h));
    }
  }
  for(let i=0;i<loop.length-1;i++){
    const a=i*2;
    idx.push(a,a+1,a+2,a+1,a+3,a+2);
  }
  return {pos,ny,idx,role:'wing'};
}

test('the loaded skin controls the measured section and streamlines, including a translated wing',()=>{
  const s={wing:{x:-.03,y:0,chord:.21,dihedral:0,sweep:0},height:.12,length:.74,span:1,
    beam:.13,drives:[],disks:[],ar:6,cl:0,speed:44,alpha:0,wake:0};
  const low=prepareModel([extrudedSection(0)],s,true),high=prepareModel([extrudedSection(.075)],s,true);
  const first=surfaceSolution(low,s),second=surfaceSolution(high,s);
  assert.equal(first.profile.wing,true);
  const wide=surfaceSolution(prepareModel([extrudedSection(0)],s,false),s);
  assert.equal(wide.panels,first.panels);
  assert.deepEqual(wide.profiles,first.profiles);
  for(const station of [.185,.33,.445]){
    assert.ok(first.profiles.some(p=>p.wing&&Math.abs(p.z-station)<1e-6));
  }
  assert.ok(first.panels>1000&&first.traces.length>=8);
  const wake=solution=>solution.traces.find(t=>t.rake==='wing').points;
  const a=wake(first),b=wake(second);
  assert.equal(a.length,b.length);
  for(let i=0;i<a.length;i++)close(b[i][1]-a[i][1],.075,.00005);
  const pitch=surfaceSolution(low,{...s,alpha:.12});
  assert.ok(pitch.profile.upper.some((c,i)=>c<first.profile.upper[i]-.15));
  assert.ok(pitch.cp[0].some(Number.isFinite));
  assert.equal(pitch.traces.flatMap(l=>l.points.flat()).every(Number.isFinite),true);
  const jet=surfaceSolution(low,{...s,wake:11,disks:[{x:-.08,y:.05,z:.33,radius:.12,sin:0,cos:1,rate:1}]});
  assert.ok(jet.profile.upper.some((c,i)=>Math.abs(c-first.profile.upper[i])>.01));
  assert.throws(()=>prepareModel([],s,false));
});

test('NDJSON progress decodes across arbitrary UTF-8 chunk boundaries and rejects interruption',async()=>{
  function stream(data){
    const encoded=new TextEncoder().encode(data);
    return new Response(new ReadableStream({start(c){
      for(const byte of encoded)c.enqueue(Uint8Array.of(byte));
      c.close();
    }}));
  }
  const values=[];
  const result=await readProgress(stream('{"completed":1}\n{"result":{"name":"비행"}}'),r=>values.push(r.completed));
  assert.deepEqual(values,[1]);assert.equal(result.name,'비행');
  await assert.rejects(readProgress(stream('{"error":{"detail":"실패"}}\n'),()=>{}),/실패/);
  await assert.rejects(readProgress(stream('{"completed":5}\n'),()=>{}),/incomplete/);
  assert.equal(canApply({kind:'optimize',data:{after:{feasible:false}}}),false);
  assert.equal(canApply({kind:'optimize',data:{after:{feasible:true}}}),true);
  assert.equal(canApply({kind:'suggest'}),true);
});

test('section comparison integrates unequal chord spacing, excluding unsupported or pending values',()=>{
  const p={x:[0,.1,.4,1],upper:[0,-1,-.5,0],lower:[0,.5,.5,0],wing:true,z:.33};
  close(sectionPressure(p,1000),750,1e-6);
  assert.equal(sectionPressure({...p,upper:[0,-9,0,0]},1000),null);
  const surface={result:{profiles:[p]},busy:true,painted:true};
  const v={stage:{surface},stats:{tunnel:{dynamic_pa:1000},geometry:{extent_m:10,wing:true}},
           d:{span_m:10},options:{}};
  assert.equal(pressureReference(v),null);
  surface.busy=false;
  close(pressureReference(v).profiles[0].offset,3.3,1e-6);
  v.stats.tunnel.dynamic_pa=0;
  assert.equal(pressureReference(v),null);
});

test('proposed changes keep the displayed percentage and use physical units',()=>{
  const labels=inputs((ko,en)=>en);
  assert.equal(designValue(labels,'tail_ratio',.234),'23.400%');
  assert.equal(designValue(labels,'wing_pct',45.2),'45.200%');
  assert.equal(designValue(labels,'span_m',12.7),'12.700 m');
});

test('the wind tunnel samples both sides of a high tail independently of the wing',()=>{
  const geometry={wing:{x:-.03,y:0,chord:.21,dihedral:0,sweep:0},height:.12,length:.74,span:1,
    beam:.13,drives:[],disks:[],ar:6,cl:0,speed:44,alpha:0,wake:0};
  const wing=extrudedSection(0);
  const solve=y=>{
    const tail=extrudedSection(y);
    tail.role='tail';
    tail.pos=tail.pos.map((v,i)=>i%3===0?v*.65-.295:i%3===2?v*.63:v);
    return surfaceSolution(prepareModel([wing,tail],geometry,false),geometry);
  };
  const a=solve(.22),b=solve(.165);
  for(const [data,height] of [[a,.22],[b,.165]]){
    const traces=data.traces.filter(l=>l.rake==='tail');
    for(const side of [-1,1]){
      const samples=traces.filter(l=>l.zi*side>0).map(l=>l.points.reduce((a,b)=>Math.abs(a[0]+.295)<Math.abs(b[0]+.295)?a:b));
      assert.ok(samples.some(p=>p[1]>height&&p[1]<height+.035));
      assert.ok(samples.some(p=>p[1]<height&&p[1]>height-.035));
    }
    for(const {points} of traces){
      close(points[0][0],chamber.screen);close(points.at(-1)[0],-chamber.screen);
      assert.ok(points.every(p=>p.every(Number.isFinite)));
    }
  }
  const single=surfaceSolution(prepareModel([wing],geometry,false),geometry);
  assert.ok(single.wakeCut.wing&&single.wakeCut.z<0&&single.wakeCut.loop.length>8);
  assert.ok(!single.traces.some(l=>l.rake==='tail'));
});

test('rotor visualization follows every disk through the inlet, tilt and motor shutdown',()=>{
  const wake=streamlines(vehicle,section,{speed:12,wake:10,tilt:65,sectionLines:[]});
  for(let i=0;i<2;i++){
    const lines=wake.filter(l=>l.motor===i);
    assert.ok(lines.length>=3);
    const m=section.geometry.motors[i],theta=m.tilt?65*Math.PI/180:0;
    const axial=([x,y])=>(x-m.x/10)*Math.sin(theta)+(y-m.z/10)*Math.cos(theta);
    assert.ok(lines.every(l=>l.rake==='rotor'&&l.jet));
    assert.ok(lines.every(l=>axial(l.points[0])>.03&&axial(l.points.at(-1))<-.08));
  }
  const failed=streamlines(vehicle,section,{speed:12,wake:10,tilt:65,sectionLines:[],failed:0});
  assert.ok(failed.every(l=>l.motor===1));
});


test('static thrust uses the design hover power, density and rated limit, independent of the blower',async()=>{
  const {staticThrust,hoverSetting}=await import('../../../solutions/aam/aircraft_analysis/ui/thrust_test.js');
  const d={diameter_m:2,motor_kw:48};
  const g={lift_count:4,motors:[{tilt:true},{tilt:true},{},{}]};
  const r={geometry:g,disk_loading:375,rho:1.225,thrust_weight:2,tunnel:{speed:60}};
  const hover=hoverSetting(g,r);
  const base=staticThrust(d,r,hover),max=staticThrust(d,r,{...hover,power:100});
  close(base.ratio,1);close(base.up,4*Math.PI*375);
  close(max.up,base.up*2);close(max.kw,192);
  close(max.induced**2*2*r.rho,max.pressure);
  close(max.wake,2*max.induced);
  const low=staticThrust(d,r,{...hover,power:12.5});
  close(low.up,.25*max.up);close(low.wake,.5*max.wake);
  const zero=staticThrust(d,r,{...hover,power:0});
  assert.equal(zero.net+zero.wake+zero.kw,0);
  const tilted=staticThrust(d,r,{...hover,tilt:90});
  close(tilted.up,base.up/2);close(tilted.forward,base.up/2);
  close(tilted.net,Math.hypot(tilted.up,tilted.forward));
  const single=staticThrust(d,r,{...hover,target:'1',tilt:90});
  close(single.up,0);close(single.forward,base.up/4);
  assert.deepEqual(single.drives,[0,1,0,0]);
  r.tunnel.speed=0;
  assert.deepEqual(base,staticThrust(d,r,hover));
});

test('the dedicated pusher is idle at hover and has its own wake in a single rotor test',async()=>{
  const {staticThrust,hoverSetting}=await import('../../../solutions/aam/aircraft_analysis/ui/thrust_test.js');
  const d={...vehicle,diameter_m:2,motor_kw:12};
  const g={...section.geometry,lift_count:2,pusher:true,motors:[...section.geometry.motors,
    {x:-3,y:0,z:0,pusher:true,spin:1}]};
  const r={geometry:g,disk_loading:210,rho:1.21,thrust_weight:1.6};
  const hover=hoverSetting(g,r);
  const base=staticThrust(d,r,hover);
  close(base.ratio,1);assert.deepEqual(base.drives,[1,1,0]);
  const aft=staticThrust(d,r,{...hover,target:'2',power:100});
  close(aft.up,0);close(aft.forward,210*1.6*Math.PI);
  const paths=streamlines(d,r,{wake:aft.induced,rpm:aft.drives});
  assert.ok(paths.length>0&&paths.every(p=>p.motor===2&&p.points.at(-1)[0]<-.7));
  assert.equal(hoverSetting(g,{...r,thrust_weight:.8}).power,100);
});


test('dragging within the polar projects a preview without mutating the server sweep',async()=>{
  const {previewTunnel}=await import('../../../solutions/aam/aircraft_analysis/ui/pressure_display.js');
  const s={rho:1.2,geometry:{wing:true},tunnel:{alpha:0,speed:20,polar:[
    {alpha:0,cl:.2,cd:.04},{alpha:1,cl:.3,cd:.06}]}};
  const v=previewTunnel({area_m2:10},s,{speed:10,alpha:.5});
  close(v.tunnel.cl,.25);close(v.tunnel.drag_n,30);close(v.tunnel.lift_n,150);
  close(s.tunnel.speed,20);close(s.tunnel.alpha,0);
  const zero=previewTunnel({area_m2:10},s,{speed:0,alpha:1});
  close(zero.tunnel.dynamic_pa,0);close(zero.tunnel.drag_n,0);
  const drone=previewTunnel({area_m2:0},{...s,geometry:{wing:false},drag_area_m2:1},{speed:10,alpha:0});
  close(drone.tunnel.drag_n,60);
});


test('the Flight Lab arrival traces the original aspect ratio without an external animation or script',async()=>{
  const {readFileSync}=await import('node:fs');
  const file=name=>readFileSync(browserResourceFile('/static/'+name));
  const png=file('domains/flight_lab/kp2_flow.png');
  const flow=file('domains/flight_lab/kp2_wind.svg').toString();
  assert.ok(flow.includes('viewBox="0 0 '+png.readUInt32BE(16)+' '+png.readUInt32BE(20)+'"'));
  assert.match(flow,/<animateTransform.+gradientTransform/);
  assert.doesNotMatch(flow,/<script|href="(?!#)|<image\b/);
  const css=file('loading.css').toString();
  const block=css.indexOf('.domain-arrival[data-domain=flight_lab] .domain-arrival__art');
  assert.ok(block>0&&css.lastIndexOf('prefers-reduced-motion:no-preference',block)>=0);
  assert.match(css.slice(block,css.indexOf('}',block)),/kp2_flow\.png[\s\S]+kp2_wind\.svg/);
});

test('leading-edge suction saturates the paint without filling missing skin or reporting the limit as Cp',()=>{
  const section={xs:[0,1],front:0,back:1,chord:1,upper:[.05,.05],lower:[-.05,-.05],
    top:[-14,-14],bottom:[.5,.5]};
  const planes=[{z:0,surfaces:[section]}],cache={};
  const meshes=[{pos:Float32Array.of(-.1,.05,0,-.1,-.05,0,-.1,.35,0),ny:[1,-1,1]}];
  const paint=(limit=0)=>Array.from(projectPressure(meshes,planes,[],0,cache,true,limit)[0]);
  assert.deepEqual(paint(),[-8,-1,.5,1,0,0]);
  assert.deepEqual(paint(10),[-10,-1,.5,1,0,0]);
  assert.deepEqual(paint(20),[-14,1,.5,1,0,0]);
  assert.equal(projectPressure(meshes,planes,[],0,cache)[0][0],-14);
  for(const value of [NaN,-Infinity,Infinity,1.5]){
    section.top.fill(value);
    assert.deepEqual(paint().slice(0,2),[0,0]);
  }
  section.top.fill(-8);
  assert.deepEqual(paint().slice(0,2),[-8,1]);
  const node={style:{}},v={tab:'tunnel',query:()=>node,t:(_,en)=>en,pressure:true,flightPressure:true};
  for(const tab of ['tunnel','flight']){
    showProbe({...v,tab},{limited:true,cp:null,x:5,y:7});
    assert.equal(node.hidden,false);
    assert.match(node.innerHTML,/Outside model range/);
    assert.doesNotMatch(node.innerHTML,/NaN|[0-9]/);
  }
});

test('cached skin projections and transferred Cp pairs match a new solve after an incidence change',()=>{
  const model={wing:{x:-.03,y:0,chord:.21,dihedral:0,sweep:0},height:.12,length:.74,span:1,
    beam:.13,drives:[],disks:[],ar:6,cl:0,speed:44,alpha:0,wake:0};
  const make=()=>prepareModel([extrudedSection(0)],model,true);
  const saved=make(),initial=surfaceSolution(saved,model,true);
  const cache=saved.projection.maps;
  const changed={...model,cl:.6,alpha:.106,wake:9,disks:[{x:-.06,y:.035,z:.25,radius:.13,sin:.6,cos:.8,rate:1}]};
  const packed=surfaceSolution(saved,changed,true);
  assert.equal(saved.projection.maps,cache);
  assert.notDeepEqual(packed.cp,initial.cp);
  const raw=surfaceSolution(make(),changed);
  assert.deepEqual(packed.profiles,raw.profiles);
  assert.equal(packed.cp[0].length,2*raw.cp[0].length);
  for(const [i,v] of raw.cp[0].entries()){
    const valid=v>=-8&&v<=1;
    const limited=Number.isFinite(v)&&v< -8;
    assert.equal(packed.cp[0][i*2+1],limited?-1:Number(valid));
    assert.equal(packed.cp[0][i*2],limited?-8:valid?v:0);
  }
  assert.deepEqual(surfaceSolution(saved,model,true).cp,initial.cp);
});

test('the disk center follows the shaft offset for a tilt motor and a fixed pusher',async()=>{
  const {diskPose}=await import('../../../solutions/aam/aircraft_analysis/ui/section_geometry.js');
  const hub={x:1,y:-3,z:.5,shaft_x_m:.1,disk_up_m:.2,tilt:true};
  const upright=diskPose(hub);
  close(upright.x,1.1);close(upright.y,.7);close(upright.z,-3);
  const forward=diskPose(hub,90);
  close(forward.x,1.2);close(forward.y,.4);close(forward.z,-3);
  assert.deepEqual(diskPose({...hub,pusher:true,tilt:false},0),forward);
  assert.deepEqual(diskPose({...hub,tilt:false},90),upright);
});

test('requested newtons invert per-drive power without changing other drives or exceeding their limit',async()=>{
  const {staticThrust,powerSetting}=await import('../../../solutions/aam/aircraft_analysis/ui/thrust_test.js');
  const g={motors:[{tilt:true},{tilt:false}],lift_count:2};
  const r={geometry:g,disk_loading:251,rho:1.225,thrust_weight:1.6};
  for(const diameter_m of [.18,.26,1.1,2.28,4.5]){
    const d={diameter_m,motor_kw:12};
    const max=staticThrust(d,r,{power:100});
    for(const x of [0,.05,.46,.85,1]){
      const power=powerSetting(max.rated*x,max.rated);
      const single=staticThrust(d,r,{power,target:'0',tilt:90});
      const both=staticThrust(d,r,{power,tilt:90});
      close(single.forward,max.rated*x,1e-8);close(single.up,0);
      close(both.forward,single.forward);close(both.up,single.forward);
      close(both.kw,single.kw*2);
    }
    assert.equal(powerSetting(max.rated*1.05,max.rated),100);
    assert.equal(powerSetting(-1,max.rated),0);
  }
});

// Body-fixed test article with two tilting and two fixed disks. The
// resulting skew stream crosses both the wing and the aft disk station.
function poweredArticle(){
  const d={diameter_m:2,motor_kw:75,length_m:7.4,width_m:1.3,span_m:10,sweep_deg:0,dihedral_deg:0};
  const motors=[2,-2].flatMap(x=>[-2.2,2.2].map(y=>({x,y,z:.56,tilt:x>0,spin:Math.sign(y)})));
  const geometry={motors,lift_count:4,extent_m:10,clearance_m:.92,wing:true,height_m:1.2,
    wing_x_m:.3,wing_z_m:0,chord_m:2.1};
  const report={geometry,tunnel:{cl:0,speed:36,alpha:0},rho:1.225,disk_loading:360,
    thrust_weight:2,coefficients:{ar:6}};
  const make=(tilt=0,controls={},speed=36,alpha=0)=>solveState(d,
    {...report,tunnel:{...report.tunnel,speed,alpha}},tilt,0,
    {power:65,ground:false,target:'all',interact:true,...controls});
  return {d,report,make};
}

test('powered hover agrees with the still-air stand and inverts shaft work in forward flight',async()=>{
  const {staticThrust}=await import('../../../solutions/aam/aircraft_analysis/ui/thrust_test.js');
  const {d,report,make}=poweredArticle();
  for(const target of ['all','tilt','fixed','2']){
    const controls={power:58,target,interact:false};
    const still=staticThrust(d,report,controls);
    const hover=make(0,controls,0).propulsion;
    close(hover.up,still.up,.002);
    close(hover.peak,still.induced,.00002);
    close(hover.kw,still.kw);
  }
  for(const tilt of [0,35,90]){
    const {setup:s,disks}=make(tilt,{target:'front',interact:false}).propulsion;
    const m=disks[0];
    close(m.pressure,2*report.rho*m.vi*Math.hypot(m.edge,m.axial+m.vi),.0001);
    close(m.thrust*(m.vi/s.figure+m.axial/.82)/.915,75000*.65,.1);
    assert.equal(disks[2].thrust,0);
    if(tilt===90)close(m.farHead,m.pressure,.0001);
  }
});

test('rear interference uses disk averages, respects bank selection and is independent of motor order',()=>{
  const {make,report}=poweredArticle();
  const full=make(85).propulsion,still=make(85,{interact:false}).propulsion;
  const isolated=make(85,{target:'rear'}).propulsion;
  assert.ok(full.residual<.01);
  assert.ok(full.disks[2].exposure>1);
  assert.ok(Math.abs(full.disks[2].thrust-isolated.disks[2].thrust)>5);
  assert.equal(still.disks[2].u,36);
  const reversed=report.geometry.motors.reverse();
  const again=make(85).propulsion;
  for(let i=0;i<reversed.length;i++){
    const a=full.disks[i],b=again.disks[reversed.length-i-1];
    close(a.thrust,b.thrust);close(a.u,b.u);close(a.v,b.v);
  }
});

test('ground board adds hover thrust at fixed power, turns downwash and respects tilted tips',()=>{
  const {make}=poweredArticle();
  const test=gap=>make(0,{ground:true,gap,target:'0'},0).propulsion;
  const closeBoard=test(0),farBoard=test(3),free=make(0,{target:'0'},0).propulsion;
  assert.ok(closeBoard.up>farBoard.up&&farBoard.up>free.up);
  close(closeBoard.kw,free.kw);
  const m=closeBoard.disks[0],s=closeBoard.setup;
  const p=wakeAt(closeBoard,m.x+.4*m.radius,-s.floor,m.z,[]);
  close(p[1],0);assert.ok(p[0]>0);
  assert.ok(wakeAt(free,m.x,-s.floor,m.z,[])[1]<0);
  const horizontal=make(90,{ground:true,target:'0'},0).propulsion;
  close(horizontal.forward,free.up,.002);
  for(const tilt of [0,45,90])for(const alpha of [-12,4,22]){
    const {setup}=make(tilt,{ground:true},9,alpha).propulsion;
    assert.ok(setup.hubs.every(h=>h.bottom> -setup.floor));
  }
});


test('motor comparisons exclude clipped suction in either the driven or reference field',()=>{
  const {make}=poweredArticle(),wing=extrudedSection(0);
  // Sample both edges in the rotor wash. The clipped field changes with pitch.
  wing.pos=wing.pos.map((v,i)=>i%3===2?v*.44:v);
  const model=prepareModel([wing],make(),true);
  for(const alpha of [-12,14]){
    const {cp:[current],delta:[change]}=surfaceSolution(model,make(0,{},36,alpha),true);
    const ref=model.reference.data.cp[0];
    let clipped=0;
    for(let i=0;i<change.length;i++){
      const a=current[2*i+1],b=ref[2*i+1];
      if(alpha<0?a<0&&b>0:b<0&&a>0)clipped++;
      assert.equal(Number.isFinite(change[i]),a>0&&b>0);
    }
    assert.ok(clipped>0&&change.some(Number.isFinite));
  }
});

test('powered wing and tail fields are recomputed, with a front-off reference at identical wind',()=>{
  const {make}=poweredArticle(),wing=extrudedSection(0),tail=extrudedSection(.08);
  tail.role='tail';
  tail.pos=tail.pos.map((v,i)=>i%3===0?v*.65-.295:i%3===2?v*.63:v);
  const model=prepareModel([wing,tail],make(),false);
  const run=(tilt,options={},speed=36)=>surfaceSolution(model,make(tilt,options,speed),true);
  const a=run(0),b=run(76),rear=run(76,{target:'rear'}),zero=run(76,{power:0});
  for(const part of ['wing','tail']){
    assert.ok(b.impact[part].mean>.05);
    assert.ok(Math.abs(a.impact[part].mean-b.impact[part].mean)>.01);
    close(zero.impact[part].mean,0);
  }
  const front=selectTraces(b.traces,'front');
  assert.equal(front.filter(p=>!p.filament).length,16);
  assert.deepEqual(new Set(front.filter(p=>p.filament).map(p=>p.motor)),new Set([0,1]));
  assert.ok(front.every(p=>p.jet&&p.motor<2&&p.focused));
  assert.ok(b.traces.some(p=>p.jet&&p.motor===3));
  assert.equal(zero.traces.some(p=>p.jet),false);
  assert.ok(a.traces.some(p=>p.rake==='wing'&&!p.jet));
  assert.notDeepEqual(a.traces.find(p=>p.jet).points,b.traces.find(p=>p.jet).points);
  assert.notDeepEqual(a.cp[1],b.cp[1]);
  const q=.5*1.225*36**2;
  let valid=0;
  for(const [j,pressure] of b.delta.entries())for(let i=0;i<pressure.length;i++){
    if(!Number.isFinite(pressure[i]))continue;
    valid++;
    close(pressure[i],(b.cp[j][2*i]-rear.cp[j][2*i])*q,.005);
  }
  assert.ok(valid>30);
  // No blower. Cp has no reference, but pressure differences in Pa do.
  const hover=run(0,{ground:true},0),off=run(0,{power:0,ground:true},0);
  assert.ok(hover.noWind&&hover.impact.wing.mean>0&&hover.traces.every(l=>l.jet));
  assert.equal(off.impact.wing.mean,0);
  assert.equal(off.traces.length,0);
  assert.ok(hover.traces.every(l=>l.points.every(p=>p[1]>=-hover.propulsion.setup.floor)));
  assert.deepEqual(run(76).cp,b.cp);
});

test('streamlines stay outside oblique thin wings and the actual tilted nacelle',()=>{
  const sheet={pos:[-.05,.03,-.6,-.05,.03,.6,.05,-.03,.6,.05,-.03,-.6],idx:[0,1,2,0,2,3]};
  const skin=buildSkinBarrier([sheet]);
  const p=[0,.15,.105],q=[0,-.12,.105];
  assert.ok(skin.hit(p,q)&&skin.hit(q,p));
  assert.ok(clearStep(skin,p,q));
  assert.equal(skin.hit(p,q),null);
  const hinge={x:-.21,y:.1,z:.2,id:0};
  const mount={pos:[0,.06,-.06,0,.16,-.06,0,.1,.06],idx:[0,1,2],hinge};
  const pose=airframeBarrier([], [mount]),{make}=poweredArticle();
  const at0=pose(make(0)),at90=pose(make(90));
  const a=[-.24,.2,.2],b=[-.18,.2,.2];
  assert.ok(at0.hit(a,b));assert.equal(at90.hit(a,b),null);
  assert.ok(at90.hit([-.31,.05,.2],[-.31,.15,.2]));
  const s=make(28,{ground:true},31,4);
  const mesh=extrudedSection(0),barrier=buildSkinBarrier([mesh]);
  const solution=surfaceSolution(prepareModel([mesh],s,false,[mount]),s);
  const c=Math.cos(s.alpha),h=Math.sin(s.alpha);
  assert.ok(solution.traces.some(l=>l.jet)&&solution.traces.some(l=>!l.jet));
  for(const line of solution.traces){
    let start;
    for(const sample of line.points){
      const [x,y,z]=sample,end=[-c*x-h*y,c*y-h*x,z];
      assert.ok(sample.every(Number.isFinite)&&y>= -s.propulsion.setup.floor);
      if(start)assert.ok(!barrier.hit(start,end)&&!pose(s).hit(start,end));
      start=end;
    }
  }
});


test('the tilt survey compares matched conditions and revisits signed peaks only',async()=>{
  const {recordTilt,measuredPeaks}=await import('../../../solutions/aam/aircraft_analysis/ui/tilt_survey.js');
  const {make}=poweredArticle(),v={stage:{model:{uuid:'A'}},sweep:{}};
  function record(angle,thrust,mean,power=65){
    const {propulsion,alpha}=make(angle,{power});
    recordTilt(v,{propulsion,alpha,tilt:angle,impact:{front:true,thrust,wing:{mean},incoming:angle/10}});
  }
  record(0,2,34);record(35,-20,26);record(80,12,41);record(35,-19,25);
  assert.equal(v.survey.points.size,3);
  const peaks=measuredPeaks([...v.survey.points.values()]);
  assert.deepEqual(peaks.map(({k,angle,value})=>[k,angle,value]),[
    ['wing',80,41],['inlet',80,8],['rear',35,-19]
  ]);
  record(33,100,8,60);
  assert.equal(v.survey.points.size,1);
  assert.deepEqual(measuredPeaks([...v.survey.points.values()]),[]);
  v.sweep=null;record(28,5,12,60);
  assert.equal(v.survey.points.size,1);
  v.stage.model.uuid='B';record(0,2,34,60);
  assert.equal(v.survey,null);
});

test('tilt changes reuse only a geometrically identical reference, including full-tilt aircraft',()=>{
  const {make,report}=poweredArticle();
  const wing=extrudedSection(0),model=prepareModel([wing],make(25),false);
  const evaluate=angle=>surfaceSolution(model,make(angle),true);
  evaluate(15);
  const staticRear=model.reference;
  evaluate(48);
  assert.strictEqual(model.reference,staticRear);
  for(const m of report.geometry.motors)m.tilt=true;
  const tilted=evaluate(48);
  assert.notStrictEqual(model.reference,staticRear);
  const control=surfaceSolution(prepareModel([wing],make(48),false),make(48),true);
  assert.deepEqual(tilted.delta,control.delta);
  assert.deepEqual(tilted.impact,control.impact);
  close(tilted.impact.thrust,tilted.impact.rear.reduce((sum,m)=>sum+m.thrust,0));
});


test('parallel rakes retain every checked point, disk order, phase and pressure through a tilt change',async()=>{
  const {tracePacket,traceFields,integrateTraces,joinTraces,packTraces}=
    await import('../../../solutions/aam/aircraft_analysis/ui/trace_batch.js');
  const {make}=poweredArticle();
  const model=prepareModel([extrudedSection(0)],make(),false);
  const cache={},layouts=[];
  let layoutsSent=0;
  function compute(planes,sides,state){
    const packet=tracePacket(planes,sides,cache);
    if(packet.layout)layoutsSent++;
    const results=[];
    for(let lane=2;lane>=0;lane--){
      const {layout,strengths}=structuredClone(packet);
      if(layout)layouts[lane]=layout;
      const part=traceFields(layouts[lane],strengths,state);
      const lines=integrateTraces(part.planes,part.sides,state,model.barrier(state),false,lane,3);
      const buffer=packTraces(lines);
      results.push(structuredClone(lines,{transfer:[buffer]}));
      assert.equal(buffer.byteLength,0);
    }
    return joinTraces(results);
  }
  for(const state of [make(12),make(55,{ground:true},36,4),make(90,{power:0}),make(20,{},0)]){
    const serial=surfaceSolution(model,state,true);
    const parallel=surfaceSolution(model,state,true,compute);
    assert.deepEqual(parallel.cp,serial.cp);
    assert.deepEqual(parallel.delta,serial.delta);
    assert.deepEqual(parallel.impact,serial.impact);
    assert.equal(parallel.traces.length,serial.traces.length);
    parallel.traces.forEach(({samples,...details},i)=>{
      const {points,...rest}=serial.traces[i];
      assert.deepEqual(details,rest);
      assert.deepEqual([...samples],points.flat());
    });
  }
  assert.equal(layoutsSent,1);
});

test('a tilt pass displays 30 complete fields per second at the requested angular rate',async()=>{
  const {FlightLab}=await import('../../../solutions/aam/aircraft_analysis/ui/studio.js');
  for(const hz of [30,32,60,90,120,144]){
    const sampled=[];
    const lab={sweep:{elapsed:0,dir:1},stage:{surface:{busy:false,prepareSweep:()=>true}},options:{tilt:0},
      d:{tilt_rate:8},root:{querySelectorAll:()=>[]},
      pose(){sampled.push(this.options.tilt);},stopSweep(){this.sweep=null;}};
    const step=()=>FlightLab.prototype.advanceTilt.call(lab,1/hz);
    for(let j=0;j<hz;j++)step();
    assert.equal(lab.options.tilt,8);
    assert.equal(sampled.length,30);
    assert.deepEqual(sampled.slice(0,4),[.3,.5,.8,1.1]);
    lab.stage.surface.busy=true;step();step();
    assert.equal(lab.options.tilt,8);
    lab.stage.surface.busy=false;
    for(let j=0;j<22*hz&&lab.sweep;j++)step();
    assert.equal(sampled.length,676);
    assert.equal(sampled.filter(t=>t===90).length,1);
    assert.deepEqual(sampled.slice(336,339),[89.9,90,89.7]);
    assert.equal(sampled.at(-1),0);
    assert.equal(lab.sweep,null);
  }
});


test('slow solves and live edits never apply a partial tilt or replay a stale backlog',async()=>{
  const {FlightLab}=await import('../../../solutions/aam/aircraft_analysis/ui/studio.js');
  let ready=false;
  const planned=[],shown=[];
  const surface={busy:false,prepareSweep(stats,drive,tilt,after){
    planned.push([tilt,after]);return ready;
  }};
  const lab={sweep:{elapsed:0,dir:1},stage:{surface},options:{tilt:89.5},d:{tilt_rate:8},
    pose(){shown.push(this.options.tilt);}};
  const step=dt=>FlightLab.prototype.advanceTilt.call(lab,dt);
  step(0);step(1);
  assert.deepEqual(planned,[[89.8,90],[89.8,90]]);
  assert.deepEqual(shown,[]);
  ready=true;step(1/120);
  assert.deepEqual(shown,[89.8]);
  assert.deepEqual(planned.at(-1),[90,89.7]);
  step(1/120);step(1/120);
  assert.deepEqual(shown,[89.8,90]);
  lab.draggingDrive=true;step(.5);
  lab.draggingDrive=false;step(1/60);
  assert.equal(lab.options.tilt,90);
  step(1/60);
  assert.equal(lab.options.tilt,89.7);
});

test('the last sweep step has no prediction past zero',async()=>{
  const {FlightLab}=await import('../../../solutions/aam/aircraft_analysis/ui/studio.js');
  const planned=[],surface={busy:false,prepareSweep(stats,drive,tilt,after){planned.push([tilt,after]);return true;}};
  const lab={sweep:{elapsed:0,dir:-1},stage:{surface},options:{tilt:.2},d:{tilt_rate:8},survey:{},
    pose(){assert.equal(this.options.tilt,0);assert.equal(this.sweep,null);},
    stopSweep:FlightLab.prototype.stopSweep,query:()=>null};
  FlightLab.prototype.advanceTilt.call(lab,1/30);
  assert.equal(lab.survey.last,true);
  assert.deepEqual(planned,[[0,undefined]]);
});


test('the tilt slider retains tenths of a degree when switching between sweep and manual control',async()=>{
  const {field}=await import('../../../solutions/aam/aircraft_analysis/ui/instruments.js');
  const html=field({t:ko=>ko,d:{},book:{limits:{}},options:{tilt:63.5}},'tilt');
  assert.match(html,/<input type="range"[^>]*step="0\.1"[^>]*value="63\.5"/);
  assert.match(html,/<input id="fl-tilt"[^>]*value="63\.5"/);
});

test('inlet angles specify the source, independent of rig pitch and the flight crosswind',async()=>{
  for(const degrees of [-12,0,18]){
    const pitch=degrees*Math.PI/180;
    for(const [azimuth,elevation,along,vertical,w] of [[-90,0,0,0,1],[90,0,0,0,-1],
      [180,0,-1,0,0],[0,90,0,-1,0],[45,-90,0,1,0],[45,45,.5,-Math.SQRT1_2,-.5]]){
      const d=inletVector({inlet:{azimuth,elevation},speed:18},pitch);
      close(d.u*Math.cos(pitch)+d.v*Math.sin(pitch),along);
      close(d.v*Math.cos(pitch)-d.u*Math.sin(pitch),vertical);
      close(d.w,w);close(Math.hypot(d.u,d.v,d.w),1);
    }
  }
  assert.equal(inletVector({speed:0,inlet:{elevation:-90}},0),null);
  assert.equal(inletVector({speed:20,inlet:{azimuth:0,elevation:0}},0),null);
  const {d,report,make}=poweredArticle();
  const head=solveState(d,{...report,tunnel:{...report.tunnel,inlet:{azimuth:0,elevation:0}}},0,0,
    {power:65,ground:false,target:'all',interact:true});
  assert.deepEqual(head,make());
});

test('both components change the actual incident disk velocities, ground board and panel head',async()=>{
  const {d,report}=poweredArticle();
  const {sideIncident,sectionIncident}=await import('../../../solutions/aam/aircraft_analysis/ui/surface_sections.js');
  const run=(azimuth,elevation,speed=36)=>solveState(d,{...report,tunnel:{
    ...report.tunnel,speed,inlet:{azimuth,elevation}}},0,0,{power:65,interact:false,ground:true});
  const left=run(-90,0),right=run(90,0),top=run(0,90),floor=run(0,-90);
  for(const m of left.propulsion.disks){close(m.w,36);assert.ok(m.lateral>0);}
  for(const m of right.propulsion.disks){close(m.w,-36);assert.ok(m.lateral<0);}
  close(top.propulsion.disks[0].axial,36);
  close(floor.propulsion.disks[0].axial,-36);
  assert.ok(top.propulsion.up<floor.propulsion.up);
  assert.ok(top.propulsion.setup.ground);
  assert.equal(floor.propulsion.setup.ground,false);
  assert.ok(run(0,-90,0).propulsion.setup.ground);
  const diag={...run(-45,45),propulsion:null,disks:[]},xz=[],xy=[];
  sectionIncident(diag,0)(0,0,xy);sideIncident(diag,0)(0,0,xz);
  close(xy[0],.5);close(xy[1],-Math.SQRT1_2);close(xz[1],.5);
  for(const [u,v,head] of [xz,xy])close(1+head-u*u-v*v,0);
});

test('oblique ribbons start upstream, remain finite and retain the same solution across worker lanes',async()=>{
  const {tracePacket,traceFields,integrateTraces,joinTraces}=await import('../../../solutions/aam/aircraft_analysis/ui/trace_batch.js');
  const {d,report,make}=poweredArticle();
  const model=prepareModel([extrudedSection(0)],make(),false);
  const cache={},layouts=[];
  function split(planes,sides,state){
    const packet=tracePacket(planes,sides,cache);
    return joinTraces([0,1].map(lane=>{
      if(packet.layout)layouts[lane]=structuredClone(packet.layout);
      const field=traceFields(layouts[lane],packet.strengths,state);
      return integrateTraces(field.planes,field.sides,state,model.barrier(state),false,lane,2);
    }));
  }
  let previous;
  for(const [azimuth,elevation] of [[-90,0],[90,0],[0,90],[0,-90],[180,0],[32,28]]){
    const state=solveState(d,{...report,tunnel:{...report.tunnel,inlet:{azimuth,elevation}}},33,0,
      {interact:true,ground:true,power:62});
    const data=surfaceSolution(model,state,true);
    assert.notEqual(model.reference.key,previous);previous=model.reference.key;
    const parallel=surfaceSolution(model,state,true,split);
    assert.deepEqual(data.traces,parallel.traces);
    assert.deepEqual(data.cp,parallel.cp);
    assert.ok(data.profiles.some(s=>s.z<0)&&data.profiles.some(s=>s.z>0));
    const air=data.traces.filter(l=>!l.jet);
    assert.ok(air.length>=6);
    const {along,vertical,w}=state.inlet;
    for(const {points,tip} of air){
      const [x,y,z]=points[0];
      assert.ok(points.every(p=>p.every(Number.isFinite)));
      // The inlet rakes start upstream. Tip filaments start on the outboard trailing edge.
      if(tip)assert.ok(tip*z>state.span*.26);
      else assert.ok(-x*along+y*vertical+z*w<0);
      assert.ok(points.every(p=>p[1]>=-(state.propulsion.setup.ground?state.propulsion.setup.floor:.68)));
    }
    assert.ok(data.cp.every(array=>array.every(Number.isFinite)));
  }
});

test('direction presets and paired angle controls preserve flight settings when changing the tunnel inlet',async()=>{
  const {windControls,changeInlet}=await import('../../../solutions/aam/aircraft_analysis/ui/wind_controls.js');
  const options=Object.freeze({speed:20,wind:5,elevation:1200});
  let commits=0;
  const lab={options,inlet:{azimuth:0,elevation:0},stats:{tunnel:{speed:20}},
    query:()=>null,t:ko=>ko,pose(){commits++;},top(){},bottom(){}};
  const html=windControls(lab);
  assert.match(html,/id="fl-wind-elevation"/);
  assert.doesNotMatch(html,/id="fl-elevation"/);
  for(const [name,azimuth,elevation] of [['rear',180,0],['above',0,90],['left',-90,0],
    ['right',90,0],['below',0,-90],['front',0,0]]){
    changeInlet(lab,name);
    assert.deepEqual(lab.stats.tunnel.inlet,{azimuth,elevation});
  }
  const input=(axis,valueAsNumber)=>({type:'range',dataset:{inlet:axis},validity:{valid:true},valueAsNumber});
  changeInlet(lab,input('azimuth',47),false);
  assert.equal(lab.draggingInlet,true);
  assert.equal(commits,6);
  changeInlet(lab,input('elevation',-22));
  assert.equal(commits,7);
  assert.equal(lab.draggingInlet,false);
  assert.deepEqual(lab.stats.tunnel,{speed:20,inlet:{azimuth:47,elevation:-22}});
  assert.equal(lab.options,options);
});

test('flight fields project air minus ground velocity into rolled body axes with a fixed external wind',async()=>{
  const {flightField}=await import('../../../solutions/aam/aircraft_analysis/ui/flight_flow.js');
  const {d,report}=poweredArticle();
  for(const heading of [0,37,270]){
    const f={wind_ned_mps:[-5,4,2],north_mps:20,climb_mps:3,east_mps:1,pitch_deg:6,roll_deg:11,heading_deg:heading,
      tilt_deg:45,rotor_thrust_n:[900,0,1700,1400],rotor_induced_mps:[9,0,14,12],power_kw:113};
    const a=relativeAir(f,99,4);
    assert.deepEqual(a,[-25,-5,3]);
    const {stats,drive,tilt}=flightField(report,f);
    close(stats.tunnel.speed,Math.hypot(...a));
    const state=solveState(d,stats,tilt,0,drive);
    const {u,v,w}=state.inlet;
    const [X,Y,Z]=aircraftBasis(6,11,heading);
    for(let k=0;k<3;k++)close((-X[k]*u+Y[k]*v+Z[k]*w)*state.speed,a[k]);
    assert.deepEqual(state.propulsion.disks.map(m=>m.thrust),f.rotor_thrust_n);
    assert.deepEqual(state.propulsion.disks.map(m=>m.vi),f.rotor_induced_mps);
    assert.equal(state.propulsion.kw,113);
    assert.equal(report.tunnel.speed,36);
  }
});

test('pressure in Pa and wake follow the flight loads through hover, tilt and motor loss',async()=>{
  const {flightField,flightForces}=await import('../../../solutions/aam/aircraft_analysis/ui/flight_flow.js');
  const {d,report,make}=poweredArticle();
  const model=prepareModel([extrudedSection(0)],make(),false);
  for(const tilt_deg of [0,65,90]){
    const f={wind_ned_mps:[0,0,0],north_mps:tilt_deg/2,east_mps:0,climb_mps:0,tilt_deg,
      rotor_thrust_n:[950,0,1200,1360],rotor_induced_mps:[7,0,9,9],power_kw:65};
    const {stats,drive}=flightField(report,f);
    const data=surfaceSolution(model,solveState(d,stats,tilt_deg,0,drive),true);
    assert.equal(data.noWind,tilt_deg===0);
    assert.equal(data.pressureScale,720);
    assert.ok(!data.impact&&data.cp.every(buf=>buf.every(Number.isFinite)));
    const forces=flightForces(report.geometry,f);
    close(data.propulsion.up,forces.up);close(data.propulsion.forward,forces.forward);
    close(forces.up,2560+950*Math.cos(tilt_deg*Math.PI/180));
    assert.ok(data.traces.some(t=>t.jet)&&!data.traces.some(t=>t.jet&&t.motor===1));
  }
});

test('trial interpolation uses a common sample for thrust, induced speed and airspeed at gust boundaries',()=>{
  const a={stage:'gust',heading_deg:0,rotors_rpm:[500],rotor_thrust_n:[1000],rotor_induced_mps:[7],
    north_mps:0,east_mps:1,climb_mps:0,wind_ned_mps:[0,1,0]};
  const b={...a,north_mps:10,rotor_thrust_n:[800],rotor_induced_mps:[6],wind_ned_mps:[0,8,0]};
  const trial={frames:[a,b]};
  const mid=sampleAt(trial,.15);
  close(mid.airspeed_mps,5);close(mid.rotor_thrust_n[0],900);close(mid.rotor_induced_mps[0],6.5);
  assert.equal(sampleAt(trial,.19999999999999998),b);
  assert.equal(a.rotor_thrust_n[0],1000);
});

test('touchdown keeps ambient flow while all thrust arrows and powered wake tracers go away',async()=>{
  const {flightField,flightForces}=await import('../../../solutions/aam/aircraft_analysis/ui/flight_flow.js');
  const {d,report,make}=poweredArticle();
  const model=prepareModel([extrudedSection(0)],make(),false);
  const f={north_mps:0,east_mps:0,climb_mps:0,wind_ned_mps:[-3,4,0],tilt_deg:0,power_kw:0,
    rotor_thrust_n:[0,0,0,0],rotor_induced_mps:[0,0,0,0],wing_lift_n:0};
  const {stats,drive}=flightField(report,f,12);
  const field=surfaceSolution(model,solveState(d,stats,0,0,drive),true);
  assert.ok(field.traces.length>0);
  assert.ok(field.traces.every(t=>!t.jet&&t.rake!=='rotor'));
  assert.equal(flightForces(report.geometry,f).total,0);
});

test('four and five digit airfoils close at the trailing edge and respond to signed incidence',()=>{
  for(const code of ['0012','2412','21006','23012','25024']){
    const points=airfoil(code);
    assert.deepEqual(points[0],points.at(-1));
    assert.ok(points.every(p=>p.every(Number.isFinite)));
  }
  for(const code of ['0112','2000','23112','0005','99999','<img>']){
    assert.equal(validFoil(code),false);
    assert.throws(()=>airfoil(code),RangeError);
  }
  const section=makeSpecimen('wing','0012');
  assert.ok(Math.abs(2*Math.max(...section.loop.map(p=>p[1]))-.12)<.001);
  const lift=a=>specimenSolution(section,a).cl;
  assert.ok(Math.abs(lift(0))<1e-6&&Math.abs(lift(5)+lift(-5))<1e-6&&lift(5)>.4);
  for(const code of ['2412','23012'])assert.ok(specimenSolution(makeSpecimen('wing',code),0).cl>.1);
});

test('wing rolls follow both measured trailing edges in 3D, reverse with load and stop with the fan',()=>{
  const {make}=poweredArticle(),flow=(angle,speed=36)=>make(0,{power:0},speed,angle);
  function rolls(y,angle,speed){
    const state=flow(angle,speed);
    const model=prepareModel([extrudedSection(y)],state,false);
    const lines=surfaceSolution(model,state,true).traces.filter(line=>line.tip);
    const guard=model.barrier(state),a=Math.cos(state.alpha),s=Math.sin(state.alpha);
    const body=([x,h,z])=>[-a*x-s*h,a*h-s*x,z];
    for(const line of lines){
      const ps=line.points.map(body);
      for(let i=1;i<ps.length;i++)assert.ok(!guard.hit(ps[i-1],ps[i]));
      assert.ok(Math.abs(ps[0][2])>.4&&ps[0][0]>.1);
      for(const k of [1,2])assert.ok(ps.some(p=>Math.abs(p[k]-ps[0][k])>.005));
      line.start=ps[0];
    }
    return lines;
  }
  const lines=rolls(0,6),higher=rolls(.06,6),negative=rolls(0,-6);
  assert.deepEqual(new Set(lines.map(l=>l.tip)),new Set([-1,1]));
  const spin=(list,side)=>Math.sign(list.find(l=>l.tip===side).points[0][3]);
  assert.equal(spin(lines,1),-spin(lines,-1));
  assert.equal(spin(lines,1),-spin(negative,1));
  close(higher[0].start[1]-lines[0].start[1],.06,.002);
  assert.equal(rolls(0,6,0).length,0);
});

test('blade streaklines start near each disk tip and do not join parcels through a solid',()=>{
  const {make}=poweredArticle(),field=make(62).propulsion;
  const strands=guard=>propellerTraces(field,[],guard).filter(t=>t.filament);
  const paths=strands();
  assert.deepEqual(paths.map(p=>p.motor),[0,1,2,3]);
  for(const {motor,points} of paths){
    const m=field.disks[motor],[x,y,z]=points[0];
    close(Math.hypot(-x-m.x,y-m.y,z-m.z),m.radius*.975);
    assert.ok(points.some(p=>p[2]>m.z+.4*m.radius)&&points.some(p=>p[2]<m.z-.4*m.radius));
    for(let i=1;i<points.length;i++)assert.ok(points[i][5]>points[i-1][5]);
  }
  const wall={hit:(a,b)=>(a[0]+.02)*(b[0]+.02)<0};
  for(const {points} of strands(wall))for(let i=1;i<points.length;i++)
    assert.ok(!wall.hit([-points[i-1][0]],[-points[i][0]]));
  assert.equal(propellerTraces(make(35,{power:0}).propulsion,[],null).length,0);
});

test('stretched rotor strands resolve the shear layer without long straight bridges',()=>{
  const {make}=poweredArticle();
  for(const tilt of [0,18,36,75,90]){
    const field=make(tilt,{},59,4).propulsion;
    const lines=propellerTraces(field,[],null).filter(l=>l.filament);
    assert.deepEqual(new Set(lines.map(l=>l.motor)),new Set([0,1,2,3]));
    for(const {points,motor} of lines){
      const limit=.40*field.disks[motor].radius;
      for(let i=1;i<points.length;i++){
        const a=points[i-1],b=points[i];
        assert.ok(Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2])<=limit,
          'detached parcels incorrectly connected across a stretched wake');
        assert.ok(b[5]>a[5]);
      }
    }
  }
});

test('propeller tip traces resolve a tight curl with intermediate parcel positions',()=>{
  const {make}=poweredArticle();
  const f=make(18,{},59,4).propulsion;
  const arcs=propellerTraces(f,[],null).filter(l=>l.filament);
  assert.equal(arcs.length,4);
  for(const {points} of arcs){
    for(let i=1;i<points.length-1;i++){
      const a=points[i-1],b=points[i],c=points[i+1];
      const dot=[0,1,2].reduce((s,k)=>s+(b[k]-a[k])*(c[k]-b[k]),0);
      const length=(p,q)=>Math.hypot(p[0]-q[0],p[1]-q[1],p[2]-q[2]);
      if(Math.min(length(a,b),length(b,c))<.003)continue;
      assert.ok(dot>.85*length(a,b)*length(b,c),'sharp corner in a continuous free wake');
    }
  }
});

test('rear disk inflow compares velocity vectors at fixed wind, with the receiving rotor excluded',()=>{
  const {make}=poweredArticle();
  const model=prepareModel([extrudedSection(0)],make(),false);
  const sample=state=>surfaceSolution(model,state,true).impact.rear[0].inflow;
  const state=make(62),field=state.propulsion,{baseline}=withoutSource(field),d=field.disks[2];
  const map=sample(state);
  assert.equal(map.length,121);
  assert.ok(map.every(x=>Number.isFinite(x)&&x>=0));
  assert.ok(Math.max(...map)-Math.min(...map)>.01);
  for(const [i,u,v] of [[0,0,0],[97,1,0],[103,0,1]]){
    const x=d.x+d.cos*d.radius*u,y=d.y+d.sin*d.radius*u,z=d.z+d.radius*v;
    const a=[],b=[];
    wakeAt(field,x,y,z,a,d.i);wakeAt(baseline,x,y,z,b,d.i);
    close(map[i],Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]),.0001);
  }
  assert.notDeepEqual(map,sample(make(0)));
  assert.equal(sample(make(62,{interact:false})),null);
  assert.deepEqual(surfaceSolution(model,make(62,{target:'rear'}),true).impact.rear,[]);
});

test('the wake accompanies lines and smoke, independently of Cp and the slice camera',()=>{
  const v=new FlightLab({language:'ko'});
  Object.assign(v,{tab:'tunnel',d:{name:'KP-2A'},flow:true,stats:poweredArticle().report,
    stage:{navigation:{view:'orbit'}}});
  for(const piece of [null,{kind:'sphere',speed:35,angle:0}]){
    v.piece=piece;
    for(const style of ['smoke','line']){
      v.flowStyle=style;v.flow=true;
      const html=piece?specimenPanel(v):visualization(v);
      assert.ok(html.includes('tracer:'+style)&&html.includes('data-do="pressure"'));
      assert.ok(!html.includes('tracer:vortex'));
      assert.ok(v.wakeEnabled&&!v.inSection&&v.pressure);
      v.stage.navigation.view='section';
      assert.ok(v.inSection&&v.pressure);
      v.flow=false;
      assert.ok(!v.wakeEnabled&&!v.inSection);
      v.stage.navigation.view='orbit';
    }
  }
  v.flow=true;v.piece.speed=0;
  assert.ok(!v.wakeEnabled);
  v.piece=null;v.rake='rotor';
  assert.ok(!v.wakeEnabled);
});

test('turning the blower rotates the wake without moving its sampled skin',()=>{
  const loop=[[-.22,0],[0,.024],[.22,0],[0,-.024],[-.22,0]];
  const wing={isWing:true,loop,role:'wing',volume:.012},body={...wing,isWing:false,role:'body'};
  const planes=[{z:-.33,surfaces:[wing]},{z:0,surfaces:[body]}];
  const sides={cabin:[{z:.025,surfaces:[body]}]};
  const alpha=.29,a=Math.cos(alpha),b=Math.sin(alpha);
  for(const [azimuth,elevation,axis] of [[0,0,[-1,0,0]],[180,0,[1,0,0]],[-90,0,[0,0,1]],
    [90,0,[0,0,-1]],[0,90,[0,-1,0]],[0,-90,[0,1,0]]]){
    const inlet=inletVector({speed:35,inlet:{azimuth,elevation}},alpha);
    const wakeCuts=wakeSections(planes,sides,{span:1,inlet});
    const result={wakeCuts,wakeCut:wakeCuts.wing,inlet,alpha};
    const r=wakePlane(result,'overview',35);
    assert.equal(r.horizontal,axis[2]!==0);
    close(r.speed,35);
    axis.forEach((v,k)=>close(r.along[k],v));
    for(const [i,[x,y]] of loop.entries()){
      const pt=r.horizontal?[-a*x-b*r.z,a*r.z-b*x,y]:[-a*x-b*y,a*y-b*x,r.z];
      const [u,v]=r.loop[i];
      pt.forEach((value,k)=>close(r.origin[k]+r.along[k]*u+r.up[k]*v,value));
    }
    assert.equal(wakePlane(result,'all',0),null);
    assert.equal(wakePlane(result,'front',35),null);
    assert.equal(wakePlane(result,'tail',35),null);
    if(axis[2])assert.equal(wakePlane(result,'wing',35),null);
  }
});

test('powered paths carry signed curl only downstream and follow tilted disks',()=>{
  const {make}=poweredArticle();
  for(const tilt of [0,55,90]){
    const field=make(tilt,{target:'front',interact:false},0).propulsion;
    for(const m of field.disks){
      const sample=[m.x+m.radius*m.sin,m.y-m.radius*m.cos,m.z];
      const turn=rotorCurl(field,m,sample);
      if(!m.vi)assert.equal(turn,0);
      else assert.ok(turn*m.spin>.1);
    }
    const lines=propellerTraces(field,[],null);
    assert.ok(lines.length>2&&lines.every(l=>l.curl));
    const table=lines.flatMap(l=>l.points);
    assert.ok(table.every(p=>Number.isFinite(p[3])&&Math.abs(p[3])<=1&&(p[5]>0||p[3]===0)));
    assert.ok(table.some(p=>p[3]>.04)&&table.some(p=>p[3]<-.04));
  }
});

test('a changing incidence keeps the downstream wake and updates its solid mask on the same worker',async()=>{
  const original=globalThis.self;
  let reply;
  globalThis.self={postMessage:(data,transfer)=>{reply=structuredClone(data,{transfer});}};
  try{
    await import('../../../solutions/aam/aircraft_analysis/ui/wake_worker.js');
    const body=makeSpecimen('wing','2412');
    const advance=(angle,speed,count,revision=1)=>{
      const {cut:loop}=specimenSolution(body,angle);
      self.onmessage({data:{loop,speed,count,revision}});
      assert.ok(reply.pixels&&!reply.failed);
      return reply;
    };
    const a=advance(4,44,400);
    const b=advance(6,45,1);
    assert.equal(b.steps,401,'advancing a moving cut must not restart the wake');
    const {width:w,height:h}=sectionWake(specimenSolution(body,6).cut,45).grid;
    let changed=0,kept=0;
    const reference=sectionWake(specimenSolution(body,6).cut,45).solid;
    for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
      const i=y*w+x,j=4*i;
      assert.equal(b.pixels[j+3],reference[i]?0:255);
      if(b.pixels[j+3]!==a.pixels[j+3])changed++;
      if(x>100&&Math.abs(a.pixels[j]-128)>6&&Math.abs(b.pixels[j]-a.pixels[j])<5)kept++;
    }
    assert.ok(changed>10&&kept>10,'new boundary and an already developed downstream flow');
    for(let k=0;k<15;k++)advance(6+Math.sin(k*.6)*4,45+k,15);
    const fresh=advance(-3,30,20,2);
    assert.equal(fresh.steps,20,'a new article must start its own wake');
    const control=sectionWake(specimenSolution(body,-3).cut,30);
    for(let k=0;k<20;k++)control.step();
    const bytes=new Uint8ClampedArray(w*h*4);
    control.sample(bytes);
    assert.deepEqual(fresh.pixels,bytes);
  }finally{
    if(original===undefined)delete globalThis.self;
    else globalThis.self=original;
  }
});

test('six specimens share pressure and wake geometry, with different sphere and cylinder Cp',()=>{
  for(const [kind,angle] of [['wing',9],['sphere',0],['cube',0],['tetra',0],['triangle',29],['cylinder',0]]){
    const s=specimenSolution(makeSpecimen(kind,'2412'),angle),lines=specimenPaths(s);
    assert.ok(lines.length>=12&&s.cp.every(Number.isFinite));
    const field=sectionWake(s.cut,35),{width,height}=field.grid;
    const bytes=new Uint8ClampedArray(width*height*4);
    for(let j=0;j<70;j++)field.step();
    field.sample(bytes);
    const current=specimenWakePaths(lines,s.cut,field.grid)(bytes);
    assert.ok(current.some((l,i)=>l.zi===0&&l!==lines[i]&&l.points.some(p=>-p[0]>.3)));
    for(const l of current)if(l.zi===0){
      assert.ok(l.points.every(p=>p.every(Number.isFinite)&&!containsPoint(s.cut,-p[0],p[1])));
    }
    for(const l of lines){
      assert.ok(l.points.every(p=>p.every(Number.isFinite)));
      if(l.zi===0)assert.ok(l.points.every(p=>!containsPoint(s.cut,-p[0],p[1])));
    }
    if(kind==='sphere')assert.equal(Math.min(...s.cp),-1.25);
    if(kind==='cylinder')assert.ok(Math.abs(Math.min(...s.cp)+3)<.02);
  }
});

test('the cylinder develops reversed flow and alternating transverse velocity under a steady inlet',()=>{
  const f=sectionWake(specimenSolution(makeSpecimen('cylinder'),0).cut,59);
  const {width,height}=f.grid,row=width*height/2;
  const mask=row+67,probe=row+112;
  let left=0,right=0,back=0;
  for(let i=0;i<4200;i++){
    f.step();
    if(i<2500)continue;
    left=Math.min(left,f.v[probe]);right=Math.max(right,f.v[probe]);back=Math.min(back,f.u[row+85]);
  }
  assert.ok(left<-.01&&right>.01&&back<-.005);
  assert.equal(f.u[mask],0);assert.equal(f.v[mask],0);
  const image=new Uint8ClampedArray(4*width*height);
  assert.equal(f.sample(image),4200);
  assert.equal(image[4*mask+3],0);assert.equal(image[4*probe+3],255);
  const solution=specimenSolution(makeSpecimen('cylinder'),0);
  const lines=specimenPaths(solution),original=structuredClone(lines);
  const update=specimenWakePaths(lines,solution.cut,f.grid),paths=update(image);
  const after=paths.map(l=>l.points.at(-1)[1]);
  for(let i=0;i<160;i++)f.step();
  f.sample(image);update(image);
  assert.deepEqual(lines,original);
  assert.ok(paths.some((l,i)=>l.zi===0&&Math.abs(l.points.at(-1)[1]-after[i])>.002));
  paths.forEach((l,i)=>{
    if(l.zi!==0)assert.equal(l,lines[i]);
    else assert.ok(l.points.every(p=>p.every(Number.isFinite)&&!containsPoint(solution.cut,-p[0],p[1])));
  });
});

test('overview keeps the primary trace of each part and full detail is still selectable',()=>{
  const lines=[{rake:'wing'},{rake:'tail'},{rake:'wing',secondary:true},{rake:'wing',detail:true}];
  assert.deepEqual(selectTraces(lines,'overview'),lines.slice(0,2));
  assert.deepEqual(selectTraces(lines,'all'),lines.slice(0,3));
  assert.equal(selectTraces(lines,'wing').length,3);
});

test('changing layout keeps the fitted cabin, skids and propeller selection through a wing change',()=>{
  const lab=new FlightLab({language:'ko'});
  const stock={shell:'kp2a_skid',name:'KP-2A',airframe:'vtol-front-tiltrotor',seats:4,span_m:10,area_m2:12};
  lab.book={presets:[{design:stock},{design:{airframe:'hexarotor-x'}}],visual_parts:{body_style:['kp2a','kp2a_skid']}};
  lab.d={...stock,blade_set:'urban'};
  lab.apply=d=>{lab.d=d;};
  lab.layout('hexarotor-x');
  assert.equal(lab.d.shell,undefined);
  assert.equal(lab.d.body_style,'kp2a_skid');
  assert.equal(lab.d.area_m2,0);
  lab.changed({dataset:{choice:'blade_set'},value:'tilt'},true);
  lab.layout(stock.airframe);
  assert.equal(lab.d.body_style,'kp2a_skid');
  assert.equal(lab.d.area_m2,12);
  assert.equal(lab.d.blade_set,'tilt');
  lab.changed({dataset:{choice:'blade_set'},value:''},true);
  assert.equal('blade_set' in lab.d,false);
  delete lab.book.visual_parts;
  lab.d={...stock};
  lab.layout('hexarotor-x');
  assert.equal('body_style' in lab.d,false);
});

test('drafting places disks on their shafts and the pusher behind the tail',()=>{
  const d={length_m:6,width_m:1,span_m:10,diameter_m:2,seats:4,dihedral_deg:0,sweep_deg:0,
    tail_ratio:.2,fin_ratio:.12,area_m2:10};
  const g={wing:true,height_m:1,wing_x_m:0,wing_z_m:0,cg_m:0,chord_m:1,motors:[
    {x:1,y:2,z:1,shaft_x_m:.25,disk_up_m:.5},{x:-3,y:0,z:0,disk_up_m:-.5,pusher:true}
  ]};
  const plan=drawing(d,g,s=>s,false,false,10),side=drawing(d,g,s=>s,true,false,10);
  assert.match(plan,/class="fd-disk" cx="20" cy="-12.5" r="10"/);
  assert.match(plan,/M-10 35L10 35/);
  assert.match(side,/M0 0L-10 0/);
  assert.match(side,/M-10 0L-10 -10/);
  assert.doesNotMatch(side,/M0 0L-10 -10/);
  assert.match(side,/M-2.5 -15L-22.5 -15/);
  assert.match(side,/M35 -10L35 10/);
  assert.doesNotMatch(plan+side,/NaN|undefined/);
});

test('volume atlas keeps both halves of a thin joined wing across slice boundaries',async()=>{
  const {volumeGrid,voxelHull,cellIndex}=await import('../../../solutions/aam/aircraft_analysis/ui/volume_grid.js');
  const g=volumeGrid(32);
  const block=(role,y)=>({role,pos:new Float32Array([-.14,y,-.48,.15,y,-.48,.15,y,.48,-.14,y,.48]),
    idx:[0,1,2,0,2,3]});
  const {mask,probes}=voxelHull(g,[block('wing',.012),block('joined',.207)]);
  const [x,y,z]=g.origin;
  const at=(i,j,k)=>mask[cellIndex(g,x+i,y+j,z+k)];
  for(let k=-14;k<=14;k++){
    assert.equal(at(0,0,k),2);
    assert.equal(at(0,6,k),3);
    assert.equal(at(0,2,k),0);
    assert.equal(at(12,2,k),0);
  }
  assert.ok(probes[0].length>=16&&probes[1].length>=16);
  for(const side of probes)for(const [i,lo,hi,k] of side){
    assert.equal(mask[cellIndex(g,i,hi,k)],0);
    assert.equal(mask[cellIndex(g,i,lo,k)],0);
    assert.ok(mask[cellIndex(g,i,hi-1,k)]&&mask[cellIndex(g,i,lo+1,k)]);
  }
});

test('3D domain uses body axes for wind, tilted thrust and floor, even after power loss',async()=>{
  const {volumeGrid,volumeInputs}=await import('../../../solutions/aam/aircraft_analysis/ui/volume_grid.js');
  const grid=volumeGrid(64);
  const stats={rho:1.225,tunnel:{speed:50},geometry:{extent_m:8}};
  const state={alpha:0,inlet:{u:.6,v:0,w:-.8}};
  const bare=volumeInputs(grid,stats,state);
  assert.deepEqual(bare.wind,[-30,0,-40]);
  assert.equal(bare.drives.length,0);
  const setup={speed:0,ground:true,floor:.22,interact:false};
  const disk={x:-.25,y:.1,z:-.3,radius:.14,sin:1,cos:0,spin:-1,pressure:250,vi:10,front:true,drive:true};
  const on=volumeInputs(grid,stats,state,{setup,disks:[disk]});
  const rotor=on.drives[0];
  assert.equal(rotor.position[0],.25);
  assert.equal(rotor.axis[0],-1);
  assert.equal(rotor.pressure,250);
  assert.equal(on.floor,.22);
  assert.ok(on.dt*20<=.125);
  const off=volumeInputs(grid,stats,state,{setup,disks:[{...disk,pressure:0,vi:0,drive:false}]});
  assert.equal(off.drives[0].pressure,0);
  assert.equal(off.active,false);
});

test('3D refinement follows the whole tilt envelope and retains the outer flow domain',async()=>{
  const {volumeGrid,volumeBounds,physicalCell,voxelHull}=await import('../../../solutions/aam/aircraft_analysis/ui/volume_grid.js');
  const {diskPose}=await import('../../../solutions/aam/aircraft_analysis/ui/section_geometry.js');
  const geometry={extent_m:10,motors:[{x:2.7,y:-2.21,z:.81,tilt:true,disk_up_m:.54,shaft_x_m:.08},
    {x:-2,y:2.2,z:.9,tilt:false,disk_up_m:.25}]};
  const meshes=[{pos:[-.403,-.085,-.5, .342,.257,.5, -.23,.16,.48],role:'wing'}];
  const bounds=volumeBounds(meshes,geometry,2.29);
  for(const n of [48,72,96,128]){
    const g=volumeGrid(n,bounds),base=volumeGrid(n);
    assert.equal(g.n,n);
    assert.ok(g.width*g.height<base.width*base.height*(n===128?.43:.87));
    assert.equal(g.width*g.height,g.nx*g.ny*g.nz);
    const dims=[g.nx,g.ny,g.nz],old=[base.nx,base.ny,base.nz];
    for(let j=0;j<3;j++){
      const real=i=>physicalCell(g,i,j)+.5-g.origin[j];
      assert.ok(Math.abs(real(0)-(.5-base.origin[j]))<1e-6);
      assert.ok(Math.abs(real(dims[j]-1)-(old[j]-.5-base.origin[j]))<1e-6);
      for(let k=1;k<dims[j];k++)assert.ok(real(k)-real(k-1)>=.9999);
      if(dims[j]<old[j])assert.ok(real(1)-real(0)>1||real(dims[j]-1)-real(dims[j]-2)>1);
    }
    for(const m of geometry.motors)for(let a=0;a<=90;a++){
      const p=diskPose(m,a);
      for(const sign of [-1,1]){
        const R=sign*1.145;
        [p.x+R*p.c,p.y-R*p.s,p.z+R].forEach((q,j)=>{
          const k=g.origin[j]-.5+q*n/10;
          for(const i of [k-2,k+2])assert.equal(physicalCell(g,i,j),i);
        });
      }
    }
    const count=h=>h.mask.reduce((a,x)=>a+Number(x!==0),0);
    assert.equal(count(voxelHull(base,meshes)),count(voxelHull(g,meshes)));
  }
});

test('flow budget preserves substep time, caps real time and backs off for slow frames',async()=>{
  const {FlowBudget}=await import('../../../solutions/aam/aircraft_analysis/ui/volume_budget.js');
  const clock=new FlowBudget();
  const step=.00068;
  let seconds=0;
  for(let i=0;i<180;i++){
    const count=clock.plan(.032,step);
    clock.measured(count*.32,count);
    if(i===79)seconds=0;
    if(i>=80)seconds+=count*step;
  }
  assert.ok(Math.abs(seconds-3.2)<step*2);
  const slow=clock.plan(.060,step);
  assert.ok(slow<46);
  for(let i=0;i<15;i++)clock.measured(50,10);
  assert.ok(clock.plan(.040,step)<=5);
  let ran=0;
  const busy=new FlowBudget();
  assert.equal(busy.submit(46,()=>ran++,()=>ran),8);
  assert.equal(ran,8);
  assert.ok(busy.quota<=8);
  const calm=new FlowBudget();
  let still=0;
  for(let i=0;i<240;i++)still+=calm.plan(.016,.048)*.048;
  assert.ok(Math.abs(still-3.84)<.05);
});

test('GPU readouts use signed pressure and aggregate only the rear disks on the aircraft',async()=>{
  const {volumeReadings}=await import('../../../solutions/aam/aircraft_analysis/ui/volume_grid.js');
  const drives=[{front:true,radius:.1},{front:false,radius:.1},{front:false,radius:.1}];
  const m=volumeReadings({drives,span:10},[1000,55,0,0, 200,2,0,0, 300,-1,0,0, -240,1,0,0, 130,1,0,0]);
  assert.equal(m.wing,-240);assert.equal(m.tail,130);assert.equal(m.through,.5);
  assert.ok(Math.abs(m.thrust-500*Math.PI)<1e-5);
  assert.equal(volumeReadings({drives:[],span:10},[0,0,0,0,0,0,0,0]).wing,null);
});

test('3D flow controls report actual cell count and do not label fallback pressure as GPU data',async()=>{
  const {gridOptions,volumeLegend,volumeGauges}=await import('../../../solutions/aam/aircraft_analysis/ui/volume_display.js');
  const t=(a,b)=>b,volume={resolution:128,enabled:true,supported:true};
  const {volumeGrid}=await import('../../../solutions/aam/aircraft_analysis/ui/volume_grid.js');
  assert.ok(!gridOptions(t,volume).includes('6,291,456'));
  const grid=volumeGrid(128,{lo:[-.41,-.09,-.5],hi:[.4,.26,.5]});
  volume.solver={grid,inputs:{span:10},rate:.913};
  const selection=gridOptions(t,volume);
  assert.match(selection,/128. selected/);
  assert.ok(selection.includes((grid.width*grid.height).toLocaleString('en-US')));
  assert.ok(selection.includes('78 mm'));
  assert.equal(volumeLegend(t,volume),'');
  const running={...volume,active:true,steps:16,seconds:.187,
    readings:{through:7.16,thrust:13508,alone:18000,wing:315,wingMean:-298.4,tail:null}};
  const gauges=volumeLegend(t,running);
  assert.match(gauges,/data-gauge="rate"><small>Speed<\/small><strong>0\.91<\/strong> ×/);
  assert.ok(gauges.includes('7.2')&&!gauges.includes('Tail'));
  // The wing shows its running mean with a true minus sign, the rear
  // thrust also against the same disks in free air.
  assert.match(gauges,/data-gauge="wing"><small>Wing Δp<\/small><strong>−298<\/strong> Pa/);
  assert.match(gauges,/data-gauge="alone"><small>vs\. isolated<\/small><strong>−25<\/strong> %/);
  assert.deepEqual(volumeGauges(t,running).map(item=>item[0]),['time','rate','wing','through','thrust','alone']);
  assert.ok(!volumeLegend(t,{...running,readings:{...running.readings,alone:null}}).includes('isolated'));
  assert.doesNotMatch(gridOptions(t,{supported:false}),/select/);
});

test('the flow key names what the grid draws and sets the vortex cloud apart from the lines',async()=>{
  const {flowKeys}=await import('../../../solutions/aam/aircraft_analysis/ui/volume_display.js');
  const t=(a,b)=>b,solver={kinds:[0,1,2],cloud:{visible:true}};
  const keys=flowKeys(t,{solver},{rake:'overview',wind:true,powered:true});
  assert.deepEqual(keys.map(k=>k.label),
    ['Tunnel flow','Wing and tail surface flow','Rotor wake','Vortices, colour by rotation']);
  assert.ok(keys.slice(0,3).every(k=>/^rgb\(/.test(k.colour)&&!k.colours));
  assert.equal(new Set(keys.at(-1).colours).size,2);
  solver.cloud.visible=false;solver.kinds=[2];
  assert.deepEqual(flowKeys(t,{solver},{rake:'front',wind:false,powered:true}).map(k=>k.label),['Front rotor wake']);
  assert.deepEqual(flowKeys(t,{solver},{rake:'rotor',wind:false,powered:false}).map(k=>k.label),['Flow through the rotors']);
  solver.kinds=[0];
  assert.deepEqual(flowKeys(t,{solver},{rake:'body',wind:false,powered:true}).map(k=>k.label),['Ambient air']);
  assert.deepEqual(flowKeys(t,null,{}),[]);
});

test('pressure sweeps damp every error within reach and the pressure scale ends on a round number',async()=>{
  const {sweepWeights,pressureRange}=await import('../../../solutions/aam/aircraft_analysis/ui/volume_projection.js');
  // What the sweeps leave of an error with one eigenvalue of the
  // diagonally scaled Poisson operator, which lies in (0, 2].
  function left(weights,eigen){
    let now=1,before=1;
    for(const [carry,gain] of weights)[now,before]=[now+carry*(now-before)-gain*eigen*now,now];
    return Math.abs(now);
  }
  for(const [count,leftover] of [[10,.12],[26,.12],[14,.2]]){
    const weights=sweepWeights(count,leftover);
    assert.equal(weights.length,count);
    const ratio=Math.cosh(Math.acosh(1/leftover)/count),edge=2*(ratio-1)/(ratio+1);
    for(let i=0;i<=200;i++)assert.ok(left(weights,edge+(2-edge)*i/200)<=leftover+1e-9);
    // Smoother errors shrink too, only more slowly.
    assert.ok(left(weights,edge/4)<1&&left(weights,edge/4)>leftover);
  }
  // More sweeps reach smoother errors.
  assert.ok(left(sweepWeights(26),.01)<left(sweepWeights(10),.01));
  assert.deepEqual([2273,2132,1911,1000,96,.4].map(pressureRange),[2400,2400,2000,1000,100,1]);
});

test('the signed pressure scale marks round values at the places the square-root colours give them',async()=>{
  const {signedMarks}=await import('../../../solutions/aam/aircraft_analysis/ui/pressure_display.js');
  const {pressureRange}=await import('../../../solutions/aam/aircraft_analysis/ui/volume_projection.js');
  // A round range puts a quarter of it halfway to each end.
  assert.deepEqual(signedMarks(2400),[[0,'−2,400'],[.25,'−600'],[.5,'0'],[.75,'+600'],[1,'+2,400']]);
  for(const pa of [.4,3,9,17,45,96,250,720,2132,4700,9000,60000]){
    const range=pressureRange(pa),marks=signedMarks(range);
    assert.deepEqual(marks.map(m=>m[0]),[0,.25,.5,.75,1],`${range}`);
    // The label is the value itself, not a rounding of it.
    assert.equal(Number(marks[3][1].replace(/[+,]/g,'')),range/4,`${range}`);
  }
  // The surface maps keep ranges that are not round: the ends stay exact and
  // the inner marks move to a round value.
  for(const [range,inner] of [[1911,500],[720,200],[955,250],[37,10]]){
    const marks=signedMarks(range),at=.5*Math.sqrt(inner/range);
    assert.deepEqual(marks.map(m=>m[1]),['−'+range.toLocaleString('en-US'),'−'+inner,'0','+'+inner,'+'+range.toLocaleString('en-US')]);
    assert.ok(Math.abs(marks[1][0]-(.5-at))<1e-12&&Math.abs(marks[3][0]-(.5+at))<1e-12);
    assert.ok(marks[1][0]>.15&&marks[1][0]<.35);
  }
});

test('compact GPU seeding covers each disk and both wing banks even for four or six motors',async()=>{
  const {seedPlan}=await import('../../../solutions/aam/aircraft_analysis/ui/volume_trails.js');
  for(const n of [4,6,8]){
    const drives=Array.from({length:n},(_,i)=>({front:i%2===0}));
    const plan=seedPlan('overview',drives);
    const motors=plan.filter(([k])=>k===2).map(r=>r[1]);
    const panels=plan.filter(([k])=>k===1).map(r=>r[1]);
    assert.equal(new Set(motors).size,n);
    assert.deepEqual(new Set(panels),new Set([0,1]));
    const counts=drives.map((d,i)=>motors.filter(k=>k===i).length);
    assert.ok(Math.max(...counts)-Math.min(...counts)<=1);
    assert.ok(seedPlan('front',drives).every(([k,i])=>k===2&&drives[i].front));
    assert.ok(seedPlan('tail',drives).every(([k,i])=>k===1&&i===1));
    assert.ok(seedPlan('wing',drives).every(([k,i])=>k===1&&i===0));
    assert.ok(seedPlan('body',drives).every(([k])=>k===0));
  }
});

test('stationary rotor rakes follow their hubs without depositing momentum or reporting thrust',async()=>{
  const {volumeGrid,volumeInputs,volumeReadings}=await import('../../../solutions/aam/aircraft_analysis/ui/volume_grid.js');
  const stats={rho:1.2,tunnel:{speed:10},geometry:{extent_m:10,motors:[{x:2,z:1,y:-3,tilt:true}]}};
  const spec=volumeInputs(volumeGrid(),stats,{alpha:0,tilt:90},null,{diameter_m:2});
  assert.deepEqual(spec.drives[0].position,[.2,.1,-.3]);
  assert.equal(spec.drives[0].pressure,0);
  assert.equal(spec.drives[0].axis[0],-1);
  assert.equal(volumeReadings(spec,new Float32Array(12)).thrust,null);
});
