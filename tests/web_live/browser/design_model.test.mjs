// Step 2 of 설계: what its table and its graphs say of an examined design.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ask} from '../../../solutions/aam/aircraft_design/ui/model_page.js';
import {graph as drawn,keepReadable} from '../../../solutions/aam/aircraft_design/ui/model_graphs.js';
import {sections,signed} from '../../../solutions/aam/aircraft_design/ui/model_sections.js';

const ko=text=>text;
const span=(first,last,count)=>Array.from({length:count},(_,i)=>first+(last-first)*i/(count-1));
const pairs=rows=>Object.entries(rows).map(([key,[formula,avl]])=>({key,formula,avl:avl??null}));
const CRUISE=50;

// A made-up wing with round numbers: CL = CL0 + CLa α up to CLmax, CD = CD0 + k CL², Cm = Cm0 − margin CL.
function curves({slope,zero,most,drag,k,margin}){
  const alpha_deg=span(-8,20,57);
  const cl=alpha_deg.map(a=>Math.min(most,zero+slope*a*Math.PI/180));
  return {alpha_deg,cl,cd:cl.map(c=>drag+k*c*c),cm:cl.map(c=>-margin*c)};
}
const ESTIMATE={slope:5,zero:.2,most:1.5,drag:.04,k:.05,margin:.1};
const LATTICE={slope:4,zero:.3,most:1.5,drag:.04,k:.04,margin:.06};

function winged({solved=true,seats=4}={}){
  const both=(formula,avl)=>[formula,solved?avl:null];
  const speed_mps=span(25,62.5,41);
  const level=w=>({drag_n:speed_mps.map(v=>w*v),power_kw:speed_mps.map(v=>w*v*v/1000)});
  return {
    design:{mtow_kg:2000,cg_pct:40,cruise_mps:CRUISE,seats,motor_kw:100,area_m2:12},
    answer:{ready:true,warnings:[],rho:1.2,mass_budget:[500,seats*100,200,700],headroom_kg:600-seats*100,gains:{lag_s:.1},thrust_weight:1.6,
      oei_ratio:1.1,disk_loading:400,hover_kw:400,hover_min:9.5,drag_area_m2:.48,
      geometry:{wing:{},inertia:[2000,3000,4500],lift_count:6,motors:Array(6).fill({})},
      model:{source:solved?'avl':'formula',reason:solved?null:'no_solver',drive_thrust_n:6000,
        derivatives:pairs({CLa:both(5,4),CL0:both(.2,.3),CLmax:both(1.5,1.5),CD0:both(.04,.04),k:both(.05,.04),margin:both(.1,.06),
          Cma:both(-.5,-.24),CYb:both(-.3,-.4),Clb:both(-.08,-.09),Cnb:both(.09,.05),Clp:both(-.26,-.41),Cmq:both(-3.7,-7.3),
          Cnr:both(-.1,-.11),Clr:both(0,.16),Cnp:both(0,-.025),Cm0:both(0,.02)}),
        surfaces:pairs({roll:both(9000,8000),pitch:both(12000,11000),yaw:both(4500,5000)}),
        figures:pairs({stall_mps:both(38,38),cruise_cl:both(.6,.62),trim_alpha_deg:both(4.6,4.58),glide:both(10.3,11.2),best_glide:both(11.2,12.5),
          roll_s:both(.5,.32),pitch_s:both(.8,.4),yaw_s:both(1.6,1.45),cruise_kw:both(125,115),range_km:both(120,130)}),
        curves:{formula:curves(ESTIMATE),avl:solved?curves(LATTICE):null},
        level:{speed_mps,formula:level(50),avl:solved?level(46):null},
        modes:solved?{short_period:{damping:.6,frequency_radps:2.5},phugoid:{damping:.05,frequency_radps:.2},dutch_roll:{damping:.2,frequency_radps:1.6},
          roll_s:.3,spiral_per_s:-.02}:null,trim_elevator_deg:solved?-1.94:null}}};
}
function wingless(){
  const speed_mps=span(0,25,41),drag=speed_mps.map(v=>.5*1.2*v*v*.8);
  return {design:{mtow_kg:735,cg_pct:50,cruise_mps:20,seats:2,motor_kw:40,area_m2:0},
    answer:{ready:true,warnings:[],rho:1.2,mass_budget:[200,180,90,230],headroom_kg:35,gains:{lag_s:.08},thrust_weight:1.9,oei_ratio:1.2,disk_loading:300,
      hover_kw:90,hover_min:14,drag_area_m2:.8,geometry:{wing:null,inertia:[300,320,560],lift_count:4,motors:Array(4).fill({})},
      model:{source:'formula',reason:'no_wing',drive_thrust_n:3400,derivatives:[],surfaces:[],figures:pairs({cruise_kw:[70],range_km:[24]}),
        curves:null,level:{speed_mps,formula:{drag_n:drag,power_kw:drag.map((n,i)=>60+n*speed_mps[i]/1000)},avl:null},modes:null}}};
}
const read=({answer,design},side='avl')=>Object.fromEntries(sections(answer,design,side,ko).map(section=>[section.key,section]));
const value=(section,words)=>section.rows.find(row=>row.name.includes(words));
const graph=(section,words)=>section.graphs.find(item=>item.title.includes(words));

