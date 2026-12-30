// What the step 비행 모델 shows of an examined design: seven sections, each with its rows and its graphs.
// Pure: an answer of `examine` or `model` in, numbers and words out. Nothing of the aircraft is calculated here; the curves
// of a mode or of a damped rate draw the damping, frequency or time constant that the server has found.
import {num,smart} from '../../aircraft_analysis/ui/instruments.js';

const at=(rows,key)=>rows?.find(row=>row.key===key);
const range=(count,last)=>Array.from({length:count+1},(_,i)=>last*i/count);

// The two models, and which of them is looked at. What AVL does not find (friction, the largest lift) stays with the estimate.
const FROM_ESTIMATE=new Set(['CD0','CLmax','stall_mps']);

export function sections(answer,design,side,t){
  const {model,geometry:g}=answer,d=design;
  const estimate=t('간이 계산','Quick estimate');
  const lattice=side==='avl'&&model.source==='avl';
  const chosen=lattice?'avl':'formula',other=lattice?'formula':'avl';
  const both=model.source==='avl';
  const pick=(block,key)=>{
    const row=at(model[block],key);
    return row?row[lattice&&row.avl!=null?'avl':'formula']:null;
  };
  const from=key=>lattice&&!FROM_ESTIMATE.has(key)?'avl':'formula';
  const named={avl:t('정밀 해석','Lattice'),formula:estimate};
  const term=(name,key,unit='',digits=null,factor=1,block='derivatives')=>{
    const value=pick(block,key);
    return {name,value:digits==null?signed(value*factor):num(value*factor,digits),unit,source:from(key)};
  };
  const figure=(name,key,unit,digits,factor=1)=>term(name,key,unit,digits,factor,'figures');
  const fixed=(name,value,unit='')=>({name,value,unit,source:'given'});
  const guess=(name,value,unit='')=>({name,value,unit,source:'formula'});
  // A value the examination warns of: its row says so, and with it the section.
  const watched=(warning,row)=>answer.warnings.includes(warning)?{...row,caution:warning}:row;
  // The chosen model bold, the other beside it.
  const pair=(read,options={})=>[chosen,other].filter(key=>read(key)).map(key=>
    ({name:named[key],tone:key,quiet:key!==chosen,...read(key),...options}));
  const speeds=model.level.speed_mps;
  const cruise=d.cruise_mps;
  const bars=(title,rows,unit,digits)=>({kind:'bars',title,unit,digits,rows});
  const compared=(title,rows,unit,digits)=>bars(title,rows.map(([name,read])=>({name,values:(both?[chosen,other]:[chosen])
    .map(key=>({tone:key,quiet:key!==chosen,value:read(key),text:digits==null?signed(read(key)):undefined}))})),unit,digits);
  const slopes=(title,rows)=>({...compared(title,rows),signs:true});

  const [battery,people,motors,structure]=answer.mass_budget;
  const shares=[[t('배터리','Battery'),battery],[t('구조','Structure'),structure],...(d.seats?[[t('탑승자','People'),people]]:[]),
    [t('모터','Motors'),motors],[t('남은 질량','Remaining'),answer.headroom_kg]];
  const mass={key:'mass',icon:'cube',name:t('질량','Mass'),figure:num(d.mtow_kg,d.mtow_kg<100?1:0)+' kg',
    rows:[fixed(t('최대 이륙 중량','Maximum takeoff mass'),num(d.mtow_kg,1),'kg'),
      ...shares.map(([name,value],i)=>watched(i===shares.length-1?'loading':'',guess(name,smart(value),'kg'))),
      fixed(t('무게중심 위치','CG station'),num(d.cg_pct,1),t('% 동체','% body')),
      ...['Ixx','Iyy','Izz'].map((name,i)=>guess(t('관성 모멘트 ','Inertia ')+name,smart(g.inertia[i]),'kg·m²'))],
    graphs:[{...bars(t('질량 배분','Mass breakdown'),shares.map(([name,value])=>
        ({name,values:[{tone:'plain',value,note:num(100*value/d.mtow_kg,0)+' %'}]})),'kg',d.mtow_kg<100?1:0),wide:true},
      {kind:'plan',title:t('무게중심','Centre of gravity'),design:d,geometry:g},
      bars(t('관성 모멘트','Moments of inertia'),[[t('롤','Roll'),'roll'],[t('피치','Pitch'),'pitch'],[t('요','Yaw'),'yaw']]
        .map(([name,tone],i)=>({name,values:[{tone,value:g.inertia[i]}]})),'kg·m²',Math.min(...g.inertia)<.1?3:g.inertia[0]<10?2:0)]};

  const powerGraph={kind:'lines',title:t('비행 속도별 필요 출력','Power required over speed'),wide:true,
    x:{label:t('비행 속도 (m/s)','Airspeed (m/s)'),name:t('속도','Speed'),unit:'m/s',digits:1},
    y:{label:t('전기 출력 (kW)','Electric power (kW)'),unit:'kW',digits:cruise<30?2:0,zero:true},
    series:pair(key=>model.level[key]&&{x:speeds,y:model.level[key].power_kw}),
    marks:[{x:cruise,y:pick('figures','cruise_kw'),name:t('순항','Cruise')}]};
  const lag=answer.gains.lag_s,lagTimes=range(60,6*lag);
  const lifters=g.lift_count,available=g.motors.length*d.motor_kw;
  const kw=available<100?2:0;
  const drive={key:'drive',icon:'rotor',name:t('추진','Propulsion'),figure:t('호버 ','Hover ')+num(answer.hover_kw,kw)+' kW',
    rows:[fixed(t('모터 수','Motors'),num(g.motors.length,0),t('개','')),fixed(t('모터당 최대 출력','Peak power per motor'),smart(d.motor_kw),'kW'),
      fixed(t('총 출력','Peak power, all motors'),num(available,kw),'kW'),
      guess(t('모터당 최대 추력','Peak thrust per motor'),num(model.drive_thrust_n,model.drive_thrust_n<100?1:0),'N'),
      guess(t('모터 시정수','Motor time constant'),num(lag,3),'s'),
      watched('hover',guess(t('추력 중량비','Thrust to weight'),num(answer.thrust_weight,2))),
      guess(t('모터 한 기 고장 추력 중량비','Thrust to weight, one motor out'),num(answer.oei_ratio,2)),
      guess(t('회전면 하중','Disk loading'),num(answer.disk_loading,0),'N/m²'),
      guess(t('호버 출력','Hover power'),num(answer.hover_kw,kw),'kW'),
      guess(t('호버 시간','Hover endurance'),num(answer.hover_min,1),t('분','min')),
      watched('power',figure(t('순항 출력','Cruise power'),'cruise_kw','kW',kw)),
      figure(t('항속 거리','Range'),'range_km','km',1)],
    graphs:[powerGraph,
      bars(t('출력 비교','Power compared'),[[t('순항','Cruise'),pick('figures','cruise_kw')],[t('호버','Hover'),answer.hover_kw],
        [t('총 출력','All motors'),available]].map(([name,value])=>({name,values:[{tone:'plain',value}]})),'kW',kw),
      {kind:'lines',title:t('모터 추력 응답','Motor thrust response'),x:{label:t('시간 (s)','Time (s)'),name:t('시간','Time'),unit:'s',digits:2},
        y:{label:t('추력 (%)','Thrust (%)'),unit:'%',digits:0,zero:true},
        series:[{name:t('추력','Thrust'),tone:'plain',x:lagTimes,y:lagTimes.map(s=>100*(1-Math.exp(-s/lag)))}],
        marks:[{x:lag,y:100*(1-Math.exp(-1)),name:t('시정수','Time constant')}]}]};

  if(!g.wing){
    const drag=model.level.formula.drag_n;
    return cautioned([mass,{key:'drag',icon:'plane',name:t('항력','Drag'),figure:num(answer.drag_area_m2,answer.drag_area_m2<1?3:2)+' m²',
      rows:[guess(t('항력 면적','Drag area'),num(answer.drag_area_m2,answer.drag_area_m2<1?4:2),'m²'),
        guess(t('순항 항력','Drag at cruise'),num(.5*answer.rho*cruise*cruise*answer.drag_area_m2,drag.at(-1)<100?1:0),'N'),
        fixed(t('순항 속도','Cruise speed'),num(cruise,1),'m/s'),
        guess(t('공기 밀도','Air density'),num(answer.rho,3),'kg/m³')],
      graphs:[{kind:'lines',title:t('비행 속도별 항력','Drag over speed'),wide:true,tall:true,
        x:powerGraph.x,y:{label:t('항력 (N)','Drag (N)'),unit:'N',digits:drag.at(-1)<100?1:0,zero:true},
        series:pair(key=>model.level[key]&&{x:speeds,y:model.level[key].drag_n}),
        marks:[{x:cruise,y:.5*answer.rho*cruise*cruise*answer.drag_area_m2,name:t('순항','Cruise')}]}]},drive]);
  }

  const curves=model.curves;
  const alpha={label:t('받음각 α (°)','Angle of attack α (°)'),name:'α',unit:'°',digits:0};
  const trim={alpha:pick('figures','trim_alpha_deg'),cl:pick('figures','cruise_cl')};
  const glide=curve=>curve.cl.map((cl,i)=>cl/curve.cd[i]);
  // Only up to the largest lift: beyond it the model holds the lift and the curve would turn back on itself.
  const flying=curve=>{
    const best=Math.max(...curve.cl),last=curve.cl.findIndex(cl=>cl>=best-1e-9);
    return list=>list.slice(0,last<0?undefined:last+1);
  };
  const by=alphaCurve=>({index:alphaCurve.alpha_deg,indexName:'α',indexUnit:'°'});
  const aero={key:'lift',icon:'plane',name:t('양력과 항력','Lift and drag'),figure:'L/D '+num(pick('figures','glide'),1),
    rows:[term(t('양력 기울기 CLα','Lift slope CLα'),'CLa','1/rad',2),term(t('받음각 0° 양력 계수 CL0','Lift at zero angle CL0'),'CL0','',3),
      term(t('최대 양력 계수 CLmax','Largest lift CLmax'),'CLmax','',2),term(t('기본 항력 계수 CD0','Zero lift drag CD0'),'CD0','',4),
      term(t('유도 항력 계수 k','Induced drag factor k'),'k','',4),watched('wing',fixed(t('가로세로비','Aspect ratio'),num(d.span_m/g.chord_m,2))),
      figure(t('순항 양력 계수','Lift at cruise'),'cruise_cl','',3),figure(t('순항 받음각','Angle of attack at cruise'),'trim_alpha_deg','°',1),
      figure(t('순항 양항비','Lift to drag at cruise'),'glide','',1),figure(t('최대 양항비','Best lift to drag'),'best_glide','',1),
      watched('stall',figure(t('실속 속도','Stall speed'),'stall_mps','m/s',1))],
    graphs:[{kind:'lines',title:t('양력 곡선','Lift curve'),wide:true,link:'alpha',x:alpha,y:{label:'CL',digits:3},
        series:pair(key=>curves[key]&&{x:curves[key].alpha_deg,y:curves[key].cl}),
        marks:[{x:trim.alpha,y:trim.cl,name:t('순항','Cruise')}]},
      {kind:'lines',title:t('항력 극선','Drag polar'),link:'alpha',x:{label:'CD',name:'CD',digits:4,zero:true},y:{label:'CL',name:'CL',digits:3},
        series:pair(key=>curves[key]&&{x:flying(curves[key])(curves[key].cd),y:flying(curves[key])(curves[key].cl),...by(curves[key])}),
        marks:[{x:trim.cl/pick('figures','glide'),y:trim.cl,name:t('순항','Cruise')}]},
      {kind:'lines',title:t('양항비','Lift to drag'),link:'alpha',x:{label:'CL',name:'CL',digits:3},y:{label:'L/D',name:'L/D',digits:1},
        series:pair(key=>curves[key]&&{x:flying(curves[key])(curves[key].cl),y:flying(curves[key])(glide(curves[key])),...by(curves[key])}),
        marks:[{x:trim.cl,y:pick('figures','glide'),name:t('순항','Cruise')}]}]};
  const ratio=(rows,wide)=>({kind:'ratio',title:t('간이 계산 대비 정밀 해석','Lattice against the quick estimate'),wide,
    rows:rows.map(([name,key])=>{
      const row=at(model.derivatives,key);
      return {name,value:row.avl/row.formula};
    }).filter(row=>Number.isFinite(row.value))});
  const margin=pick('derivatives','margin');
  const neutral=key=>({tone:key,quiet:key!==chosen,name:named[key],margin:at(model.derivatives,'margin')[key==='avl'?'avl':'formula']});
  const stability={key:'stability',icon:'compare',name:t('안정성','Stability'),
    figure:t('정적 여유 ','Margin ')+num(100*margin,1)+' %',
    rows:[watched('trim',term(t('정적 여유','Static margin'),'margin',t('% 시위','% chord'),1,100)),term(t('피칭 안정 Cmα','Pitch stiffness Cmα'),'Cma','1/rad'),
      term(t('받음각 0° 모멘트 Cm0','Moment at zero angle Cm0'),'Cm0',''),term(t('상반각 효과 Clβ','Dihedral effect Clβ'),'Clb','1/rad'),
      term(t('방향 안정 Cnβ','Yaw stiffness Cnβ'),'Cnb','1/rad'),term(t('옆힘 CYβ','Side force CYβ'),'CYb','1/rad'),
      fixed(t('평균 시위','Mean chord'),num(g.chord_m,3),'m')],
    graphs:[{kind:'lines',title:t('피치 모멘트 곡선','Pitching moment curve'),wide:true,link:'alpha',x:alpha,y:{label:'Cm',digits:4},
        series:pair(key=>curves[key]&&{x:curves[key].alpha_deg,y:curves[key].cm})},
      {kind:'chord',title:t('무게중심과 중립점','CG and neutral point'),geometry:g,points:both?[neutral(other),neutral(chosen)]:[neutral(chosen)]},
      slopes(t('안정 미계수','Stability derivatives'),[['Cmα','Cma'],['Clβ','Clb'],['Cnβ','Cnb'],['CYβ','CYb']]
        .map(([name,key])=>[name,k=>at(model.derivatives,key)[k]]),'')]};

  const axes=[['roll',t('롤','Roll')],['pitch',t('피치','Pitch')],['yaw',t('요','Yaw')]];
  const slowest=Math.max(...axes.flatMap(([key])=>[chosen,...(both?[other]:[])].map(k=>at(model.figures,key+'_s')[k])));
  const decay=range(80,3*slowest);
  const damping={key:'damping',icon:'rotate_left',name:t('감쇠','Damping'),figure:t('롤 ','Roll ')+num(pick('figures','roll_s'),2)+' s',
    rows:[term(t('롤 감쇠 Clp','Roll damping Clp'),'Clp','1/rad'),term(t('피치 감쇠 Cmq','Pitch damping Cmq'),'Cmq','1/rad'),
      term(t('요 감쇠 Cnr','Yaw damping Cnr'),'Cnr','1/rad'),term(t('요에 의한 롤 Clr','Roll by yaw rate Clr'),'Clr','1/rad'),
      term(t('롤에 의한 요 Cnp','Yaw by roll rate Cnp'),'Cnp','1/rad'),
      ...axes.map(([key,name])=>figure(name+t(' 감쇠 시간',' damping time'),key+'_s','s',2))],
    graphs:[{kind:'lines',title:t('각속도 감쇠','Decay of a turning rate'),wide:true,
        x:{label:t('시간 (s)','Time (s)'),name:t('시간','Time'),unit:'s',digits:2},y:{label:t('각속도 (%)','Rate (%)'),unit:'%',digits:0,zero:true},
        series:axes.map(([key,name])=>({name,tone:key,x:decay,y:decay.map(s=>100*Math.exp(-s/pick('figures',key+'_s')))}))},
      {...compared(t('감쇠 시간','Damping time'),axes.map(([key,name])=>[name,k=>at(model.figures,key+'_s')[k]]),'s',2),wide:!both},
      ...(both?[ratio([['Clp','Clp'],['Cmq','Cmq'],['Cnr','Cnr']])]:[])]};

  const share=speeds.map(v=>(v/cruise)**2);
  const moment=(key,k=chosen)=>at(model.surfaces,key)[k];
  const most=Math.max(...axes.map(([key])=>moment(key)));
  const acceleration=(key,k)=>moment(key,k)/g.inertia[axes.findIndex(([name])=>name===key)]*180/Math.PI;
  const surfaces={key:'surfaces',icon:'sliders',name:t('조종면','Control surfaces'),
    figure:t('롤 ','Roll ')+num(moment('roll'),most<100?1:0)+' N·m',
    rows:[...axes.map(([key,name])=>term(t('최대 '+name+' 모멘트','Largest '+name.toLowerCase()+' moment'),key,'N·m',most<100?1:0,1,'surfaces')),
      ...axes.map(([key,name])=>({name:t('최대 '+name+' 각가속도','Largest '+name.toLowerCase()+' acceleration'),
        value:num(acceleration(key,chosen),0),unit:'°/s²',source:from(key)})),
      fixed(t('순항 속도','Cruise speed'),num(cruise,1),'m/s'),
      ...(model.trim_elevator_deg==null?[]:[{name:t('순항 승강타','Elevator at cruise'),value:signed(model.trim_elevator_deg),unit:'°',source:'avl'}]),
      fixed(t('수평미익 면적비','Tailplane to wing area'),num(100*d.tail_ratio,1),'%'),
      fixed(t('수직미익 면적비','Fin to wing area'),num(100*d.fin_ratio,1),'%')],
    graphs:[{kind:'lines',title:t('비행 속도별 최대 모멘트','Largest moment over speed'),wide:true,x:powerGraph.x,
        y:{label:t('모멘트 (N·m)','Moment (N·m)'),unit:'N·m',digits:most<100?1:0,zero:true},
        series:axes.map(([key,name])=>({name,tone:key,x:speeds,y:share.map(s=>s*moment(key))})),guides:[{x:cruise,name:t('순항','Cruise')}]},
      compared(t('순항 최대 모멘트','Largest moment at cruise'),axes.map(([key,name])=>[name,k=>moment(key,k)]),'N·m',most<100?1:0),
      compared(t('순항 최대 각가속도','Largest acceleration at cruise'),axes.map(([key,name])=>[name,k=>acceleration(key,k)]),'°/s²',0)]};

  const list=[mass,aero,stability,damping,surfaces,drive];
  if(model.modes)list.push(motion(model.modes,t));
  return cautioned(list);
}

