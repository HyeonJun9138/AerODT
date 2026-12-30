// The strip of the tunnel: what runs and what is measured. Blowing, the thrust run and the test flight are started,
// held and ended here and nowhere else; the numbers stand beside the button that makes them.
import {bottomStrip,button,openMenu,reading} from '../../../../platform/web/design_system/parts.js';
import {updateReadout,updateAttribute} from '../../../../platform/web/dom_builder.js';
import {icon,num,smart,stages} from './instruments.js';
import {inletVector} from './section_geometry.js';

const rates=[1,2,4,8];

export class TestStrip{
  constructor(v,host){
    this.v=v;this.strip=bottomStrip(v.document,host,{label:v.t('시험 띠','Test strip')});this.root=this.strip.root;
    this.root.classList.add('fl-strip');this.cells=new Map();this.kind=null;
  }
  // Which test the strip belongs to now. It is built again only when this changes.
  get now(){
    const {v}=this;
    return v.piece?'piece':v.tab==='flight'?(v.trial?'replay':'ready'):v.tab==='thrust'?'thrust':v.spin?'drive':'air';
  }
  paint(){
    const {v}=this;if(!v.stats)return;
    const list=this.list(),key=this.now+'|'+list.map(cell=>cell[0]).join();
    if(key!==this.kind){this.kind=key;this.build(list);}
    this.buttons();this.values(list);
  }
  // [key, label, unit, value?]: a reading without a value here is written by the module that measures it.
  list(){
    const {v}=this,{t,stats:r}=v,wind=[t('풍속','Wind'),'m/s'];
    if(this.now==='piece'){
      const a=v.piece,q=.5*v.stats.rho*a.speed*a.speed,s=v.stage.rig?.solution;
      return [['p-speed',...wind,num(a.speed,0)],['p-q',t('동압','Dynamic pressure'),'Pa',smart(q)],
        ...(a.kind==='wing'?[['p-angle',t('받음각','Angle of attack'),'°',num(a.angle)],['p-cl',t('양력계수','Lift coefficient'),'',q>0&&s?num(s.cl,2):'–']]:
          [['p-rho',t('공기 밀도','Air density'),'kg/m³',num(v.stats.rho,3)]])];
    }
    if(this.now==='drive')return [['speed',...wind],['up',t('수직 추력','Vertical thrust'),'N'],['forward',t('전방 추력','Forward thrust'),'N'],['kw',t('소비 전력','Power'),'kW']];
    if(this.now==='thrust')return [['net',t('합력','Resultant'),'N'],['up',t('수직 추력','Vertical thrust'),'N'],['forward',t('전방 추력','Forward thrust'),'N'],['kw',t('소비 전력','Power'),'kW']];
    if(this.now==='ready')return [['mtow',t('이륙 중량','Takeoff weight'),'kg',smart(v.d.mtow_kg,0)],['tw',t('추력 대 중량','Thrust to weight'),'',num(r.thrust_weight,2)],['hover',t('호버 시간','Hover time'),t('분','min'),smart(r.hover_min)]];
    if(this.now==='replay')return [['f-alt',t('지상고','Height'),'m'],['f-speed',t('대지속도','Ground speed'),'m/s'],['f-air',t('대기속도','Airspeed'),'m/s'],['f-kw',t('소비 전력','Power'),'kW']];
    const air=inletVector(r.tunnel,0),speed=r.tunnel.speed;
    if(air)return [['a-speed',...wind,smart(speed)],
      ['a-along',air.along>=0?t('맞바람','Headwind'):t('뒷바람','Tailwind'),'m/s',smart(Math.abs(air.along)*speed)],
      ['a-side',air.w>0?t('왼쪽 바람','From left'):t('오른쪽 바람','From right'),'m/s',smart(Math.abs(air.w)*speed)],
      ['a-up',air.vertical>0?t('상승풍','Updraft'):t('하강풍','Downdraft'),'m/s',smart(Math.abs(air.vertical)*speed)]];
    return [['a-speed',...wind,smart(speed)],['a-q',t('동압','Dynamic pressure'),'Pa',smart(r.tunnel.dynamic_pa)],
      ...(r.geometry.wing?[['a-lift',t('주익 양력','Wing lift'),'N',smart(r.tunnel.lift_n)]]:[]),['a-drag',t('항력','Drag'),'N',smart(r.tunnel.drag_n)]];
  }
  build(list){
    const {v}=this,{document,t}=v,replay=this.now==='replay';
    this.cells.clear();this.root.replaceChildren();this.root.dataset.kind=this.now;
    const row=document.createElement('div');row.className='fl-strip__row';
    const reads=document.createElement('div');reads.className='fl-strip__reads';
    for(const [key,label,unit] of list){
      const cell=reading(document,label,unit);cell.root.dataset.cell=key;
      const value=cell.root.querySelector('.adt-num__value');
      if(['speed','net','up','forward','kw'].includes(key))value.dataset.reading=key;
      this.cells.set(key,cell);reads.append(cell.root);
    }
    this.main=button(document,{press:()=>this.start()});
    this.side=button(document,{press:()=>this.beside()});
    if(replay){
      const {duration_s:max}=v.trial.result;
      const time=document.createElement('div');time.className='fl-strip__time';
      time.innerHTML=`<div class="fl-strip__head"><strong></strong><span></span></div>
        <input aria-label="${t('시험 시각','Test time')}" data-seek type="range" min="0" step=".05" max="${max}" value="${v.playhead}">
        <div class="fl-strip__parts">${v.trial.segments.map(s=>`<button type="button" data-do="seek:${s.start_s}" style="flex:${Math.max(.02,(s.end_s-s.start_s)/max)}" title="${stages(t)[s.stage]}" aria-label="${stages(t)[s.stage]}"></button>`).join('')}</div>`;
      this.rate=button(document,{size:'s',kind:'bare',title:t('배속','Speed'),press:()=>openMenu(this.rate,rates.map(rate=>({label:'×'+rate,checked:rate===v.rate,press:()=>v.act('rate:'+rate)})),{label:t('배속','Speed'),side:'above'})});
      row.append(this.main,reads,this.rate,this.side);this.root.append(time,row);
    }else{row.append(reads,document.createElement('hr'),this.side,this.main);this.root.append(row);}
  }
  face(node,label,name,main=false,iconOnly=false){
    const key=[label,name,main,iconOnly].join('|');if(node.dataset.face===key)return;
    node.dataset.face=key;node.innerHTML=icon(name,18)+(iconOnly?'':`<span class="adt-btn__label">${label}</span>`);
    node.classList.toggle('adt-btn--primary',main);node.classList.toggle('adt-icon-btn',iconOnly);
    updateAttribute(node,'aria-label',label);node.title=iconOnly?label:'';
  }
  buttons(){
    const {v}=this,{t}=v,kind=this.now;
    this.side.hidden=true;
    if(kind==='piece'||kind==='air'||kind==='drive'){
      const on=(v.piece?.speed??v.options.speed)>0;
      this.face(this.main,on?t('송풍 정지','Stop air'):t('송풍 시작','Start air'),on?'stop':'start',!on);
      if(kind==='drive'&&v.stats.geometry.tilt_count){
        this.side.hidden=false;this.face(this.side,v.sweep?t('틸트 정지','Stop tilt'):t('틸트 왕복','Tilt sweep'),v.sweep?'pause':'swap');
      }
    }else if(kind==='thrust'){
      const s=v.stand;
      this.face(this.main,s.auto?t('일시정지','Pause'):s.paused?t('계속','Resume'):t('0~100 % 시험','0 to 100% run'),s.auto?'pause':'start',!s.auto);
      this.side.hidden=!(s.auto||s.paused||s.power>0);this.face(this.side,t('모터 정지','Stop motors'),'stop');
    }else if(kind==='ready')this.face(this.main,t('시험 시작','Start test'),'start',true);
    else{
      const label=v.playing?t('일시정지','Pause'):t('재생','Play');
      this.face(this.main,label,v.playing?'pause':'start',false,true);
      this.side.hidden=false;this.face(this.side,t('새 시험','New test'),'plus');
      const speed='×'+v.rate;if(this.rate.textContent!==speed)this.rate.replaceChildren(speed);
    }
  }
  values(list){for(const [key,,,value] of list)if(value!==undefined)this.cells.get(key)?.set(value);}
  start(){
    const {v}=this,kind=this.now;
    void v.act(kind==='thrust'?'load:sweep':kind==='ready'?'run:trial':kind==='replay'?'play':'blower');
  }
  beside(){void this.v.act(this.now==='drive'?'wake:sweep':this.now==='thrust'?'load:stop':'trial-new');}
  // The moment of a test flight that is played: only what changed is written.
  moment(f){
    const {v}=this,{t}=v;if(this.now!=='replay'||!this.cells.has('f-alt'))return;
    const set=(key,value)=>this.cells.get(key).set(num(value));
    set('f-alt',f.altitude_m);set('f-speed',f.speed_mps);set('f-air',f.airspeed_mps??f.speed_mps);this.cells.get('f-kw').set(smart(f.power_kw));
    this.root.querySelector('[data-seek]').value=v.playhead;
    const [name,time]=this.root.querySelector('.fl-strip__head').children;
    updateReadout(name,stages(t)[f.stage]+(f.failed_motor!=null?', M'+(f.failed_motor+1)+' '+t('정지','out'):''));
    updateReadout(time,num(v.playhead)+' / '+num(v.trial.result.duration_s)+' s');
    this.root.querySelectorAll('.fl-strip__parts button').forEach((node,i)=>updateAttribute(node,'aria-pressed',String(v.trial.segments[i].stage===f.stage)));
  }
}