test('a wing has seven sections, no wing has three, and the motion needs AVL',()=>{
  assert.deepEqual(Object.values(read(winged())).map(s=>s.name),['질량','양력과 항력','안정성','감쇠','조종면','추진','운동 특성']);
  assert.deepEqual(Object.keys(read(winged({solved:false}))),['mass','lift','stability','damping','surfaces','drive']);
  assert.deepEqual(Object.values(read(wingless())).map(s=>s.name),['질량','항력','추진']);
});

test('the switch changes the values and their source, not what AVL does not find',()=>{
  const avl=read(winged()),formula=read(winged(),'formula');
  const seen=(all,key,words)=>{const row=value(all[key],words);return [row.value,row.source];};
  assert.deepEqual(seen(avl,'lift','CLα'),['4.00','avl']);
  assert.deepEqual(seen(formula,'lift','CLα'),['5.00','formula']);
  assert.deepEqual(seen(avl,'stability','정적 여유'),['6.0','avl']);
  assert.deepEqual(seen(formula,'stability','정적 여유'),['10.0','formula']);
  for(const words of ['CD0','CLmax','실속 속도'])assert.equal(value(avl.lift,words).source,'formula',words);
  assert.deepEqual(seen(avl,'mass','최대 이륙 중량'),['2,000.0','given']);
  assert.deepEqual(seen(avl,'drive','순항 출력'),['115','avl']);
  assert.equal(value(avl.drive,'호버 출력').source,'formula');
  // The estimate knows no elevator, so what AVL has found stays in sight.
  assert.deepEqual(seen(avl,'surfaces','순항 승강타'),['-1.94','avl']);
  assert.deepEqual(seen(formula,'surfaces','순항 승강타'),['-1.94','avl']);
  assert.equal(value(read(winged({solved:false})).surfaces,'순항 승강타'),undefined);
  // Without AVL the switch has nothing to choose from, whatever it says.
  assert.deepEqual(read(winged({solved:false}),'avl'),read(winged({solved:false}),'formula'));
});

test('a value the examination warns of is marked, and its section',()=>{
  const marked=(made,...warnings)=>{
    made.answer.warnings=warnings;
    return Object.values(read(made)).filter(s=>s.caution).map(s=>[s.key,s.caution,s.rows.filter(row=>row.caution).map(row=>row.name)]);
  };
  assert.deepEqual(marked(winged()),[]);
  assert.deepEqual(marked(winged(),'trim'),[['stability','trim',['정적 여유']]]);
  assert.deepEqual(marked(winged(),'loading','stall','wing','power'),
    [['mass','loading',['남은 질량']],['lift','wing',['가로세로비','실속 속도']],['drive','power',['순항 출력']]]);
  assert.deepEqual(marked(wingless(),'loading','hover'),[['mass','loading',['남은 질량']],['drive','hover',['추력 중량비']]]);
  // Outlines are looked at in the step before: no value here is to blame.
  assert.deepEqual(marked(winged(),'body','rotors','seats'),[]);
});

