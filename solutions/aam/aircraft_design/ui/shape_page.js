// Step 1 of 기체 설계: the drawn aircraft on the stage, in 3D or with its measures from above and from the side, what is
// changed of it in the panel, its four results in the strip. 형상 최적화 searches from here and shows what it found in the
// same panel, beside what is drawn now.
import {endpoint,layoutNames,num,smart,warnings} from '../../aircraft_analysis/ui/instruments.js';
import {canApply} from '../../aircraft_analysis/ui/design_comparison.js';
import {button,line,openMenu,closeMenu,picker,reading,segmented,slider,tiles} from '../../../../platform/web/design_system/parts.js';
import {iconNode} from '../../../../platform/web/shell/icons.js';
import {StepPage} from './step_page.js';
import {fill,terms} from './design_steps.js';

const FINISHES=[['#e8f1f5','#12659f'],['#e4e2dc','#e66828'],['#263d51','#46d3d7'],['#b4c4b5','#254b3c'],['#eee8e0','#a72b43'],['#282c32','#cfb376']];
const RATIOS=['wing_height','tail_ratio','fin_ratio'];
const WING=['span_m','area_m2','wing_pct','wing_height','sweep_deg','incidence_deg','dihedral_deg','tail_ratio','fin_ratio'];
export const GOALS=t=>[['range',t('항속 거리','Range')],['hover',t('체공 시간','Endurance')],['reserve',t('추력 여유','Thrust margin')]];
// Which of the four results a warning is about, and the word it carries there.
export const FAULTS=t=>({loading:['mass',t('초과','Over')],hover:['thrust',t('부족','Low')],stall:['speed',t('실속 근접','Near stall')],power:['speed',t('출력 부족','Low power')]});

// The slider's reach for a value: around it where the limits span two orders of size, the limits themselves otherwise.
export function reach(key,value,limits,step){
  const [low,high]=limits;
  if(key==='seats'||high/Math.max(low,.01)<=100||RATIOS.includes(key)||/_deg$|_pct$/.test(key))return {low,high,step};
  const fine=value>=100?1:value>=15?.1:value>=2?.01:.001;
  return {low:Math.max(low,Math.round(value*.54/fine)*fine),high:Math.min(high,Math.round(value*1.62/fine)*fine),step:fine};
}

export class ShapePage extends StepPage{
  constructor(host,desk){
    super(host,desk);
    this.part='body';this.view='3d';this.fields=new Map();this.reaches={};
    const {document,t}=desk;
    this.copy=button(document,{label:t('복제해서 설계','Copy and design'),icon:'copy',kind:'soft',press:()=>void desk.duplicate()});
    this.auto=button(document,{label:t('형상 최적화','Optimise shape'),icon:'bolt2',kind:'soft',press:()=>this.goals()});
    this.auto.setAttribute('aria-haspopup','menu');
    this.back=button(document,{label:t('돌아가기','Back'),press:()=>void desk.dismiss()});
    this.use=button(document,{label:t('설계에 반영','Use this design'),kind:'main',press:()=>void desk.accept()});
    this.stop=button(document,{label:t('중지','Stop'),press:()=>desk.halt()});
    this.results={mass:reading(document,t('최대 이륙 중량','MTOW'),'kg'),thrust:reading(document,t('추력 대 중량','Thrust to weight')),
      hover:reading(document,t('호버 시간','Hover time'),t('분','min')),speed:reading(document,t('순항 속도','Cruise speed'),'m/s')};
    for(const part of Object.values(this.results)){part.fault=this.el('em',{class:'fd-fault'});part.root.firstChild.append(part.fault);}
  }
  get title(){return this.desk.review?this.t('최적화 결과','Optimised shape'):this.desk.searching?this.t('형상 최적화','Shape optimisation'):this.t('형상','Shape');}
  get tabs(){
    const {t}=this;
    if(this.desk.review||this.desk.searching||!this.desk.stats)return null;
    return [{id:'body',label:t('동체','Body')},...(this.desk.stats.geometry.wing?[{id:'wing',label:t('날개','Wing')}]:[]),
      {id:'power',label:t('로터','Rotors')},...(this.desk.fixed?[]:[{id:'paint',label:t('외형','Finish')}])];
  }
  get tab(){return this.part;}
  turn(part){this.part=part;this.structure=null;this.paint();}
  get tools(){return this.desk.review||this.desk.searching?[]:[this.desk.fixed?this.copy:this.auto];}
  get foot(){return this.desk.searching?[this.stop]:this.desk.review?[this.back,canApply(this.desk.review)&&this.differs()?this.use:null]:[];}
  get strip(){return Object.values(this.results).map(part=>part.root);}
  get choice(){
    const {t}=this;
    return {label:t('보기','View'),value:this.view,items:[{id:'3d',label:'3D'},{id:'plan',label:t('평면','Top')},{id:'side',label:t('측면','Side')}],
      onChange:view=>{this.view=view;this.desk.look(view);}};
  }
  show(){this.visible=true;this.paint();}
  differs(){
    const {review,design}=this.desk;
    return !!review&&Object.keys(design).some(key=>key!=='name'&&design[key]!==review.data.design?.[key]);
  }

