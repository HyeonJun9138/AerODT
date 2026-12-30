// Step 4 of 기체 설계: one press flies every manoeuvre that fits the aircraft, one after the other, and grades each. A row shows
// its flight again: the aircraft over the ground, and height, speed, power and attitude over the same clock.
import {num,stages} from '../../aircraft_analysis/ui/instruments.js';
import {sampleAt} from '../../aircraft_analysis/ui/studio.js';
import {button,picker,reading,slider} from '../../../../platform/web/design_system/parts.js';
import {iconNode} from '../../../../platform/web/shell/icons.js';
import {ClockGraph} from './step_graph.js';
import {StepPage} from './step_page.js';
import {alone,fill,standOf,terms,withAir} from './design_steps.js';

const WINDS=[[0,'맞바람','Headwind'],[90,'우측풍','From the right'],[180,'뒷바람','Tailwind'],[-90,'좌측풍','From the left']];
// Without a tilting drive there is nothing to convert.
export const fitting=(cases,stats)=>cases.filter(id=>stats?.geometry.tilt_count||!['transition','reverse'].includes(id));

export class CheckPage extends StepPage{
  constructor(host,desk){
    super(host,desk);
    Object.assign(this,{flights:new Map(),chosen:null,time:0,playing:false});
    this.conditions=withAir({height:20,wind_speed_mps:0,wind_azimuth_deg:0,motor:1},desk);
    const {document,t}=desk;
    this.scene=this.el('div',{class:'fd-flight'});
    this.pane=this.el('div',{class:'am-graphs fd-graphs','data-count':4});
    this.box=this.el('div',{class:'fd-replay','data-empty':''},this.scene,this.pane);
    host.append(this.box);
    this.chip=this.el('span',{class:'adt-chip',role:'status'});
    this.again=button(document,{label:t('다시 시험','Test again'),icon:'redo',size:'s',press:()=>void this.start()});
    this.rows=this.el('div',{class:'fd-list'});this.setup=this.el('section',{});
    fill(this.body,[this.rows,this.setup]);
    this.player=button(document,{label:t('재생','Play'),icon:'start',iconOnly:true,press:()=>this.play()});
    this.track=this.el('input',{type:'range',class:'adt-range fd-seek',min:0,max:1,step:.1,value:0,'data-seek':'','aria-label':t('재생 시점','Time')});
    this.track.oninput=()=>this.seek(this.track.valueAsNumber);
    this.clock=this.el('output',{class:'fd-clock'});
    this.readouts={height:reading(document,t('고도','Height'),'m'),speed:reading(document,t('속도','Speed'),'m/s'),power:reading(document,t('출력','Power'),'kW')};
  }
  get title(){return this.t('검증 비행','Verification');}
  get tools(){return [this.chip.textContent?this.chip:null,this.finished&&!this.running?this.again:null];}
  get strip(){return this.trial?[this.player,this.track,this.clock,...Object.values(this.readouts).map(part=>part.root)]:[];}
  get cases(){return fitting(this.desk.book.cases,this.desk.stats);}
  // Every manoeuvre flown with the aircraft and under the conditions as they are now.
  get finished(){return this.cases.every(id=>{const flight=this.flights.get(id);return flight&&!flight.stale&&this.like(flight.options);});}
  get primary(){
    const {t,desk}=this,ready=desk.stats?.ready!==false;
    if(this.finished&&!this.running)return null;
    return {label:t('시험 시작','Start test'),short:t('시작','Start'),icon:'start',busy:!!this.running,disabled:!ready||!desk.book.can_save,reason:ready?t('저장 권한 없음','Saving not allowed'):t('설계 조건 미충족','Design limits not met'),
      press:()=>void this.start()};
  }
  get options(){
    const {height,elevation,temp,wind_speed_mps,wind_azimuth_deg,motor}=this.conditions,motors=this.desk.stats?.geometry.motors?.length;
    // A motor the layout of now does not have: the list shows the first one, and that one fails.
    return {height,elevation,temp,wind_speed_mps,wind_azimuth_deg,wind_elevation_deg:0,motor:motor>motors?1:motor};
  }

  show(){
    this.visible=true;
    const {saved}=this.desk;
    if(this.shown!==standOf(this.desk)){
      const sameAircraft=this.aircraft===(saved?.root??null)&&saved;
      this.stands();
      this.running=null;this.now=null;  // flights still under way are of the aircraft as it was
      if(!sameAircraft){this.chosen=null;this.conditions.motor=1;}
      this.flights.clear();this.trial=null;this.playing=false;this.settings=null;
      this.recall();
      const flown=[...this.flights].filter(([,flight])=>!flight.stale).map(([id])=>id),best=flown.includes(this.chosen)?this.chosen:flown[0];
      this.paint();
      if(best)void this.open(best,false);else void this.stand();
    }else this.paint();
    if(this.playing)this.run();
  }
  changed(){if(this.visible&&!this.running&&this.shown!==standOf(this.desk))this.show();}
  stands(){this.shown=standOf(this.desk);this.aircraft=this.desk.saved?.root??null;}
  destroy(){for(const graph of this.graphs??[])graph.stop();this.stage?.destroy();}

