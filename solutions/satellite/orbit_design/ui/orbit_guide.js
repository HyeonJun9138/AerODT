// A view on the same design as the numeric editor. Navigation and the chosen metric
// never create a run or write a configuration. Only the studio applies a design.
import {figure,formValues,layoutOf,orbitValues} from './orbit_design_model.js';
import {PATTERNS,editSpacing,missionFigures,perPlaneLimit,planeLimit,spacing,template} from './constellation_layout.js';
import {MISSIONS,METRICS,measurements,needs} from './mission_design.js';
import {MissionPlanner} from './mission_planner.js';
import {dimension,drawing} from './orbit_drawings.js';

const STEPS=['임무','요구사항','배치','조정','수치 입력'];
const round=(n,d=2)=>Number(n.toFixed(d));
const guidance={
  planes:'궤도면마다 위성이 지구를 도는 방향이 달라집니다.',
  count:'한 궤도면에 위성을 더 놓으면 이웃 간격이 좁아집니다.',
  planeGap:'궤도면 간격은 적도를 북쪽으로 지나는 지점 사이의 각도입니다.',
  height:'고도가 높아질수록 지구를 한 바퀴 도는 시간이 길어집니다.',
  tilt:'경사각이 90°에 가까울수록 남극과 북극 가까이 지납니다.',
};
const controls=[
  ['planes','궤도면 수','면',s=>[1,planeLimit(s.count),1]],
  ['count','면당 위성 수','기',s=>[1,perPlaneLimit(s.planes),1]],
  ['planeGap','궤도면 간격','°',s=>s.paired?[.01,180,.01]:[1/s.planes,360/s.planes,'any']],
  ['height','고도','km',()=>[300,2000,1]],
  ['tilt','경사각','°',()=>[0,180,.1]],
];