  // ---- 형상 최적화
  goals(){
    const {t,desk}=this,wing=!!desk.stats?.geometry.wing;
    openMenu(this.auto,[{title:t('목표','Goal')},...GOALS(t).map(([id,label])=>({label,press:()=>void desk.search('suggest',id)})),
      ...(wing&&desk.book.desain?['rule',{label:t('양항비','Lift to drag'),press:()=>void desk.search('optimize')}]:[])],{label:t('형상 최적화','Optimise shape'),align:'end'});
  }

  // ---- the panel
  paint(){
    if(this.visible&&this.desk.stats)this.draw();
    super.paint();
  }
  // Built anew only when other rows are needed; otherwise the values go into the rows that stand.
  draw(){
    const {desk}=this,{design:d,stats,review,searching}=desk;
    this.paintResults();
    if(searching){this.drawSearch(searching);return;}
    if(review){this.drawReview();return;}
    if(this.part==='wing'&&!stats.geometry.wing)this.part='body';
    if(this.part==='paint'&&desk.fixed)this.part='body';
    const shape=[desk.fixed,this.part,desk.stand,d.airframe,!!stats.geometry.wing,d.seats>0,d.shell??'',d.seats,d.blade_set??'',d.body_style??'',this.wide(d),desk.options.temp,desk.options.elevation].join('/');
    if(this.structure!==shape){
      this.structure=shape;this.fields.clear();this.facts=[];
      this.alerts=this.el('div',{class:'fd-alerts'});
      fill(this.body,[this.alerts,...this['tab_'+this.part]()]);
    }
    for(const [key,row] of this.fields)if(!row.root.contains(desk.document.activeElement)||!desk.editing)row.write(d[key]??desk.options[key]);
    for(const put of this.facts)put(desk.stats,d);
    this.paintAlerts();
  }
  // A value typed beyond the reach of its slider: the slider is laid around it.
  wide(d){
    return Object.entries(this.reaches).filter(([key,{low,high}])=>d[key]!==undefined&&(d[key]<low-1e-9||d[key]>high+1e-9)).map(([key])=>key+d[key]).join(',');
  }
  // Another aircraft: its own reaches.
  renew(){this.reaches={};this.structure=null;}
  paintAlerts(){
    const {desk,t}=this,said=warnings(t),faults=FAULTS(t);
    const rows=desk.stats.warnings.filter(key=>said[key]);
    fill(this.alerts,rows.map(key=>{
      const node=this.el('p',{class:'fd-alert'});node.append(iconNode(desk.document,'info',{size:16,className:'adt-icon'}),this.el('span',{text:said[key]}));
      node.dataset.key=key;return node;
    }));
    this.alerts.hidden=!rows.length;
  }
  paintResults(){
    const {desk,t}=this,d=desk.shown?.design??desk.design,r=desk.shown?.stats??desk.stats,faults=FAULTS(t),said={};
    for(const key of r.warnings)if(faults[key])said[faults[key][0]]??=faults[key][1];
    const write={mass:smart(d.mtow_kg,d.mtow_kg<100?1:0),thrust:num(r.thrust_weight,2),hover:num(r.hover_min,1),speed:num(d.cruise_mps,1)};
    for(const [key,part] of Object.entries(this.results)){
      part.set(write[key]);part.fault.textContent=said[key]??'';part.root.toggleAttribute('data-fault',!!said[key]);
    }
  }