  // The newest kept flight of every manoeuvre. `stale`: flown with another shape, model or controller than it has now.
  recall(){
    const {tests}=this.desk,dirty=this.desk.marks?.check==='again';
    for(const id of this.cases){
      const rows=tests.filter(row=>row.case===id),row=rows.find(r=>r.current)??rows[0];
      if(row)this.flights.set(id,{result:row.result,options:row.options,stale:dirty||!row.current});
    }
  }

  // ---- flying
  start(){
    const {desk}=this;
    return alone(this,async mine=>{
      const run=this.running;
      this.playing=false;
      if(!await desk.keep()||this.running!==run)return;
      this.stands();this.flights.clear();
      // The design, its revision and the conditions of the press hold to the last flight, whatever is drawn meanwhile.
      const {saved}=desk,design={...desk.design},{options}=this;
      try{
        for(const [index,id] of this.cases.entries()){
          this.now=id;this.paint();
          const flight=await desk.ask('trial',{design,options:{...options,case:id},id:saved.id});
          if(!mine())return;
          this.flights.set(id,{result:flight.result,options,trial:flight});
          if(index===0){this.chosen=id;this.load(flight);}
        }
      }finally{if(this.running===run)this.now=null;}
      await desk.records();
      if(mine()){this.playing=true;this.run();}
    });
  }
  // A kept flight comes without its course: it is flown once more under the same conditions, and not kept twice. One of the
  // aircraft before its last change cannot be flown again: its numbers stand in the list, 시험 시작 is the way on.
  async open(id,play){
    const {desk}=this,flight=this.flights.get(id),here=()=>this.flights.get(id)===flight&&this.shown===standOf(desk);
    if(!flight||this.running)return;
    this.chosen=id;this.paint();
    if(flight.stale)return;
    if(!flight.trial){
      try{
        const trial=await desk.ask('trial',{design:desk.design,options:{...this.options,...flight.options,case:id}});
        if(!here())return;
        flight.trial=trial;
      }catch(error){if(here()&&!desk.signal.aborted&&error.name!=='AbortError')desk.say(error.message,true);return;}
    }
    if(this.chosen!==id)return;
    this.playing=play;this.load(flight.trial);if(play)this.run();
  }

  // ---- the replay
  async stand(){
    // Before the first flight the aircraft stands on its spot.
    await this.aircraftOnStage();
    this.stage?.rest();
  }
  async aircraftOnStage(){
    const {desk}=this,{design,stats}=desk,model=JSON.stringify({...design,name:''});
    if(this.stage===undefined){
      this.stage=null;
      this.opening=import('./design_replay.js').then(({DesignReplay})=>{
        try{this.stage=new DesignReplay(this.scene);}catch{this.stage=null;this.scene.dataset.flat='';}
      }).catch(()=>{});
    }
    await this.opening;
    if(!this.stage||!stats||this.model===model)return;  // without its numbers it is still being opened, and comes again
    this.model=model;
    try{
      const bytes=await desk.ask('preview',{design});
      if(this.model===model)await this.stage.load(bytes,design,stats);
    }catch(error){if(this.model===model)this.model=null;if(error.name!=='AbortError'&&!desk.signal.aborted)desk.say(error.message,true);}
  }
  load(trial){
    this.trial=trial;this.time=0;
    this.paint();this.seek(0);
    void this.aircraftOnStage().then(()=>{if(this.trial===trial&&!this.desk.signal.aborted){this.stage?.course(trial);this.pose(0);}});
  }
  play(){
    if(!this.trial)return;
    if(this.time>=this.trial.result.duration_s)this.time=0;
    this.playing=!this.playing;this.paintPlayer();if(this.playing)this.run();
  }
  run(){
    const {window}=this.desk;
    this.paintPlayer();
    if(this.frame||!this.visible)return;
    let last=null;
    const tick=now=>{
      this.frame=0;
      if(!this.playing||!this.visible||!this.trial||this.desk.signal.aborted)return;
      const dt=last==null?0:Math.min(.1,(now-last)/1000);last=now;
      // A short hover in its own time; the long mission in about half a minute.
      const length=this.trial.result.duration_s,rate=Math.max(1,Math.min(4,length/30));
      this.time=Math.min(length,this.time+dt*rate);
      this.pose(dt);
      if(this.time>=length){this.playing=false;this.paintPlayer();return;}
      this.frame=window.requestAnimationFrame(tick);
    };
    this.frame=window.requestAnimationFrame(tick);
  }
  seek(time){
    if(!this.trial)return;
    this.time=Math.max(0,Math.min(this.trial.result.duration_s,time));
    this.pose(0);
  }
  pose(dt){
    const {trial,time,track}=this;
    if(!trial)return;
    const f=sampleAt(trial,time),length=trial.result.duration_s;
    this.stage?.pose(f,dt);
    this.readouts.height.set(num(f.altitude_m,1));this.readouts.speed.set(num(f.speed_mps,1));this.readouts.power.set(num(f.power_kw,f.power_kw<10?1:0));
    for(const graph of this.graphs??[])graph.clock(time);
    if(this.desk.document.activeElement!==track||this.playing)track.value=time;
    const text=num(time,1)+' / '+num(length,1)+' s';
    if(this.clock.textContent!==text)this.clock.textContent=text;
  }