const cautioned=list=>list.map(section=>({...section,caution:section.rows.find(row=>row.caution)?.caution}));

// The modes AVL finds for the aircraft at its cruise speed, as they die away from one.
function motion(modes,t){
  const seconds={label:t('시간 (s)','Time (s)'),name:t('시간','Time'),unit:'s'};
  const start={label:t('초기값 대비 (%)','Of the start (%)'),unit:'%',digits:0};
  const by=value=>({name:t('정밀 해석','Lattice'),tone:'avl',...value});
  const oscillation=(title,mode,cycles)=>{
    if(!mode)return null;
    const {damping:z,frequency_radps:w}=mode,turning=w*Math.sqrt(Math.max(0,1-z*z));
    const last=z>=1?6/w:Math.min(cycles*2*Math.PI/turning,z>0?5/(z*w):Infinity);
    const x=range(240,last);
    return {kind:'lines',title,x:{...seconds,digits:last<20?2:0},y:start,
      series:[by({x,y:x.map(s=>100*Math.exp(-z*w*s)*Math.cos(turning*s))})]};
  };
  const slow=modes.spiral_per_s,falls=slow<0;
  const both=[['short_period',t('단주기','Short period')],['phugoid',t('장주기','Phugoid')],['dutch_roll',t('더치롤','Dutch roll')]];
  const rows=both.filter(([key])=>modes[key]).flatMap(([key,name])=>[
    {name:name+t(' 감쇠비',' damping ratio'),value:num(modes[key].damping,modes[key].damping<.1?3:2),unit:'',source:'avl'},
    {name:name+t(' 고유 진동수',' natural frequency'),value:num(modes[key].frequency_radps,modes[key].frequency_radps<1?3:2),unit:'rad/s',source:'avl'}]);
  if(modes.roll_s!=null)rows.push({name:t('롤 수렴 시정수','Roll time constant'),value:num(modes.roll_s,2),unit:'s',source:'avl'});
  if(slow)rows.push({name:falls?t('나선 반감 시간','Spiral, time to half'):t('나선 배증 시간','Spiral, time to double'),
    value:num(Math.LN2/Math.abs(slow),1),unit:'s',source:'avl'});
  const spiral=slow?range(120,falls?3/-slow:Math.LN2/slow*1.5):[];
  const graphs=[oscillation(t('단주기 응답','Short period'),modes.short_period,2),oscillation(t('장주기 응답','Phugoid'),modes.phugoid,3),
    oscillation(t('더치롤 응답','Dutch roll'),modes.dutch_roll,3.5),
    slow?{kind:'lines',title:t('나선 응답','Spiral'),x:{...seconds,digits:0},y:{...start,zero:true},
      series:[by({x:spiral,y:spiral.map(s=>100*Math.exp(slow*s))})]}:null].filter(Boolean);
  const main=modes.short_period??modes.dutch_roll;
  return {key:'motion',icon:'orbit',name:t('운동 특성','Motion'),
    figure:main?t('단주기 ζ ','Short period ζ ')+num(main.damping,2):'',rows,graphs};
}

// Small numbers with enough places, the sign kept.
export function signed(value){
  if(value==null||!Number.isFinite(value))return '–';
  const size=Math.abs(value);
  if(!size)return '0';
  return num(value,size<.01?4:size<1?3:size<100?2:0);
}