  section(title,...rows){
    const node=this.el('section',{});
    if(title)node.append(this.el('h3',{text:title}));
    node.append(...rows.filter(Boolean));return node;
  }
  row(key,name=null){
    const {desk,t}=this,[label,unit,step,min,max]=terms(t)[key],own=Object.hasOwn(desk.design,key),value=desk.design[key]??desk.options[key];
    const factor=RATIOS.includes(key)?100:1,neat=x=>Number((x*factor).toFixed(5));
    // The shape of a reference aircraft is given: its values are read.
    if(desk.fixed)return line(desk.document,name??label,this.el('b',{text:Number(neat(value).toFixed(neat(value)>=100?0:3)).toLocaleString('ko-KR')},unit?this.el('small',{text:unit}):null));
    const limits=[...(desk.book.limits[key]??[min,max])];
    if(key==='area_m2'&&desk.design.airframe.startsWith('vtol-'))limits[0]=.025;
    let span=this.reaches[key];
    if(!span||value<span.low-1e-9||value>span.high+1e-9){span=reach(key,value,limits,step);if(own)this.reaches[key]=span;}
    const part=slider(desk.document,{label:name??label,min:neat(span.low),max:neat(span.high),step:neat(span.step),value:neat(value),unit,edit:true,
      onInput:next=>desk.input(key,next/factor,false),onChange:next=>desk.input(key,next/factor,true)});
    // The number may be typed anywhere within the limits, also where the slider does not reach.
    const typed=part.root.querySelector('input[type=number]');
    typed.min=neat(limits[0]);typed.max=neat(limits[1]);typed.step='any';
    typed.onchange=()=>{
      const next=Number(typed.value);
      if(typed.value===''||!Number.isFinite(next)||next<Number(typed.min)||next>Number(typed.max)||key==='seats'&&!Number.isInteger(next)){
        desk.say(t('허용 범위','Limits')+' '+typed.min+' ~ '+typed.max+(unit?' '+unit:''),true);
      }else desk.input(key,next/factor,true);
      part.write(desk.design[key]??desk.options[key]);
    };
    part.write=next=>{
      const shown=Number((next*factor).toFixed(next>=1000?1:key==='area_m2'&&next>=1?2:3));
      part.input.value=String(neat(next));
      part.input.style?.setProperty('--fill',100*(neat(next)-Number(part.input.min))/(Number(part.input.max)-Number(part.input.min)||1)+'%');
      if(desk.document.activeElement!==typed||!typed.matches(':focus'))typed.value=String(shown);
    };
    part.write(value);this.fields.set(key,part);
    return part.root;
  }
  // A value that is read: `read(stats,design)` gives its words with every answer of the server.
  fact(label,read){
    const value=this.el('b',{});
    this.facts.push((stats,design)=>{const text=read(stats,design);if(value.textContent!==text)value.textContent=text;});
    return line(this.desk.document,label,value);
  }
  portrait(airframe){
    const preset=this.desk.book.presets.find(p=>p.design.airframe===airframe);
    return preset?`${endpoint}presets/${preset.id}.png`:null;
  }
  tab_body(){
    const {desk,t}=this,{design:d,stats}=desk,names=layoutNames(t);
    if(desk.fixed)return [this.section(t('기본 형상','Basic shape'),line(desk.document,t('로터 배치','Rotor layout'),this.el('b',{text:names[d.airframe]}))),
      this.section(t('동체','Body'),...['seats','mtow_kg','length_m','width_m','cg_pct'].map(key=>this.row(key))),this.budget()];
    const layout=button(desk.document,{label:names[d.airframe],press:()=>{
      const list=tiles(desk.document,{label:t('로터 배치','Rotor layout'),value:d.airframe,items:Object.entries(names).filter(([id])=>this.portrait(id)).map(([id,label])=>({id,label,image:this.portrait(id)})),
        onChange:id=>{closeMenu(true);desk.layout(id);}});
      openMenu(layout,[{node:list.root}],{label:t('로터 배치','Rotor layout'),align:'end',className:'fd-tiles'});
    }});
    layout.classList.add('fd-pick');layout.setAttribute('aria-haspopup','menu');
    const picture=this.portrait(d.airframe);
    if(picture)layout.prepend(this.el('img',{src:picture,alt:''}));
    layout.append(iconNode(desk.document,'down',{size:14,className:'adt-icon adt-btn__down'}));
    return [this.section(t('기본 형상','Basic shape'),layout,this.cabin()),
      this.section(t('동체','Body'),...['seats','mtow_kg','length_m','width_m','cg_pct'].map(key=>this.row(key)),
        stats.geometry.wing?null:this.row('span_m',d.area_m2?null:t('모터 대각 거리','Motor diagonal'))),
      this.budget()];
  }
  // The body and its gear: a shell of the shelf, or one of the bodies that fit any size.
  cabin(){
    const {desk,t}=this,{design:d,book}=desk;
    const shells=book.presets.filter(p=>p.design.shell&&p.design.airframe===d.airframe&&p.design.seats===d.seats);
    const styles={kp2a:t('KP-2A, 바퀴','KP-2A, wheels'),kp2a_skid:t('KP-2A, 스키드','KP-2A, skids'),urban:t('도심형, 스키드','Urban, skids'),
      cruise:t('순항형, 바퀴','Cruise, wheels'),tilt:t('틸트형, 바퀴','Tilt, wheels')};
    const own=d.seats?(book.visual_parts?.body_style??[]).filter(key=>styles[key]):[];
    if(!shells.length&&!own.length)return null;
    const said=p=>desk.nameOf(p.design);
    return picker(desk.document,{label:t('동체 형상','Body shape'),value:d.shell?'shell:'+d.shell:'style:'+(d.body_style??''),
      options:[...shells.map(p=>({value:'shell:'+p.design.shell,label:said(p)+t(' 전용',' original')})),{value:'style:',label:t('기본','Plain')},
        ...own.map(key=>({value:'style:'+key,label:styles[key]}))],onChange:value=>desk.cabin(value)}).root;
  }
  budget(){
    const {t}=this,names=[t('배터리','Battery'),t('탑승자','People'),t('모터','Motors'),t('구조','Structure')],spare=this.el('span',{});
    const bar=this.el('div',{class:'fd-budget'},...names.map((_,i)=>this.el('i',{'data-slot':i})));
    this.facts.push((r,d)=>{
      r.mass_budget.forEach((mass,i)=>{bar.children[i].style.width=Math.max(0,100*mass/d.mtow_kg)+'%';});
      const text=t('여유','Spare')+' '+smart(r.headroom_kg,d.mtow_kg<100?1:0)+' kg';if(spare.textContent!==text)spare.textContent=text;
    });
    const section=this.section(t('질량 배분','Mass budget'),bar,...names.map((name,i)=>{
      const row=this.fact(name,(r,d)=>smart(r.mass_budget[i],d.mtow_kg<100?1:0)+' kg');row.firstChild.dataset.slot=i;row.classList.add('fd-budget__row');return row;}));
    section.querySelector('h3').append(spare);return section;
  }
  tab_wing(){
    const {t}=this;
    return [this.section(t('주익','Wing'),...WING.slice(0,7).map(key=>this.row(key))),this.section(t('미익','Tail'),...WING.slice(7).map(key=>this.row(key))),
      this.section(t('결과','Results'),this.fact(t('가로세로비','Aspect ratio'),r=>num(r.coefficients.ar,2)),this.fact(t('평균 시위','Mean chord'),r=>smart(r.geometry.chord_m)+' m'),
        this.fact(t('정적 여유','Static margin'),r=>num(r.coefficients.sm*100)+' %'))];
  }
  tab_power(){
    const {desk,t}=this,{design:d,stats}=desk;
    const names={kp2a:t('KP-2A, 5엽','KP-2A, 5 blades'),kp2c:t('KP-2C, 2엽','KP-2C, 2 blades'),urban:t('도심형, 4엽','Urban, 4 blades'),tilt:t('틸트형, 8엽','Tilt, 8 blades')};
    const blades=(desk.book.visual_parts?.blade_set??[]).filter(key=>names[key]);
    return [this.section(t('로터','Rotors'),
        blades.length&&!desk.fixed?picker(desk.document,{label:t('블레이드 형상','Blade shape'),value:d.blade_set??'',options:[{value:'',label:t('기본','Plain')},...blades.map(key=>({value:key,label:names[key]}))],
          onChange:value=>desk.blades(value)}).root:null,
        ...['diameter_m','motor_kw','battery_kwh','cruise_mps',...(stats.geometry.tilt_count?['tilt_rate']:[])].map(key=>this.row(key))),
      desk.fixed?null:this.section(t('대기','Atmosphere'),this.row('elevation'),this.row('temp')),
      this.section(t('결과','Results'),this.fact(t('모터 수','Motors'),r=>num(r.geometry.motors.length,0)),
        this.fact(t('총 출력','Peak power'),(r,now)=>smart(r.geometry.motors.length*now.motor_kw)+' kW'),
        this.fact(t('호버 출력','Hover power'),r=>smart(r.hover_kw)+' kW'),this.fact(t('회전면 간격','Disk gap'),r=>smart(r.gap_m)+' m'))];
  }
  tab_paint(){
    const {desk,t}=this,d=desk.design,swatches=this.el('div',{class:'fd-finishes',role:'group','aria-label':t('도장','Finish')});
    swatches.append(...FINISHES.map(([skin,accent],i)=>{
      const node=this.el('button',{type:'button','aria-label':t('도장','Finish')+' '+(i+1),'aria-pressed':String(skin===d.skin&&accent===d.accent)});
      node.style.setProperty('--fd-skin',skin);node.style.setProperty('--fd-accent',accent);node.onclick=()=>desk.finish(skin,accent);
      this.facts.push((_,now)=>node.setAttribute('aria-pressed',String(skin===now.skin&&accent===now.accent)));return node;
    }));
    const colour=(key,label)=>{
      const input=this.el('input',{type:'color','aria-label':label});input.value=d[key];
      input.oninput=()=>desk.input(key,input.value,false);input.onchange=()=>desk.input(key,input.value,true);
      this.facts.push((_,now)=>{if(input.value!==now[key])input.value=now[key];});
      return line(desk.document,label,input);
    };
    return [this.section(t('도장','Finish'),swatches),this.section(t('색상','Colours'),colour('skin',t('동체','Body')),colour('accent',t('포인트','Accent')))];
  }