  // ---- drawing. A page nobody sees is drawn when it is shown.
  paint(){
    if(this.visible){this.paintState();this.paintRows();this.paintSetup();this.paintPlayer();this.paintGraphs();}
    super.paint();
  }
  // Flown under the conditions that stand here now.
  like(options){
    const now=this.options;
    return Object.keys(now).every(key=>key==='motor'||(options?.[key]??({temp:15,height:20}[key]??0))===now[key]);
  }
  paintState(){
    const {t,stats}=this.desk,{cases}=this,flights=cases.map(id=>this.flights.get(id)).filter(Boolean);
    const passed=flights.filter(f=>f.result.passed).length,again=flights.some(f=>f.stale||!this.like(f.options));
    const [tone,text]=this.running?['info',(cases.indexOf(this.now)+1)+' / '+cases.length]:stats?.ready===false?['caution',t('설계 조건 미충족','Design limits not met')]:
      again?['caution',t('다시 시험 필요','Test again')]:flights.length?[passed===flights.length?'ok':'danger',t('통과','Passed')+' '+passed+' / '+flights.length]:['idle',''];
    this.chip.dataset.tone=tone;if(this.chip.textContent!==text)this.chip.textContent=text;
  }
  names(){const {t}=this.desk;return {...stages(t),oei:t('모터 고장','Motor failure')};}
  paintRows(){
    const {t,document}=this.desk,names=this.names(),why=reasons(t);
    // One unit in the whole list: a small drone spends watt hours.
    const most=Math.max(0,...[...this.flights.values()].map(f=>f.result.energy_wh)),small=most<1000;
    const energy=wh=>small?num(wh,most<100?1:0)+' Wh':num(wh/1000,2)+' kWh';
    const state=this.cases.map(id=>{const f=this.flights.get(id);return [id,f?.result.passed,f?.stale,f?.result.energy_wh,this.running&&this.now===id];});
    const text=JSON.stringify([state,this.chosen,!!this.running]);
    if(this.listed===text)return;
    this.listed=text;
    const held=this.rows.contains(document.activeElement);
    this.rows.replaceChildren(...this.cases.map(id=>{
      const flight=this.flights.get(id),r=flight?.result,flying=this.running&&this.now===id,open=this.chosen===id&&!!r;
      const verdict=flying?this.el('i',{class:'fd-spin','aria-label':t('시험 중','Testing')}):r?this.el('span',{class:'adt-chip','data-tone':flight.stale?'idle':r.passed?'ok':'danger',text:flight.stale?t('이전 설계','Earlier design'):r.passed?t('통과','Pass'):t('미달','Fail')}):null;
      const head=this.el('button',{type:'button',class:'fd-part','data-flight':id,'aria-expanded':String(open),disabled:flight&&!this.running?null:''},this.el('b',{text:names[id]}),verdict);
      head.onclick=()=>{void this.open(id,true);};
      const fact=(name,value)=>this.el('div',{class:'adt-line'},this.el('span',{text:name}),this.el('b',{text:value}));
      return this.el('section',{class:'fd-partition'},head,open?this.el('div',{class:'fd-values'},
        r.passed?null:this.el('p',{class:'fd-alert'},iconNode(document,'info',{size:16,className:'adt-icon'}),this.el('span',{text:why[r.reason]??t('기준 초과','Limit exceeded')})),
        fact(t('최대 자세각','Peak attitude'),num(r.max_deg,1)+'°'),fact(t('고도 편차','Height error'),num(r.rms_m,2)+' m'),fact(t('소비 전력량','Energy'),energy(r.energy_wh))):null);
    }));
    if(held)this.rows.querySelector('[aria-expanded="true"]')?.focus({preventScroll:true});
  }
  paintSetup(){
    const {t,stats,document}=this.desk,labels=terms(t),motors=stats?.geometry.motors??[],c=this.conditions;
    const text=[motors.length,!!this.running,c.elevation,c.temp].join(':');
    if(this.settings===text)return;
    this.settings=text;
    const set=(key,value)=>{this.conditions[key]=Number(value);this.paint();};
    const row=(key,label,unit,low,high,step)=>{
      const part=slider(document,{label,unit,min:low,max:high,step,value:c[key],edit:true,onChange:value=>set(key,value)});
      part.enable(!this.running);return part.root;
    };
    const pick=(key,label,options)=>{const part=picker(document,{label,options,value:c[key],onChange:value=>set(key,value)});part.input.disabled=!!this.running;return part.root;};
    const place=(m,i)=>(i+1)+', '+(m.pusher?t('푸셔','Pusher'):(m.x>0?t('전방','Front'):t('후방','Rear'))+' '+(m.y>0?t('우측','right'):t('좌측','left')));
    fill(this.setup,[this.el('h3',{text:t('시험 조건','Test conditions')}),row('height',labels.height[0],'m',5,90,1),row('wind_speed_mps',t('풍속','Wind speed'),'m/s',0,14,.5),
      pick('wind_azimuth_deg',t('풍향','Wind direction'),WINDS.map(([value,ko,en])=>({value,label:t(ko,en)}))),row('elevation',labels.elevation[0],'m',0,4500,10),row('temp',labels.temp[0],'°C',-30,50,1),
      motors.length?pick('motor',t('고장 모터','Failed motor'),motors.map((m,i)=>({value:i+1,label:place(m,i)}))):null]);
  }
  paintPlayer(){
    const {t,document}=this.desk,word=this.playing?t('일시정지','Pause'):t('재생','Play');
    if(this.player.title!==word||!this.player.dataset.drawn){
      this.player.dataset.drawn='';this.player.title=word;this.player.setAttribute('aria-label',word);
      this.player.replaceChildren(iconNode(document,this.playing?'pause':'start',{size:18,className:'adt-icon'}));
    }
    this.track.max=this.trial?.result.duration_s??1;
  }
  paintGraphs(){
    const {t,document}=this.desk,{trial}=this;
    this.box.toggleAttribute('data-empty',!trial);
    if(!trial){for(const graph of this.graphs??[])graph.stop();this.graphs=null;this.plotted=null;this.pane.replaceChildren();return;}
    if(this.plotted===trial)return;
    this.plotted=trial;
    const x=trial.frames.map(f=>f.time_s),column=key=>trial.frames.map(f=>f[key]);
    const spec=(title,unit,series,digits=1)=>({title,kind:'lines',x:{label:t('시간','Time')+' (s)',name:t('시간','Time'),unit:'s',digits:1},
      y:{label:title+' ('+unit+')',name:title,unit,digits},series:series.map(([name,tone,key,quiet])=>({name,tone,quiet,x,y:column(key)}))});
    const goal=t('목표','Target'),flown=t('비행','Flown');
    const specs=[spec(t('고도','Height'),'m',[[goal,'target','target_m',true],[flown,'after','altitude_m']]),
      spec(t('속도','Speed'),'m/s',[[goal,'target','target_mps',true],[flown,'after','speed_mps']]),
      spec(t('출력','Power'),'kW',[[t('출력','Power'),'after','power_kw']]),
      spec(t('자세','Attitude'),'°',[[t('롤','Roll'),'before','roll_deg'],[t('피치','Pitch'),'after','pitch_deg']])];
    if(this.graphs){specs.forEach((s,i)=>this.graphs[i].draws(s));return;}
    this.graphs=specs.map(s=>new ClockGraph(document,s,{seek:time=>{this.playing=false;this.paintPlayer();this.seek(time);}}));
    this.pane.replaceChildren(...this.graphs.map(graph=>graph.node));
  }
}

export const reasons=t=>({attitude:t('자세 한계 초과','Attitude limit'),battery:t('배터리 소진','Battery empty'),lift:t('이륙 실패','Takeoff failed'),
  impact:t('높은 접지 속도','Hard touchdown'),height:t('고도 오차','Altitude error'),speed:t('순항 속도 이탈','Cruise speed error'),
  position:t('경로 이탈','Position error'),settling:t('접지 미완료','No touchdown'),control:t('방향 유지 실패','Heading deviation'),
  touch:t('예상 밖 접지','Unexpected touchdown')});