test('the words of the plan view keep 11 px on the screen however small the drawing is',()=>{
  const letters=scale=>{
    let size;keepReadable({getScreenCTM:()=>({a:scale}),style:{setProperty:(name,value)=>{size=parseFloat(value);}}});
    return size;
  };
  assert.equal(letters(1.2),14);
  for(const scale of [.4,.55,.78])assert.ok(Math.abs(letters(scale)*scale-11)<.05,String(scale));
});

test('centre of gravity, neutral points and their names stay in the picture of the chord',()=>{
  const picture=(cg_m,margins,t)=>{
    const nodes=[],document={createElement(){const node={dataset:{},append(){}};nodes.push(node);return node;}};
    drawn(document,{kind:'chord',title:'',geometry:{cg_m,wing_x_m:1,chord_m:2},
      points:margins.map((margin,i)=>({tone:'avl',quiet:i<margins.length-1,name:'',margin}))},t);
    return nodes.at(-1).innerHTML;
  };
  // The quarter chord is at 1 m, the leading edge at 1.5 m: before the wing, on it, behind it; far and near, stable and not.
  for(const words of [ko,(korean,english)=>english])for(const cg_m of [4,1.5,1,.2,-.4,-1])for(const margins of [[.1],[1.4],[-.6],[.2,-1.7],[.02,.03]]){
    const svg=picture(cg_m,margins,words),said=cg_m+' '+margins;
    const xs=[...svg.matchAll(/circle cx="([-\d.]+)"/g),...svg.matchAll(/am-neutral" d="M([-\d.]+)/g)].map(m=>+m[1]);
    assert.equal(xs.length,1+margins.length);
    assert.ok(xs.every(x=>x>=20&&x<=380),said+' at '+xs);
    for(const [,x,anchor,text] of svg.matchAll(/<text x="([-\d.]+)" y="[-\d.]+"(?: style="text-anchor:(\w+)")?>([^<]+)</g)){
      const long=[...text].reduce((sum,letter)=>sum+(letter>'\u1100'?13:7),0),from=+x-(anchor==='end'?long:anchor==='start'?0:long/2);
      assert.ok(from>=0&&from+long<=400,said+' '+text+' '+from.toFixed(0));
    }
  }
});

test('derivatives that hold an aircraft and those that turn it over point to two sides of one zero',()=>{
  const nodes=[],document={createElement(){const node={dataset:{},append(){}};nodes.push(node);return node;}};
  // A KP-2A with its wing too far ahead: AVL finds it unstable, the estimate does not.
  const rows=[['Cmα',.392,-.399],['Clβ',-.071,0],['Cnβ',.049,.05]],spec=graph(read(winged()).stability,'미계수');
  assert.equal(spec.signs,true);
  drawn(document,{...spec,rows:rows.map(([name,...values])=>({name,values:values.map((value,i)=>({tone:i?'formula':'avl',quiet:i>0,value,text:String(value)}))}))},ko);
  const bars=[...nodes.at(-1).innerHTML.matchAll(/data-side="(\w+)" style="--w:([\d.]+)%;--x:([\d.]+)%"/g)]
    .map(([,side,long,from])=>({side,from:+from,to:+from+ +long}));
  assert.deepEqual(bars.map(bar=>bar.side),rows.flatMap(row=>row.slice(1)).map(value=>value<0?'left':'right'));
  const zeros=bars.map(bar=>bar.side==='left'?bar.to:bar.from);
  assert.ok(Math.max(...zeros)-Math.min(...zeros)<.02&&zeros[0]>0&&zeros[0]<100,String(zeros));
  assert.ok(bars.every(bar=>bar.from>=0&&bar.to<=100.01));
});