  // ---- the search and what it found
  drawSearch(search){
    const {t,desk}=this;
    if(this.structure!=='search'){
      this.structure='search';
      this.bar=this.el('div',{class:'fd-progress',role:'progressbar','aria-label':t('형상 최적화','Shape optimisation')},this.el('i',{}));this.said=this.el('p',{class:'fd-said',role:'status'});this.log=this.el('div',{class:'fd-log'});
      fill(this.body,[this.said,this.bar,this.log]);
    }
    this.said.textContent=search.total?(search.phase==='verify'?t('검증','Checking'):t('형상 탐색','Searching'))+' '+search.completed+' / '+search.total:t('설계 비교 중','Comparing designs');
    this.bar.toggleAttribute('data-open',!search.total);
    this.bar.firstChild.style.width=search.total?(Number(search.phase==='verify')+search.completed/search.total)*50+'%':'';
    const rows=search.found??[];
    fill(this.log,rows.map(row=>row.node??=line(desk.document,t('후보','Candidate')+' '+row.count,this.el('b',{text:num(row.span,2)+' m, L/D '+num(row.ld,2)}))));
  }
  drawReview(){
    const {t,desk}=this,{review,design:d}=desk,{kind,data:q}=review,a=q.before,b=q.after,key='review/'+review.after;
    if(this.structure===key&&this.reviewed===review)return;
    this.structure=key;this.reviewed=review;
    const side=segmented(desk.document,{label:t('비교','Compare'),full:true,value:review.after?'after':'before',items:[{id:'before',label:t('현재','Now')},{id:'after',label:t('추천','Proposed')}],
      onChange:id=>void desk.compare(id==='after')});
    const table=(head,rows)=>{
      const node=this.el('table',{class:'fd-table'},this.el('thead',{},this.el('tr',{},...head.map((text,i)=>this.el('th',{text,class:i?'fd-n':''})))),
        this.el('tbody',{},...rows.map(([label,...values])=>this.el('tr',{},this.el('th',{scope:'row',text:label}),...values.map(text=>this.el('td',{text,class:'fd-n'}))))));
      return node;
    };
    const head=text=>[text,t('현재','Now'),t('추천','Proposed')],show=(value,n,unit)=>value==null?'–':num(value,n)+unit;
    const metric=(label,name,n,unit='')=>[label,show(a?.[name],n,unit),show(b?.[name],n,unit)];
    const rows=kind==='suggest'?[metric(t('항속 거리','Range'),'range_km',1,' km'),metric(t('체공 시간','Endurance'),'hover_min',1,t(' 분',' min')),
        metric(t('모터 고장 추력비','Thrust to weight, one motor out'),'oei_ratio',2)]:
      [metric(t('양항비','Lift to drag'),'ld',2),metric(t('정적 여유','Static margin'),'margin',3),metric(t('실속 속도','Stall speed'),'vs',1,' m/s'),metric(t('받음각','Angle of attack'),'alpha',1,'°')];
    // Three or four figures say enough.
    const figure=(k,value)=>{const unit=labels[k]?.[1]??'',shown=RATIOS.includes(k)?value*100:value;return Number(shown.toFixed(shown>=100?0:shown>=10?1:2)).toLocaleString('ko-KR')+(unit&&unit!=='%'&&unit!=='°'?' ':'')+unit;};
    const labels=terms(t),changed=Object.keys(d).filter(k=>typeof d[k]==='number'&&Math.abs(d[k]-q.design[k])>1e-7);
    const alert=text=>{const node=this.el('p',{class:'fd-alert'});node.append(iconNode(desk.document,'info',{size:16,className:'adt-icon'}),this.el('span',{text}));return node;};
    fill(this.body,[canApply(review)?null:alert(t('조건을 모두 충족한 설계 없음','No design meets every criterion')),this.section('',side.root),
      this.section(t('성능','Performance'),table(head(''),rows)),
      this.section(t('변경 항목','Changed'),changed.length?table(head(''),changed.map(k=>[labels[k]?.[0]??k,figure(k,d[k]),figure(k,q.design[k])])):
        this.el('p',{class:'fd-said',text:t('변경 없음','No change')}))]);
  }
}