export class OrbitGuide{
  constructor(studio,advanced){
    this.studio=studio;
    this.h=studio.h.bind(studio);this.svg=studio.s.bind(studio);
    this.step=0;this.mission=null;this.controls={};
    const h=this.h;
    this.planner=new MissionPlanner(this);
    this.tabs=STEPS.map((text,i)=>h('button',{type:'button',dataset:{step:i},onclick:()=>{
      if(i===2&&this.planner.plan&&!this.planner.batch&&!this.planner.job){
        if(this.planner.validate())void this.planner.run();else this.go(1);
      }else this.go(i);
    }},
      i<4?h('span',{class:'od-index',text:String(i+1)}):null,h('span',{text})));
    this.pages=[this.missions(),this.planner.editor,
      h('div',{class:'od-layout-page'},this.quick=this.patterns(),this.planner.board),this.tuning(),advanced];
    this.panel=h('div',{class:'od-guide'},
      h('nav',{class:'od-steps','aria-label':'설계 단계'},...this.tabs),
      this.inline=h('div',{class:'od-inline'}),...this.pages);
    this.glance=this.summary();
  }
  go(i){
    if(i!==2)this.planner.stop();
    if(i===1&&!this.mission){this.chooseMission(MISSIONS.find(m=>m.id==='custom'));return;}
    this.step=i;
    this.studio.previewCandidate(this.planner.comparing&&this.planner.batch?this.planner.selected:null);
    this.panel.closest?.('.adt-float__body')?.scrollTo?.(0,0);
    this.tabs[i].focus?.({preventScroll:true});
  }
  chooseMission(m,saved){
    if(!this.studio.configuration)return;
    this.mission=m;this.planner.setMission(m,saved);
    this.siteKey=needs(this.planner.plan,'target')?'target':needs(this.planner.plan,'station')?'station':null;
    this.go(1);this.studio.showFrame();
  }
  focusSite(key,id){
    this.siteKey=key;
    this.paint();this.place.value=id;this.paintSummary();this.studio.showFrame();
  }
  pickPlace(id){
    const config=this.studio.configuration;
    if(!id||!config)return;
    const kind=config.stations?.some(p=>p.id===id)?'ground':config.targets?.some(p=>p.id===id)?'observe':null;
    if(!kind)return;
    const key=kind==='ground'?'station':'target';
    if(this.step===0||!this.mission)this.chooseMission(MISSIONS.find(m=>m.id===kind));
    if(!needs(this.planner.plan,key))return;
    if(this.step===2)this.go(1);
    if(this.planner.plan[key]===id)this.focusSite(key,id);else this.planner.setSite(key,id);
  }
  missions(){
    const h=this.h;
    this.goCurrent=h('button',{class:'od-current',type:'button',onclick:()=>this.go(this.state()?3:4)},
      h('span',{text:'현재 배치 조정'}),this.current=h('strong'),h('span',{'aria-hidden':'true',text:'→'}));
    this.missionButtons=MISSIONS.map(m=>h('button',{class:'od-option od-mission',type:'button',dataset:{mission:m.id},
      onclick:()=>this.chooseMission(m)},
      drawing(this.svg,m.id),h('span',{class:'od-caption'},h('strong',{text:m.title}),h('span',{text:m.line})),
      h('span',{class:'od-arrow','aria-hidden':'true',text:'›'})));
    return h('section',{class:'od-step'},h('h3',{text:'어떤 임무를 수행하나요?'}),this.planner.library,
      h('div',{class:'od-mission-grid'},...this.missionButtons),
      this.mapHelp=h('p',{class:'od-note',text:'지구 위의 지상국이나 관측 영역을 눌러도 임무를 선택할 수 있습니다.'}),
      this.goCurrent);
  }
  patterns(){
    const h=this.h;
    this.patternButtons=PATTERNS.map(item=>{
      const start=spacing(template(item.id));
      return h('button',{class:'od-option od-pattern',type:'button',dataset:{pattern:item.id},
        onclick:()=>{this.planner.previewPlan=this.planner.active=null;this.write(template(item.id),0);this.go(3);}},
        drawing(this.svg,item.id),h('span',{class:'od-caption'},
          h('strong',{text:item.title}),h('span',{text:item.line}),
          h('b',{text:`${start.planes}면 × ${start.count}기`})));
    });
    return h('section',{class:'od-step'},
      h('h3',{text:'위성을 어떻게 배치할까요?'}),
      this.compareButton=this.planner.button('배치 계산과 비교',()=>this.planner.run(),true),
      h('div',{class:'od-patterns'},...this.patternButtons),
      h('p',{class:'od-note',text:'균등 배치는 위성 수와 간격을, 근접 편대는 두 쌍의 간격을 조정합니다.'}),
      this.keep=h('button',{type:'button',class:'adt-btn adt-btn--s',text:'현재 배치 유지',onclick:()=>this.go(this.state()?3:4)}));
  }
  tuning(){
    const h=this.h;
    this.distance=h('input',{type:'number',class:'adt-input adt-input--s',step:'any',min:1,inputMode:'decimal',
      'aria-label':'같은 궤도의 위성 간 거리 (km)',dataset:{measure:'distance'}});
    this.bindNumber(this.distance,'distance');
    this.help=h('p',{class:'od-note',text:guidance.planeGap});
    const rows=controls.map(([key,label,unit,limits])=>{
      const range=h('input',{type:'range','aria-label':label,dataset:{adjust:key},oninput:()=>this.edit(key,round(Number(range.value),3))});
      const input=h('input',{type:'number',class:'adt-input adt-input--s',step:'any',inputMode:'decimal',
        'aria-label':label,dataset:{measure:key}});
      this.bindNumber(input,key);
      range.onfocus=input.onfocus=()=>this.studio.text(this.help,guidance[key]);
      const row=h('div',{class:'od-adjust'},h('span',{text:label}),range,input,h('small',{text:unit}));
      this.controls[key]={row,range,input,limits};
      return row;
    });
    this.restore=h('button',{type:'button',class:'adt-btn adt-btn--s adt-btn--quiet',text:'실행 배치 복원',onclick:()=>{
      const config=this.studio.configuration;
      if(!config)return;
      const {hours,...walker}=formValues(config);
      this.write(layoutOf(config)==='orbits'?config.constellation:walker,0);
      if(!this.state())this.go(4);
    }});
    this.results=h('button',{type:'button',class:'adt-btn adt-btn--s adt-btn--primary',text:'분석 결과 보기',onclick:()=>this.showResults()});
    return h('section',{class:'od-step'},
      h('div',{class:'od-heading'},h('h3',{text:'궤도와 간격 조정'}),this.tally=h('strong')),
      this.score=h('div',{class:'od-live-score',hidden:true,role:'status'}),
      this.custom=h('div',{class:'od-step'},h('p',{class:'od-note',text:'개별 궤도와 입력 오류는 수치 입력에서 조정하세요.'}),
        h('button',{class:'adt-btn adt-btn--s',type:'button',text:'수치 입력',onclick:()=>this.go(4)})),
      this.editor=h('div',{class:'od-tuning'},
        this.diagram=h('div',{class:'od-dimension'}),
        h('label',{class:'od-distance'},h('span',{text:'위성 간 거리'}),this.angle=h('span'),this.distance,h('small',{text:'km'})),
        this.hint=h('p',{class:'od-note'}),this.applied=h('p',{class:'od-applied',role:'status'}),
        h('div',{class:'od-adjustments'},...rows),
        this.help),
      h('div',{class:'od-actions'},this.restore,this.results),
      this.preview=h('p',{class:'od-note',text:'실행에 반영하려면 상단의 ‘이 설계로 실행 구성’을 누르세요.'}));
  }
  bindNumber(input,key){
    input.onkeydown=event=>{
      if(event.key==='Enter')input.blur();
      if(event.key==='Escape'){event.stopPropagation();input.value=input.dataset.actual;input.blur();}
    };
    input.onchange=()=>{
      const value=Number(input.value);
      if(input.value!==''&&Number.isFinite(value)&&input.value!==input.dataset.actual&&!(key==='distance'&&value<=0)){
        this.edit(key,value);
      }
      input.value=input.dataset.actual;
    };
  }
  state(){return spacing(this.studio.design?.constellation);}
  edit(key,value){
    const shell=this.studio.design?.constellation;
    if(!shell)return;
    this.write(editSpacing(shell,key,value));
    const actual=this.state()?.distance;
    if(key==='distance'&&actual!=null&&Math.abs(value-actual)>.05){
      this.applied.textContent=`요청 ${figure(value,1)} km → 적용 ${figure(actual,1)} km`;
    }
  }
  write(shell,delay){
    const st=this.studio;
    if(!st.configuration||!shell)return;
    st.layout=layoutOf({constellation:shell});
    if(st.layout==='orbits')st.buildOrbits(orbitValues({constellation:shell}));
    else for(const [key,value] of Object.entries(shell)){
      if(st.inputs[key]&&key!=='hours')st.inputs[key].value=String(value);
    }
    this.applied.textContent='';
    if(delay===0)st.text(this.help,shell.planes===1?guidance.count:guidance.planeGap);
    st.changed(delay);
  }
  showResults(){
    this.studio.panels.set('results',true);
    this.studio.resultsPanel.head.querySelector('button')?.focus?.({preventScroll:true});
  }
  summary(){
    const h=this.h;
    this.place=h('select',{class:'adt-input adt-input--s','aria-label':'분석 지점',onchange:()=>this.planner.setSite(this.siteKey,this.place.value)});
    this.metrics=h('div',{class:'od-metrics'});
    this.status=h('span',{class:'od-note',role:'status'});
    return h('aside',{class:'od-glance od-panel','aria-label':'임무 분석 요약'},
      h('div',{class:'od-glance-head'},this.focus=h('strong'),this.place,this.duration=h('span'),
        h('button',{class:'adt-btn adt-btn--quiet adt-btn--s',type:'button',text:'상세 분석',onclick:()=>this.showResults()})),
      this.metrics,this.status);
  }
  paintSummary(){
    const st=this.studio,id=this.siteKey==='target'?'observe':this.siteKey==='station'?'ground':
      ['links','reach'].some(key=>Object.hasOwn(this.planner.plan?.criteria??{},key))?'relay':null;
    const places=id==='ground'?st.configuration?.stations:id==='observe'?st.configuration?.targets:null;
    if(this.list!==places){
      this.list=places;
      const last=this.place.value;
      this.place.replaceChildren(...(places??[]).map(p=>this.h('option',{value:p.id,text:p.name??p.id})));
      this.place.value=places?.find(p=>p.id===last)?.id??places?.[0]?.id??'';
    }
    this.place.hidden=!places?.length;
    if(places?.length)this.place.value=this.planner.plan[this.siteKey];
    this.place.disabled=this.planner.comparing;
    st.text(this.focus,st.preview?.title??(this.step===1||this.step===2?'현재 배치':this.mission?.title??'궤도 요약'));
    const hours=st.preview?.body.hours??st.design?.hours;
    st.text(this.duration,hours?`${hours}시간 분석`:'');
    const current=st.result&&!st.error&&st.design?.valid&&st.wanted()===st.analysed;
    this.planner.paintScore(current);
    const result=st.preview?.result??(current?st.result:null);
    const p=st.preview?this.planner.plan:this.planner.active;
    let items=missionFigures(id,result,this.place.value);
    if(result&&p&&p.hours===hours){
      const values=measurements(p,result);
      items=Object.keys(p.criteria).slice(0,3).map(key=>[METRICS[key].short,values[key],METRICS[key].unit]);
      if(items.length<3)items.push(['위성 수',st.preview?.total??st.design.total,'기']);
      if(items.length<3)items.push(['주기',result.orbit?.period_min,'분']);
    }
    this.metrics.hidden=!items.length;
    this.status.hidden=!!items.length;
    if(!items.length){
      st.text(this.status,current?'실행 구성에 분석할 지점이 없습니다.':st.live.error.textContent||st.live.run.textContent);
      return;
    }
    this.metrics.replaceChildren(...items.map(([label,value,unit])=>this.h('div',{},
      this.h('span',{text:label}),this.h('strong',{text:figure(value,['개','회','기'].includes(unit)?0:1)}),
      this.h('small',{text:Number.isFinite(value)?unit:''}))));
  }
  paint(){
    const st=this.studio,s=this.state(),ready=!!st.configuration;
    this.pages.forEach((page,i)=>{
      page.hidden=i!==this.step;
      this.tabs[i].setAttribute('aria-pressed',String(i===this.step));
    });
    this.quick.hidden=!this.planner.board.hidden;
    this.compareButton.hidden=!this.planner.plan;
    this.compareButton.disabled=!this.planner.validate();
    this.inline.hidden=this.step!==3;
    this.preview.hidden=st.notice?.level==='ok'||!st.design?.valid;
    for(const button of [...this.missionButtons,...this.patternButtons,this.goCurrent,this.keep,this.restore,this.results,this.planner.load,this.tabs[1]]){
      button.disabled=!ready;button.title=ready?'':'실행 구성 수신 후 적용 가능';
    }
    this.missionButtons.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mission===this.mission?.id)));
    const tally=s?`${s.planes}면 × ${s.count}기`:st.live.total.textContent;
    st.text(this.current,tally);st.text(this.tally,tally);
    this.custom.hidden=!!s;this.editor.hidden=!s;
    if(s&&this.step===3)this.paintMeasures(s);
    this.paintSummary();
  }
  paintMeasures(s){
    const st=this.studio;
    const sync=(input,n)=>{
      const value=n===null?'':String(round(n,3));
      if(input.dataset.actual!==value){input.value=value;input.dataset.actual=value;}
    };
    if(this.lastShell!==st.design.constellation){
      this.lastShell=st.design.constellation;this.applied.textContent='';
      this.diagram.replaceChildren(dimension(this.svg,s,`${figure(s.distance,1)} km`,this.lastShell));
    }
    sync(this.distance,s.distance);
    st.text(this.angle,s.angle==null?'':`${round(s.angle,3)}°`);
    st.text(this.hint,s.paired?'각 쌍의 두 위성 사이 직선거리입니다. 두 쌍을 함께 조정합니다.':
      s.count===1?'같은 궤도에 이웃이 없습니다. 거리를 입력하면 위성이 추가됩니다.':
        '같은 궤도의 이웃까지 직선거리입니다. 균등 배치가 가능한 가장 가까운 값으로 위성 수가 바뀝니다.');
    for(const [key,{row,range,input,limits}] of Object.entries(this.controls)){
      row.hidden=(s.paired&&(key==='planes'||key==='count'))||s[key]===null;
      if(row.hidden)continue;
      const [min,max,step]=limits(s);
      range.min=String(min);range.max=String(max);range.step=String(step);
      input.min=String(round(min,3));input.max=String(round(max,3));
      input.title=`${input.min} ~ ${input.max}`;
      range.value=String(s[key]);sync(input,s[key]);
    }
  }
}