test('a server that does not answer is said in the words of the program',async t=>{
  const words=(korean,english)=>english,left=new DOMException('left','AbortError');
  t.mock.method(globalThis,'fetch',async()=>{throw new TypeError('Failed to fetch');});
  await assert.rejects(ask(words,'examine',{}),{message:'Check the server connection'});
  // What the server says itself, and that the page has been left, stay as they are.
  globalThis.fetch.mock.mockImplementation(async()=>new Response(JSON.stringify({detail:'날개 확인'}),{status:422}));
  await assert.rejects(ask(words,'examine',{}),{message:'날개 확인'});
  globalThis.fetch.mock.mockImplementation(async()=>{throw left;});
  await assert.rejects(ask(words,'examine',{}),error=>error===left);
});

test('the inertia of a small drone keeps its places',()=>{
  const made=wingless();made.answer.geometry.inertia=[.0162,.0158,.0301];
  assert.equal(graph(read(made).mass,'관성 모멘트').digits,3);
  assert.equal(graph(read(winged()).mass,'관성 모멘트').digits,0);
});

test('both models are drawn, the chosen one first and in front',()=>{
  for(const [side,first] of [['avl','정밀 해석'],['formula','간이 계산']]){
    const lift=graph(read(winged(),side).lift,'양력 곡선');
    assert.deepEqual(lift.series.map(s=>[s.name===first,s.quiet]),[[true,false],[false,true]]);
    const share=graph(read(winged(),side).stability,'안정 미계수').rows[0].values;
    assert.deepEqual(share.map(v=>v.tone),side==='avl'?['avl','formula']:['formula','avl']);
  }
  assert.equal(graph(read(winged({solved:false})).lift,'양력 곡선').series.length,1);
});

test('the cruise point lies on the drawn curves',()=>{
  const lift=read(winged()).lift,near=(series,x)=>{
    const i=series.x.findIndex(v=>v>=x),[a,b]=[series.x[i-1],series.x[i]];
    return series.y[i-1]+(series.y[i]-series.y[i-1])*(x-a)/(b-a);
  };
  const [on]=graph(lift,'양력 곡선').marks;
  assert.ok(Math.abs(near(graph(lift,'양력 곡선').series[0],on.x)-on.y)<.02);
  // Beyond the largest lift the polar would turn back on itself: it ends there.
  const polar=graph(lift,'항력 극선').series[0];
  assert.ok(polar.x.length<57&&polar.y.at(-1)===1.5&&polar.y.filter(cl=>cl===1.5).length===1);
  assert.equal(polar.index.length,57);
});

test('the time constants are the ones of the curves',()=>{
  const {damping,motion}=read(winged());
  const [roll]=graph(damping,'각속도 감쇠').series,after=roll.x.findIndex(s=>s>=.32);
  assert.ok(Math.abs(roll.y[after]-100*Math.exp(-roll.x[after]/.32))<1e-9&&roll.y[0]===100);
  const [short]=graph(motion,'단주기').series,crossing=short.y.findIndex(y=>y<0);
  // cos(ω√(1−ζ²) t) is zero after a quarter of a turn.
  assert.ok(Math.abs(short.x[crossing]-Math.PI/2/(2.5*.8))<.03);
  const half=value(motion,'나선 반감 시간');
  assert.equal(half.value,'34.7');
  const growing=winged();growing.answer.model.modes.spiral_per_s=.02;
  assert.equal(value(read(growing).motion,'나선 배증 시간').value,'34.7');
});

test('nobody aboard, no row and no bar for people',()=>{
  const manned=read(winged()).mass,empty=read(winged({seats:0})).mass;
  assert.equal(value(manned,'탑승자').value,'400.0');
  assert.equal(value(empty,'탑승자'),undefined);
  assert.equal(graph(empty,'질량 배분').rows.length,graph(manned,'질량 배분').rows.length-1);
});

test('small numbers keep their sign and their places',()=>{
  assert.deepEqual([0,-.00086,.0485,-7.325,250.4,null,Infinity].map(signed),['0','-0.0009','0.049','-7.33','250','–','–']);
});
